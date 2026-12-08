import { fetchAlgoliaItem, normalizeAlgoliaItem } from '../api/algoliaClient';
import {
  fetchFeedIds,
  fetchFirebaseItem,
  fetchFirebaseTree,
  normalizeFirebaseStory,
} from '../api/firebaseClient';
import type { FirebaseItem } from '../api/types';
import { getDb } from '../db/client';
import { commentsRepo, metaRepo, storiesRepo } from '../db/repositories';
import type { CommentInput, DbExecutor, FeedType, StoryInput } from '../db/types';
import { createConcurrencyPool } from '../utils/concurrencyPool';
import { extractDomain, normalizeUrl } from '../utils/urlNormalizer';
import {
  isNetworkOnline,
  type RollingSyncOptions,
  type RollingSyncResult,
  type SyncRuntimeDeps,
} from './types';

export const LAST_ROLLING_SYNC_META_KEY = 'last_rolling_sync_at';
const ROLLING_CONCURRENCY = 6;
const DB_BATCH_SIZE = 12;

let inFlightRollingSync: Promise<RollingSyncResult> | null = null;

interface FetchedThreadPayload {
  story: StoryInput;
  comments: CommentInput[] | null; // null => delta skipped, keep existing comments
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
  timeoutMs: number
): Promise<FetchedThreadPayload> {
  try {
    const algoliaItem = await fetchAlgoliaItem(storyId, undefined, timeoutMs);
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
  } catch {
    const { story, comments } = await fetchFirebaseTree(storyId, undefined, ROLLING_CONCURRENCY);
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
  options: RollingSyncOptions = {}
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

  const limit = options.limit ?? settings.rollingDepth ?? 100;
  const rawFeeds =
    options.feeds && options.feeds.length > 0
      ? options.feeds
      : settings.autoIncludeFeeds.length > 0
        ? settings.autoIncludeFeeds
        : (['top'] as FeedType[]);
  const feeds = [...new Set<FeedType>(rawFeeds)];
  const timeoutMs = (settings.requestTimeoutSec ?? 12) * 1000;
  const pool = createConcurrencyPool(ROLLING_CONCURRENCY);

  const feedIdEntries = await pool.map(feeds, async (feed) => {
    try {
      const ids = await fetchFeedIds(feed, limit, undefined, timeoutMs);
      return { feed, ids, error: false };
    } catch {
      return { feed, ids: [] as number[], error: true };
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

  let storiesFetched = 0;
  let storiesSkippedDelta = 0;
  let commentsSynced = 0;

  const payloads = await pool.map(uniqueStoryIds, async (storyId): Promise<FetchedThreadPayload | null> => {
    let fbHeader: FirebaseItem | null = null;
    try {
      fbHeader = await fetchFirebaseItem(storyId, undefined, timeoutMs);
    } catch {
      fbHeader = null;
    }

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

    try {
      const payload = await fetchFullThreadWithFallback(storyId, fbHeader, timeoutMs);
      storiesFetched++;
      return payload;
    } catch {
      errors++;
      return null;
    }
  });

  const validPayloads = payloads.filter((p): p is FetchedThreadPayload => p !== null);
  const persistedIds = new Set<number>();

  for (let i = 0; i < validPayloads.length; i += DB_BATCH_SIZE) {
    const batch = validPayloads.slice(i, i + DB_BATCH_SIZE);
    await db.withTransactionAsync(async (tx) => {
      await storiesRepo.upsertStories(
        batch.map((b) => b.story),
        tx
      );
      const now = Date.now();
      for (const item of batch) {
        persistedIds.add(item.story.id);
        if (item.comments !== null) {
          await commentsRepo.replaceStoryComments(item.story.id, item.comments, tx);
          await storiesRepo.markCommentsSynced(item.story.id, item.syncedDescendants, now, tx);
          commentsSynced += item.comments.length;
        }
      }
    });
  }

  // Only insert feed_items for stories that exist in `stories` to satisfy FK constraint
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

  const prunedCount = await storiesRepo.pruneUnbookmarked(keepIds, deps.fileStorage, db);
  await metaRepo.set(LAST_ROLLING_SYNC_META_KEY, String(Date.now()), db);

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

export async function runRollingSync(
  deps: SyncRuntimeDeps,
  options?: RollingSyncOptions
): Promise<RollingSyncResult> {
  if (inFlightRollingSync) {
    return await inFlightRollingSync;
  }

  deps.onRollingSyncStateChange?.(true);
  inFlightRollingSync = executeRollingSync(deps, options).finally(() => {
    inFlightRollingSync = null;
    deps.onRollingSyncStateChange?.(false);
  });

  return await inFlightRollingSync;
}

export function isRollingSyncRunning(): boolean {
  return inFlightRollingSync !== null;
}
