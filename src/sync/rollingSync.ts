import { fetchAlgoliaItem, normalizeAlgoliaItem } from '../api/algoliaClient';
import {
  fetchFeedIds,
  fetchFirebaseItem,
  fetchFirebaseTree,
  normalizeFirebaseStory,
} from '../api/firebaseClient';
import type { FirebaseItem } from '../api/types';
import { getDb } from '../db/client';
import { articlesRepo, commentsRepo, metaRepo, storiesRepo, syncJobsRepo } from '../db/repositories';
import type { CommentInput, DbExecutor, FeedType, StoryInput } from '../db/types';
import { createConcurrencyPool, runWithConcurrency } from '../utils/concurrencyPool';
import { extractDomain, normalizeUrl } from '../utils/urlNormalizer';
import { extractAndStoreArticle } from './articleExtractor';
import {
  isNetworkOnline,
  type RollingSyncOptions,
  type RollingSyncResult,
  type SyncRuntimeDeps,
} from './types';

export const LAST_ROLLING_SYNC_META_KEY = 'last_rolling_sync_at';
export const EAGER_FIRST_SCREEN_COUNT = 20;
const EAGER_HEADER_CONCURRENCY = 6;
const BACKGROUND_ROLLING_CONCURRENCY = 4;
const PROGRESSIVE_CHUNK_SIZE = 10;
const ROLLING_ARTICLE_CONCURRENCY = 2;
const CHUNK_YIELD_MS = 35;
const ARTICLE_YIELD_MS = 60;

function yieldToEventLoop(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const ARTICLE_RETRY_DELAY_MS = 15 * 60 * 1000;
const downloadingArticles = new Set<number>();
let inFlightRollingSync: {
  key: string;
  promise: Promise<RollingSyncResult>;
} | null = null;
let inFlightArticleCache: {
  controller: AbortController;
  promise: Promise<RollingArticleCacheResult>;
} | null = null;

export interface RollingArticleCacheResult {
  skipped: boolean;
  skipReason?: 'offline' | 'manual_offline' | 'wifi_required' | 'flight_active' | 'storage_cap';
  attempted: number;
  cached: number;
  failed: number;
  skippedCap: number;
  durationMs: number;
}

function rollingFeeds(deps: SyncRuntimeDeps, options: RollingSyncOptions): FeedType[] {
  const feeds = options.feeds?.length ? options.feeds : deps.getSettings().autoIncludeFeeds;
  return feeds.length ? [...new Set(feeds)] : ['top'];
}

interface FetchedThreadPayload {
  story: StoryInput;
  comments: CommentInput[] | null; // Keep existing comments on a delta skip or download failure.
  syncedDescendants: number;
}

async function loadExistingStoryStates(
  ids: number[],
  db: DbExecutor
): Promise<Map<number, { comments_cached: number; last_synced_descendants: number }>> {
  const result = new Map<number, { comments_cached: number; last_synced_descendants: number }>();
  if (ids.length === 0) return result;

  // Query in chunks to stay well under SQLite variable limit
  const CHUNK = 200;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(',');
    const rows = await db.getAllAsync<{
      id: number;
      comments_cached: number;
      last_synced_descendants: number;
    }>(
      `SELECT id, comments_cached, last_synced_descendants
       FROM stories
       WHERE id IN (${placeholders})`,
      slice
    );
    for (const row of rows) {
      result.set(row.id, {
        comments_cached: row.comments_cached,
        last_synced_descendants: row.last_synced_descendants,
      });
    }
  }
  return result;
}

async function fetchFullThreadWithFallback(
  storyId: number,
  fbHeader: FirebaseItem | null,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<FetchedThreadPayload> {
  try {
    const algoliaItem = await fetchAlgoliaItem(storyId, signal, timeoutMs);
    const { story, comments } = normalizeAlgoliaItem(algoliaItem, fbHeader?.descendants);
    if (fbHeader) {
      if (typeof fbHeader.score === 'number') story.score = fbHeader.score;
      if (typeof fbHeader.descendants === 'number') story.descendants = fbHeader.descendants;
      if (fbHeader.title && !story.title) story.title = fbHeader.title;
      if (fbHeader.url && !story.url) {
        story.url = fbHeader.url;
        story.normalized_url = normalizeUrl(fbHeader.url);
        story.domain = extractDomain(fbHeader.url);
      }
    }
    const syncedDescendants = fbHeader?.descendants ?? story.descendants ?? comments.length;
    return {
      story,
      comments,
      syncedDescendants,
    };
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    const { story, comments } = await fetchFirebaseTree(storyId, signal, BACKGROUND_ROLLING_CONCURRENCY);
    const syncedDescendants = story.descendants ?? comments.length;
    return {
      story,
      comments,
      syncedDescendants,
    };
  }
}

async function executeRollingSync(
  deps: SyncRuntimeDeps,
  options: RollingSyncOptions,
  onFeedReady?: () => void
): Promise<RollingSyncResult> {
  const startedAt = Date.now();
  const db = deps.db ?? getDb();
  const settings = deps.getSettings();

  if (settings.manualOfflineMode) {
    return {
      skipped: true,
      skipReason: 'manual_offline',
      feedsSynced: [],
      storiesTotal: 0,
      storiesFetched: 0,
      storiesSkippedDelta: 0,
      commentsSynced: 0,
      prunedCount: 0,
      errors: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  const net = await deps.getNetworkState();
  if (!isNetworkOnline(net)) {
    return {
      skipped: true,
      skipReason: 'offline',
      feedsSynced: [],
      storiesTotal: 0,
      storiesFetched: 0,
      storiesSkippedDelta: 0,
      commentsSynced: 0,
      prunedCount: 0,
      errors: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  if (options.isBackground && settings.bgWifiOnly && net.type !== 'wifi') {
    return {
      skipped: true,
      skipReason: 'wifi_required',
      feedsSynced: [],
      storiesTotal: 0,
      storiesFetched: 0,
      storiesSkippedDelta: 0,
      commentsSynced: 0,
      prunedCount: 0,
      errors: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  const activeFlight = await syncJobsRepo.getActiveOrLatestJob('flight', db);
  if (activeFlight && activeFlight.status === 'running') {
    return {
      skipped: true,
      skipReason: 'flight_active',
      feedsSynced: [],
      storiesTotal: 0,
      storiesFetched: 0,
      storiesSkippedDelta: 0,
      commentsSynced: 0,
      prunedCount: 0,
      errors: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  const signal = options.signal;
  const limit = options.limit ?? settings.rollingDepth ?? 100;
  const feeds = rollingFeeds(deps, options);
  const timeoutMs = (settings.requestTimeoutSec ?? 12) * 1000;
  const headerPool = createConcurrencyPool(EAGER_HEADER_CONCURRENCY);
  const bgPool = createConcurrencyPool(BACKGROUND_ROLLING_CONCURRENCY);

  const feedIdEntries = await headerPool.map(feeds, async (feed) => {
    if (signal?.aborted) {
      return { feed, ids: [] as number[], error: false };
    }
    try {
      const ids = await fetchFeedIds(feed, limit, signal, timeoutMs);
      return { feed, ids, error: false };
    } catch {
      return { feed, ids: [] as number[], error: !signal?.aborted };
    }
  });

  let errors = 0;
  const feedIdsMap = new Map<FeedType, number[]>();
  const uniqueStoryIds: number[] = [];
  const seenIds = new Set<number>();

  for (const entry of feedIdEntries) {
    if (entry.error) {
      errors++;
      continue;
    }
    feedIdsMap.set(entry.feed, entry.ids);
    for (const id of entry.ids) {
      if (!seenIds.has(id)) {
        seenIds.add(id);
        uniqueStoryIds.push(id);
      }
    }
  }

  const existingMap = await loadExistingStoryStates(uniqueStoryIds, db);
  const availableStoryIds = new Set<number>(existingMap.keys());
  const persistedIds = new Set<number>();
  const fbHeaderCache = new Map<number, FirebaseItem | null>();

  const publishFeedItems = async () => {
    const now = Date.now();
    for (const [feed, ids] of feedIdsMap.entries()) {
      const validIds = ids.filter((id) => persistedIds.has(id) || availableStoryIds.has(id));
      if (validIds.length > 0) {
        await storiesRepo.replaceFeedItems(feed, validIds, now, db);
      }
    }
  };

  // Stage 1: Eagerly fetch lightweight story headers for the first screen (top 20)
  // and immediately publish them to SQLite so the feed displays right away.
  const eagerIds = signal?.aborted ? [] : uniqueStoryIds.slice(0, EAGER_FIRST_SCREEN_COUNT);
  if (eagerIds.length > 0) {
    const eagerHeaders = await headerPool.map(eagerIds, async (storyId) => {
      if (signal?.aborted) return null;
      try {
        const fbHeader = await fetchFirebaseItem(storyId, signal, timeoutMs);
        fbHeaderCache.set(storyId, fbHeader);
        return fbHeader;
      } catch {
        fbHeaderCache.set(storyId, null);
        return null;
      }
    });

    const eagerStories: StoryInput[] = [];
    for (const fbHeader of eagerHeaders) {
      if (fbHeader && !fbHeader.deleted && !fbHeader.dead) {
        eagerStories.push(normalizeFirebaseStory(fbHeader));
      }
    }

    if (eagerStories.length > 0) {
      await db.withTransactionAsync(async (tx) => {
        await storiesRepo.upsertStories(eagerStories, tx);
        for (const s of eagerStories) {
          persistedIds.add(s.id);
          availableStoryIds.add(s.id);
        }
        const now = Date.now();
        for (const [feed, ids] of feedIdsMap.entries()) {
          const validIds = ids.filter((id) => persistedIds.has(id) || availableStoryIds.has(id));
          if (validIds.length > 0) {
            await storiesRepo.replaceFeedItems(feed, validIds, now, tx);
          }
        }
      });
      onFeedReady?.();
    }
  }

  // Stage 2: Progressively fetch remaining headers + full comment trees in small chunks
  // with gentle concurrency and main-thread yields so the UI stays responsive.
  let storiesFetched = 0;
  let storiesSkippedDelta = 0;
  let commentsSynced = 0;
  let abortedEarly = Boolean(signal?.aborted);
  const reportThreadProgress = (id: number, progress: number | null) => {
    if (!downloadingArticles.has(id)) deps.onStoryProgress?.(id, progress);
  };

  for (let offset = 0; offset < uniqueStoryIds.length; offset += PROGRESSIVE_CHUNK_SIZE) {
    if (signal?.aborted) {
      abortedEarly = true;
      break;
    }

    if (offset > 0) {
      const flight = await syncJobsRepo.getActiveOrLatestJob('flight', db);
      const currentSettings = deps.getSettings();
      if (currentSettings.manualOfflineMode || flight?.status === 'running') {
        abortedEarly = true;
        break;
      }
      const currentNet = await deps.getNetworkState();
      const wifiRequired = options.isBackground && currentSettings.bgWifiOnly;
      if (!isNetworkOnline(currentNet) || (wifiRequired && currentNet.type !== 'wifi')) {
        abortedEarly = true;
        break;
      }
    }

    if (offset > 0 && !options.isBackground) {
      await yieldToEventLoop(CHUNK_YIELD_MS);
    }

    const chunkIds = uniqueStoryIds.slice(offset, offset + PROGRESSIVE_CHUNK_SIZE);
    const chunkPayloads = await bgPool.map(
      chunkIds,
      async (storyId): Promise<FetchedThreadPayload | null> => {
        if (signal?.aborted) return null;

        let fbHeader: FirebaseItem | null = null;
        if (fbHeaderCache.has(storyId)) {
          fbHeader = fbHeaderCache.get(storyId) ?? null;
        } else {
          try {
            fbHeader = await fetchFirebaseItem(storyId, signal, timeoutMs);
          } catch {
            fbHeader = null;
          }
        }

        if (signal?.aborted) return null;

        if (fbHeader && (fbHeader.deleted || fbHeader.dead)) {
          return null;
        }

        const existing = existingMap.get(storyId);
        if (
          !options.force &&
          fbHeader &&
          existing &&
          existing.comments_cached === 1 &&
          typeof fbHeader.descendants === 'number' &&
          existing.last_synced_descendants === fbHeader.descendants
        ) {
          storiesSkippedDelta++;
          return {
            story: normalizeFirebaseStory(fbHeader),
            comments: null,
            syncedDescendants: fbHeader.descendants,
          };
        }

        reportThreadProgress(storyId, 0.15);
        try {
          const payload = await fetchFullThreadWithFallback(storyId, fbHeader, timeoutMs, signal);
          storiesFetched++;
          reportThreadProgress(storyId, payload.story.url ? 0.45 : 0.9);
          return payload;
        } catch {
          if (!signal?.aborted) {
            errors++;
          }
          reportThreadProgress(storyId, null);
          // Even when both comment sources fail, retain the header so the
          // linked article can be cached and the missing thread retried.
          return fbHeader && !signal?.aborted
            ? { story: normalizeFirebaseStory(fbHeader), comments: null, syncedDescendants: -1 }
            : null;
        }
      }
    );

    const validChunk = chunkPayloads.filter((p): p is FetchedThreadPayload => p !== null);
    if (validChunk.length > 0) {
      await db.withTransactionAsync(async (tx) => {
        await storiesRepo.upsertStories(
          validChunk.map((b) => b.story),
          tx
        );
        const now = Date.now();
        for (const item of validChunk) {
          persistedIds.add(item.story.id);
          availableStoryIds.add(item.story.id);
          if (item.comments !== null) {
            await commentsRepo.replaceStoryComments(item.story.id, item.comments, tx);
            await storiesRepo.markCommentsSynced(item.story.id, item.syncedDescendants, now, tx);
            commentsSynced += item.comments.length;
          }
        }
      });

      // Stream newly cached stories into feed_items incrementally as chunks complete
      if (offset >= EAGER_FIRST_SCREEN_COUNT) {
        await publishFeedItems();
        onFeedReady?.();
      }
    }

    for (const storyId of chunkIds) {
      reportThreadProgress(storyId, null);
    }

    if (signal?.aborted) {
      abortedEarly = true;
      break;
    }
  }

  let prunedCount = 0;
  if (!abortedEarly) {
    // Final feed_items publish ensuring exact rank order for all fetched stories
    const existingInDb = await loadExistingStoryStates(uniqueStoryIds, db);
    for (const [feed, ids] of feedIdsMap.entries()) {
      const validIds = ids.filter((id) => persistedIds.has(id) || existingInDb.has(id));
      await storiesRepo.replaceFeedItems(feed, validIds, Date.now(), db);
    }

    // Preserve active stories currently referenced in feed_items (plus bookmarks & outbox handled by repo)
    const activeFeedRows = await db.getAllAsync<{ story_id: number }>(
      `SELECT DISTINCT story_id FROM feed_items`
    );
    const keepIds = new Set<number>(activeFeedRows.map((r) => r.story_id));
    for (const id of persistedIds) {
      keepIds.add(id);
    }

    // Also preserve stories from a larger non-cancelled Flight Sync job so rollingSync doesn't clobber Flight cache
    const latestFlightJob = await db.getFirstAsync<{ id: string; target_count: number }>(
      `SELECT id, target_count
       FROM sync_jobs
       WHERE mode = 'flight' AND status != 'cancelled'
       ORDER BY started_at DESC
       LIMIT 1`
    );
    if (latestFlightJob && latestFlightJob.target_count > limit) {
      const flightItems = await db.getAllAsync<{ story_id: number }>(
        `SELECT story_id FROM sync_job_items WHERE job_id = ?`,
        [latestFlightJob.id]
      );
      for (const row of flightItems) {
        keepIds.add(row.story_id);
      }
    }

    prunedCount = await storiesRepo.pruneUnbookmarked(keepIds, deps.fileStorage, db);
    // A partial refresh or a visit to another tab must not postpone the scheduled feeds.
    if (errors === 0 && settings.autoIncludeFeeds.every(feed => feedIdsMap.has(feed))) {
      await metaRepo.set(LAST_ROLLING_SYNC_META_KEY, String(Date.now()), db);
    }
  }

  return {
    skipped: false,
    feedsSynced: [...feedIdsMap.keys()],
    storiesTotal: uniqueStoryIds.length,
    storiesFetched,
    storiesSkippedDelta,
    commentsSynced,
    prunedCount,
    errors,
    durationMs: Date.now() - startedAt,
  };
}

export function stopRollingArticleCache(): void {
  if (inFlightArticleCache) {
    inFlightArticleCache.controller.abort();
  }
}

export async function runRollingArticleCache(
  deps: SyncRuntimeDeps,
  options: RollingSyncOptions & { attemptedIds?: Set<number> } = {}
): Promise<RollingArticleCacheResult> {
  // Another pass may have taken its snapshot before our feed was published.
  // Serialize downloads, then query SQLite again for this caller's remaining work.
  while (inFlightArticleCache) {
    await inFlightArticleCache.promise.catch(() => {});
  }

  const controller = new AbortController();
  const startedAt = Date.now();
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const budgetTimer =
    typeof options.maxDurationMs === 'number' && options.maxDurationMs > 0
      ? setTimeout(() => controller.abort(), options.maxDurationMs)
      : null;

  const runner = (async (): Promise<RollingArticleCacheResult> => {
    if (controller.signal.aborted) {
      return {
        skipped: false,
        attempted: 0,
        cached: 0,
        failed: 0,
        skippedCap: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    const db = deps.db ?? getDb();
    const settings = deps.getSettings();

    if (settings.manualOfflineMode) {
      return {
        skipped: true,
        skipReason: 'manual_offline',
        attempted: 0,
        cached: 0,
        failed: 0,
        skippedCap: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    const net = await deps.getNetworkState();
    if (!isNetworkOnline(net)) {
      return {
        skipped: true,
        skipReason: 'offline',
        attempted: 0,
        cached: 0,
        failed: 0,
        skippedCap: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    if (options.isBackground && settings.bgWifiOnly && net.type !== 'wifi') {
      return {
        skipped: true,
        skipReason: 'wifi_required',
        attempted: 0,
        cached: 0,
        failed: 0,
        skippedCap: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    const activeFlight = await syncJobsRepo.getActiveOrLatestJob('flight', db);
    if (activeFlight && activeFlight.status === 'running') {
      return {
        skipped: true,
        skipReason: 'flight_active',
        attempted: 0,
        cached: 0,
        failed: 0,
        skippedCap: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    const limit = options.limit ?? settings.rollingDepth ?? 100;
    const feeds = rollingFeeds(deps, options);
    const placeholders = feeds.map(() => '?').join(',');

    // Select up to `limit` stories per active feed whose linked articles are not yet cached
    const rows = await db.getAllAsync<{ id: number; url: string }>(
      `SELECT s.id, s.url
       FROM (
         SELECT story_id, MIN(rank) AS best_rank
         FROM feed_items
         WHERE feed_type IN (${placeholders})
           AND rank <= ?
         GROUP BY story_id
       ) f
       JOIN stories s ON s.id = f.story_id
       LEFT JOIN articles a ON a.story_id = s.id
       LEFT JOIN hidden_stories h ON h.story_id = s.id
       WHERE s.url IS NOT NULL
         AND TRIM(s.url) != ''
         AND h.story_id IS NULL
         AND (a.status IS NULL OR a.status = 'pending'
           OR (a.status = 'failed' AND (? OR (
             a.fetched_at <= ? AND (a.http_status IS NULL OR a.http_status IN (408, 429) OR a.http_status >= 500)
           ))))
       ORDER BY CASE WHEN a.status = 'failed' THEN 1 ELSE 0 END, f.best_rank ASC`,
      [...feeds, limit, options.force ? 1 : 0, Date.now() - ARTICLE_RETRY_DELAY_MS]
    );
    const candidates = rows.filter(row => !options.attemptedIds?.has(row.id));

    if (candidates.length === 0) {
      return {
        skipped: false,
        attempted: 0,
        cached: 0,
        failed: 0,
        skippedCap: 0,
        durationMs: Date.now() - startedAt,
      };
    }

    const storageCapBytes =
      settings.storageCapMb > 0
        ? Math.max(20, settings.storageCapMb) * 1024 * 1024
        : Number.POSITIVE_INFINITY;
    let totalStoredBytes = (await articlesRepo.getStorageStats(db)).totalBytes;
    if (totalStoredBytes >= storageCapBytes) {
      return {
        skipped: true,
        skipReason: 'storage_cap',
        attempted: 0,
        cached: 0,
        failed: 0,
        skippedCap: candidates.length,
        durationMs: Date.now() - startedAt,
      };
    }

    if (!inFlightRollingSync) deps.onRollingSyncStateChange?.(true);
    let attempted = 0;
    let cached = 0;
    let failed = 0;
    let skippedCap = 0;

    await runWithConcurrency(
      candidates,
      async (candidate) => {
        if (controller.signal.aborted) return;

        const currentSettings = deps.getSettings();
        if (currentSettings.manualOfflineMode) {
          controller.abort();
          return;
        }
        const currentNet = await deps.getNetworkState();
        if (!isNetworkOnline(currentNet)) {
          controller.abort();
          return;
        }
        if (options.isBackground && currentSettings.bgWifiOnly && currentNet.type !== 'wifi') {
          controller.abort();
          return;
        }

        const flightNow = await syncJobsRepo.getActiveOrLatestJob('flight', db);
        if (flightNow && flightNow.status === 'running') {
          controller.abort();
          return;
        }

        const capBytes =
          currentSettings.storageCapMb > 0
            ? Math.max(20, currentSettings.storageCapMb) * 1024 * 1024
            : Number.POSITIVE_INFINITY;
        if (totalStoredBytes >= capBytes) {
          skippedCap++;
          return;
        }

        if (controller.signal.aborted) return;
        attempted++;
        options.attemptedIds?.add(candidate.id);
        downloadingArticles.add(candidate.id);
        deps.onStoryProgress?.(candidate.id, 0.5);
        const timeoutMs = (currentSettings.requestTimeoutSec ?? 12) * 1000;
        try {
          const result = await extractAndStoreArticle(
            candidate.id,
            candidate.url,
            {
              articleMode: currentSettings.articleMode,
              imageCaching: currentSettings.imageCaching,
              perArticleMaxBytes: (currentSettings.perArticleMaxMb ?? 5) * 1024 * 1024,
              timeoutMs,
              onProgress: (p) => deps.onStoryProgress?.(candidate.id, 0.5 + p * 0.48),
            },
            deps.fileStorage,
            controller.signal,
            db
          );
          if (result.status === 'cached') {
            cached++;
            totalStoredBytes += result.bytes_size + result.image_bytes_size;
          } else {
            failed++;
          }
        } catch {
          failed++;
        } finally {
          deps.onStoryProgress?.(candidate.id, null);
          downloadingArticles.delete(candidate.id);
          if (!controller.signal.aborted && !options.isBackground && candidates.length > 1) {
            await yieldToEventLoop(ARTICLE_YIELD_MS);
          }
        }
      },
      {
        concurrency: ROLLING_ARTICLE_CONCURRENCY,
      }
    );

    return {
      skipped: false,
      attempted,
      cached,
      failed,
      skippedCap,
      durationMs: Date.now() - startedAt,
    };
  })().finally(() => {
    if (budgetTimer !== null) {
      clearTimeout(budgetTimer);
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
    if (inFlightArticleCache?.controller === controller) {
      inFlightArticleCache = null;
      if (!inFlightRollingSync) deps.onRollingSyncStateChange?.(false);
    }
  });

  inFlightArticleCache = { controller, promise: runner };
  return await runner;
}

export async function runRollingSync(
  deps: SyncRuntimeDeps,
  options: RollingSyncOptions = {},
  onFeedReady?: () => void
): Promise<RollingSyncResult> {
  const feeds = rollingFeeds(deps, options);
  const limit = options.limit ?? deps.getSettings().rollingDepth;
  const key = JSON.stringify([feeds, limit, !!options.force, !!options.isBackground]);
  while (inFlightRollingSync) {
    if (inFlightRollingSync.key === key) return inFlightRollingSync.promise;
    await inFlightRollingSync.promise.catch(() => {});
  }

  deps.onRollingSyncStateChange?.(true);
  const promise = executeRollingSync(deps, { ...options, feeds, limit }, onFeedReady).finally(() => {
    inFlightRollingSync = null;
    if (!inFlightArticleCache) deps.onRollingSyncStateChange?.(false);
  });
  inFlightRollingSync = { key, promise };
  return promise;
}

export function isRollingSyncRunning(): boolean {
  return inFlightRollingSync !== null || inFlightArticleCache !== null;
}
