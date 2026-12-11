import { fetchAlgoliaItem, normalizeAlgoliaItem } from '../api/algoliaClient';
import {
  fetchFeedIds,
  fetchFirebaseItem,
  fetchFirebaseTree,
} from '../api/firebaseClient';
import { getDb } from '../db/client';
import { articlesRepo, commentsRepo, storiesRepo, syncJobsRepo } from '../db/repositories';
import type { DbExecutor, FeedType, SyncJobRecord } from '../db/types';
import { AbortError, runWithConcurrency } from '../utils/concurrencyPool';
import { extractDomain, normalizeUrl } from '../utils/urlNormalizer';
import { extractAndStoreArticle } from './articleExtractor';
import {
  startFlightForegroundService,
  stopFlightForegroundService,
  updateFlightForegroundService,
} from './foregroundSyncService';
import { stopRollingArticleCache } from './rollingSync';
import {
  isNetworkOnline,
  type ExtractorOptions,
  type FlightSyncSummary,
  type SyncRuntimeDeps,
} from './types';

const FLIGHT_CONCURRENCY = 6;

class ItemDeadlineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ItemDeadlineError';
  }
}

async function runWithItemDeadline<T>(
  task: (itemSignal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parentSignal: AbortSignal
): Promise<T> {
  if (parentSignal.aborted) {
    throw new AbortError(typeof parentSignal.reason === 'string' ? parentSignal.reason : 'Aborted');
  }

  const itemController = new AbortController();
  const onParentAbort = () => {
    itemController.abort(parentSignal.reason ?? new AbortError('Aborted'));
  };
  parentSignal.addEventListener('abort', onParentAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      task(itemController.signal),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          const msg = `Flight sync item timed out after ${Math.round(timeoutMs / 1000)}s`;
          itemController.abort(new ItemDeadlineError(msg));
          reject(new ItemDeadlineError(msg));
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    if (parentSignal.aborted) {
      throw err instanceof AbortError ? err : new AbortError('Aborted');
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

interface ActiveFlightRun {
  jobId: string;
  controller: AbortController;
  controlStatus: 'running' | 'paused' | 'cancelled';
  promise: Promise<FlightSyncSummary | null>;
}

let activeRun: ActiveFlightRun | null = null;

export function isFlightSyncRunning(): boolean {
  return activeRun !== null;
}

export function getActiveFlightSyncJobId(): string | null {
  return activeRun && activeRun.jobId !== 'pending' ? activeRun.jobId : null;
}

function buildSummary(job: SyncJobRecord, storageCapReached: boolean): FlightSyncSummary {
  const totalMb = Number((job.bytes_downloaded / (1024 * 1024)).toFixed(2));
  return {
    jobId: job.id,
    status: job.status,
    threads: job.completed_stories,
    articlesCached: job.completed_articles,
    skipped: job.skipped_articles,
    failed: job.failed_articles,
    totalMb,
    bytesDownloaded: job.bytes_downloaded,
    storageCapReached,
  };
}

async function syncCountersFromItems(jobId: string, db: DbExecutor): Promise<SyncJobRecord> {
  const items = await db.getAllAsync<{
    phase1_status: string;
    phase2_status: string;
    url: string | null;
  }>(
    `SELECT phase1_status, phase2_status, url FROM sync_job_items WHERE job_id = ?`,
    [jobId]
  );

  let completedStories = 0;
  let totalArticles = 0;
  let completedArticles = 0;
  let failedArticles = 0;
  let skippedArticles = 0;

  for (const item of items) {
    if (item.phase1_status === 'done') completedStories++;
    if (item.url) {
      totalArticles++;
      if (item.phase2_status === 'done') completedArticles++;
      else if (item.phase2_status === 'failed') failedArticles++;
      else if (item.phase2_status === 'skipped') skippedArticles++;
    }
  }

  await syncJobsRepo.updateJobProgress(
    jobId,
    {
      total_stories: items.length,
      completed_stories: completedStories,
      total_articles: totalArticles,
      completed_articles: completedArticles,
      failed_articles: failedArticles,
      skipped_articles: skippedArticles,
    },
    db
  );

  const updated = await syncJobsRepo.getJobById(jobId, db);
  if (!updated) {
    throw new Error(`Sync job ${jobId} not found`);
  }
  return updated;
}

async function ensureOnlineForFlightSync(deps: SyncRuntimeDeps): Promise<void> {
  const settings = deps.getSettings();
  if (settings.manualOfflineMode) {
    deps.onToast?.('Disable Manual Offline Mode to run Flight Sync');
    throw new Error('Manual Offline Mode is enabled');
  }
  const net = await deps.getNetworkState();
  if (!isNetworkOnline(net)) {
    deps.onToast?.('Internet connection required for Flight Sync');
    throw new Error('Device is offline');
  }
}

async function fetchPhase1Thread(storyId: number, timeoutMs: number, signal: AbortSignal) {
  let fbHeader = null;
  try {
    fbHeader = await fetchFirebaseItem(storyId, signal, timeoutMs);
  } catch (err) {
    if (signal.aborted || err instanceof AbortError) throw new AbortError();
  }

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
    return {
      story,
      comments,
      syncedDescendants: fbHeader?.descendants ?? story.descendants ?? comments.length,
    };
  } catch (err) {
    if (signal.aborted || err instanceof AbortError) throw new AbortError();
    const { story, comments } = await fetchFirebaseTree(storyId, signal, FLIGHT_CONCURRENCY);
    return {
      story,
      comments,
      syncedDescendants: story.descendants ?? comments.length,
    };
  }
}

function formatJobNotification(job: SyncJobRecord): {
  title: string;
  text: string;
  progress: number;
  max: number;
} {
  const mb = (job.bytes_downloaded / (1024 * 1024)).toFixed(1);
  if (job.stage === 'websites') {
    const done = job.completed_articles + job.failed_articles + job.skipped_articles;
    const total = Math.max(job.total_articles, done);
    return {
      title: 'CacherNews Flight Sync',
      text: `Downloading articles (${done}/${total}) • ${mb} MB`,
      progress: done,
      max: total,
    };
  }
  const done = job.completed_stories;
  const total = Math.max(job.total_stories, job.target_count);
  return {
    title: 'CacherNews Flight Sync',
    text:
      job.stage === 'stories'
        ? `Fetching story list (${job.target_count} threads)...`
        : `Caching stories & comments (${done}/${total})`,
    progress: done,
    max: total,
  };
}

async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new AbortError();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchPhase1ThreadWithRetry(
  storyId: number,
  timeoutMs: number,
  phase1ItemTimeoutMs: number,
  parentSignal: AbortSignal
) {
  try {
    return await runWithItemDeadline(
      (itemSignal) => fetchPhase1Thread(storyId, timeoutMs, itemSignal),
      phase1ItemTimeoutMs,
      parentSignal
    );
  } catch (err) {
    if (parentSignal.aborted || err instanceof AbortError) {
      throw new AbortError();
    }
    // Brief backoff retry once for transient network hiccups before marking Phase 1 failed
    await sleepWithAbort(1200, parentSignal);
    return await runWithItemDeadline(
      (itemSignal) => fetchPhase1Thread(storyId, timeoutMs, itemSignal),
      phase1ItemTimeoutMs,
      parentSignal
    );
  }
}

async function executeFlightJob(
  deps: SyncRuntimeDeps,
  runState: ActiveFlightRun,
  db: DbExecutor
): Promise<FlightSyncSummary> {
  const { jobId, controller } = runState;
  const signal = controller.signal;
  const settings = deps.getSettings();
  const timeoutMs = (settings.requestTimeoutSec ?? 12) * 1000;
  let storageCapReached = false;

  const emitLatest = async (forceNotification = false): Promise<SyncJobRecord> => {
    const job = await syncJobsRepo.getJobById(jobId, db);
    if (!job) throw new Error(`Sync job ${jobId} disappeared`);
    deps.onProgress?.(job);
    const notif = formatJobNotification(job);
    void updateFlightForegroundService(
      notif.title,
      notif.text,
      notif.progress,
      notif.max,
      forceNotification
    );
    return job;
  };

  try {
    let job = await syncCountersFromItems(jobId, db);
    const initialNotif = formatJobNotification(job);
    await startFlightForegroundService(
      initialNotif.title,
      initialNotif.text,
      initialNotif.progress,
      initialNotif.max
    );
    deps.onProgress?.(job);

    if (job.total_stories === 0) {
      const targetFeeds: FeedType[] = (() => {
        try {
          const parsed = JSON.parse(job.feed_types_json) as FeedType[];
          return parsed.length > 0 ? parsed : ['top'];
        } catch {
          return ['top'];
        }
      })();
      const seen = new Set<number>();
      const collectedIds: number[] = [];
      for (const feed of targetFeeds) {
        if (signal.aborted) throw new AbortError();
        const ids = await fetchFeedIds(feed, job.target_count, signal, timeoutMs);
        for (const id of ids) {
          if (!seen.has(id)) {
            seen.add(id);
            collectedIds.push(id);
            if (collectedIds.length >= job.target_count) break;
          }
        }
        if (collectedIds.length >= job.target_count) break;
      }
      if (collectedIds.length > 0) {
        await syncJobsRepo.upsertJobItems(
          jobId,
          collectedIds.map((story_id) => ({
            story_id,
            url: null,
            phase1_status: 'pending',
            phase2_status: 'pending',
          })),
          db
        );
        await syncJobsRepo.updateJobProgress(
          jobId,
          { total_stories: collectedIds.length, stage: 'comments' },
          db
        );
        job = await syncCountersFromItems(jobId, db);
        deps.onProgress?.(job);
      }
    }

    // Phase 1: Stories + Comments
    const pendingPhase1 = await syncJobsRepo.getPendingPhase1Items(jobId, db);
    if (pendingPhase1.length > 0) {
      await syncJobsRepo.updateJobProgress(jobId, { stage: 'comments' }, db);
      await emitLatest(true);

      let completedStories = job.completed_stories;
      const phase1ItemTimeoutMs = Math.max(25_000, timeoutMs * 2 + 5_000);

      await runWithConcurrency(
        pendingPhase1,
        async (item) => {
          if (signal.aborted) throw new AbortError();
          deps.onStoryProgress?.(item.story_id, 0.15);
          try {
            const payload = await fetchPhase1ThreadWithRetry(
              item.story_id,
              timeoutMs,
              phase1ItemTimeoutMs,
              signal
            );
            if (signal.aborted) throw new AbortError();
            deps.onStoryProgress?.(item.story_id, payload.story.url ? 0.45 : 0.9);

            const now = Date.now();
            await db.withTransactionAsync(async (tx) => {
              await storiesRepo.upsertStories([payload.story], tx);
              await commentsRepo.replaceStoryComments(item.story_id, payload.comments, tx);
              await storiesRepo.markCommentsSynced(item.story_id, payload.syncedDescendants, now, tx);
              await tx.runAsync(
                `UPDATE sync_job_items
                 SET url = ?,
                     phase1_status = 'done',
                     phase2_status = CASE WHEN ? IS NULL OR ? = '' THEN 'skipped' ELSE phase2_status END,
                     error_message = NULL,
                     attempts = attempts + 1,
                     updated_at = ?
                 WHERE job_id = ? AND story_id = ?`,
                [
                  payload.story.url ?? null,
                  payload.story.url ?? null,
                  payload.story.url ?? null,
                  now,
                  jobId,
                  item.story_id,
                ]
              );
            });

            completedStories++;
            await syncJobsRepo.updateJobProgress(
              jobId,
              { completed_stories: completedStories },
              db
            );
            await emitLatest();
          } catch (err) {
            if (signal.aborted || err instanceof AbortError) {
              throw new AbortError();
            }
            const msg = err instanceof Error ? err.message : 'Phase 1 fetch failed';
            await syncJobsRepo.markItemPhase1(jobId, item.story_id, 'failed', msg, db);
            await syncJobsRepo.markItemPhase2(jobId, item.story_id, 'skipped', msg, db);
            await syncJobsRepo.addLog(
              {
                job_id: jobId,
                level: 'error',
                story_id: item.story_id,
                url: item.url,
                message: `Thread fetch failed: ${msg}`,
              },
              db
            );
          } finally {
            deps.onStoryProgress?.(item.story_id, null);
          }
        },
        { concurrency: FLIGHT_CONCURRENCY, signal }
      );

      // Refresh feed_items for primary feed if needed so fetched stories are browsable
      const parsedFeeds = (() => {
        try {
          return JSON.parse(job.feed_types_json) as FeedType[];
        } catch {
          return ['top'] as FeedType[];
        }
      })();
      if (parsedFeeds[0]) {
        const doneRows = await db.getAllAsync<{ story_id: number }>(
          `SELECT i.story_id
           FROM sync_job_items i
           INNER JOIN stories s ON s.id = i.story_id
           WHERE i.job_id = ? AND i.phase1_status = 'done'`,
          [jobId]
        );
        const existingFeed = await storiesRepo.getFeedStories(parsedFeeds[0], { includeHidden: true }, db);
        const existingSet = new Set(existingFeed.map((s) => s.id));
        const mergedIds = [
          ...existingFeed.map((s) => s.id),
          ...doneRows.map((r) => r.story_id).filter((id) => !existingSet.has(id)),
        ];
        if (mergedIds.length > 0) {
          await storiesRepo.replaceFeedItems(parsedFeeds[0], mergedIds, Date.now(), db);
        }
      }
    }

    if (signal.aborted) throw new AbortError();

    // Sync counters before Phase 2
    job = await syncCountersFromItems(jobId, db);

    // Phase 2: External Article Downloads
    const pendingPhase2 = await syncJobsRepo.getPendingPhase2Items(jobId, db);
    await syncJobsRepo.updateJobProgress(jobId, { stage: 'websites' }, db);
    job = await emitLatest(true);

    if (pendingPhase2.length > 0) {
      const extractorOptions: ExtractorOptions = {
        articleMode: settings.articleMode,
        imageCaching: settings.imageCaching,
        perArticleMaxBytes: (settings.perArticleMaxMb ?? 5) * 1024 * 1024,
        timeoutMs,
      };

      const storageCapBytes =
        settings.storageCapMb > 0 ? settings.storageCapMb * 1024 * 1024 : Number.POSITIVE_INFINITY;
      const initialStats = await articlesRepo.getStorageStats(db);
      let currentStorageBytes = initialStats.totalBytes;

      let completedArticles = job.completed_articles;
      let failedArticles = job.failed_articles;
      let skippedArticles = job.skipped_articles;
      let bytesDownloaded = job.bytes_downloaded;
      const phase2ItemTimeoutMs = Math.max(10_000, timeoutMs + 8_000);

      await runWithConcurrency(
        pendingPhase2,
        async (item) => {
          if (signal.aborted) throw new AbortError();

          let targetUrl = item.url;
          if (!targetUrl) {
            const storyRow = await storiesRepo.getStoryById(item.story_id, db);
            targetUrl = storyRow?.url ?? null;
          }

          if (!targetUrl) {
            await syncJobsRepo.markItemPhase2(jobId, item.story_id, 'skipped', null, db);
            skippedArticles++;
            await syncJobsRepo.updateJobProgress(
              jobId,
              { skipped_articles: skippedArticles },
              db
            );
            await emitLatest();
            return;
          }

          if (storageCapReached || currentStorageBytes >= storageCapBytes) {
            if (!storageCapReached) {
              storageCapReached = true;
              await syncJobsRepo.addLog(
                {
                  job_id: jobId,
                  level: 'warn',
                  story_id: item.story_id,
                  url: targetUrl,
                  message: `Storage cap reached (${settings.storageCapMb} MB)`,
                },
                db
              );
              deps.onToast?.(`Storage cap reached (${settings.storageCapMb} MB) — remaining articles skipped`);
            }
            await syncJobsRepo.markItemPhase2(
              jobId,
              item.story_id,
              'skipped',
              'Storage cap reached',
              db
            );
            skippedArticles++;
            await syncJobsRepo.updateJobProgress(
              jobId,
              { skipped_articles: skippedArticles },
              db
            );
            await emitLatest();
            return;
          }

          let article;
          deps.onStoryProgress?.(item.story_id, 0.5);
          try {
            article = await runWithItemDeadline(
              (itemSignal) =>
                extractAndStoreArticle(
                  item.story_id,
                  targetUrl,
                  {
                    ...extractorOptions,
                    onProgress: (p) => deps.onStoryProgress?.(item.story_id, 0.5 + p * 0.48),
                  },
                  deps.fileStorage,
                  itemSignal,
                  db
                ),
              phase2ItemTimeoutMs,
              signal
            );
          } catch (err) {
            deps.onStoryProgress?.(item.story_id, null);
            if (signal.aborted || err instanceof AbortError) {
              throw new AbortError();
            }
            const errMsg = err instanceof Error ? err.message : 'Article download timed out';
            await articlesRepo.upsertArticle(
              {
                story_id: item.story_id,
                url: targetUrl,
                status: 'failed',
                content_type: 'html',
                error_message: errMsg,
                http_status: null,
              },
              db
            );
            await syncJobsRepo.markItemPhase2(jobId, item.story_id, 'failed', errMsg, db);
            failedArticles++;
            await syncJobsRepo.addLog(
              {
                job_id: jobId,
                level: 'error',
                story_id: item.story_id,
                url: targetUrl,
                message: errMsg,
              },
              db
            );
            await syncJobsRepo.updateJobProgress(
              jobId,
              {
                completed_articles: completedArticles,
                failed_articles: failedArticles,
                skipped_articles: skippedArticles,
                bytes_downloaded: bytesDownloaded,
              },
              db
            );
            await emitLatest();
            return;
          }

          if (signal.aborted) {
            deps.onStoryProgress?.(item.story_id, null);
            throw new AbortError();
          }

          deps.onStoryProgress?.(item.story_id, null);
          if (article.status === 'cached') {
            await syncJobsRepo.markItemPhase2(jobId, item.story_id, 'done', null, db);
            completedArticles++;
            const deltaBytes = article.bytes_size + article.image_bytes_size;
            bytesDownloaded += deltaBytes;
            currentStorageBytes += deltaBytes;
          } else if (article.status === 'unsupported') {
            await syncJobsRepo.markItemPhase2(
              jobId,
              item.story_id,
              'skipped',
              article.error_message,
              db
            );
            skippedArticles++;
          } else {
            await syncJobsRepo.markItemPhase2(
              jobId,
              item.story_id,
              'failed',
              article.error_message ?? 'Download failed',
              db
            );
            failedArticles++;
            await syncJobsRepo.addLog(
              {
                job_id: jobId,
                level: 'error',
                story_id: item.story_id,
                url: targetUrl,
                message: article.error_message ?? 'Article download failed',
              },
              db
            );
          }

          await syncJobsRepo.updateJobProgress(
            jobId,
            {
              completed_articles: completedArticles,
              failed_articles: failedArticles,
              skipped_articles: skippedArticles,
              bytes_downloaded: bytesDownloaded,
            },
            db
          );
          await emitLatest();
        },
        { concurrency: FLIGHT_CONCURRENCY, signal }
      );
    }

    await syncJobsRepo.setJobStatus(jobId, 'completed', Date.now(), db);
    const finalJob = await emitLatest();
    const summary = buildSummary(finalJob, storageCapReached);

    await syncJobsRepo.addLog(
      {
        job_id: jobId,
        level: storageCapReached ? 'warn' : 'info',
        message: `Flight Sync completed: ${summary.threads} threads, ${summary.articlesCached} articles, ${summary.skipped} skipped, ${summary.failed} failed (${summary.totalMb} MB)`,
      },
      db
    );

    if (!storageCapReached) {
      deps.onToast?.(
        `Ready for Offline • ${summary.threads} threads • ${summary.articlesCached} articles • ${summary.totalMb} MB`
      );
    }
    return summary;
  } catch (err) {
    if (err instanceof AbortError || runState.controlStatus !== 'running') {
      const targetStatus = runState.controlStatus === 'cancelled' ? 'cancelled' : 'paused';
      const finishedAt = targetStatus === 'cancelled' ? Date.now() : null;
      await syncJobsRepo.setJobStatus(jobId, targetStatus, finishedAt, db);
      await syncJobsRepo.addLog(
        {
          job_id: jobId,
          level: 'info',
          message: `Flight Sync ${targetStatus}`,
        },
        db
      );
      const updated = await emitLatest();
      return buildSummary(updated, storageCapReached);
    }

    const msg = err instanceof Error ? err.message : 'Flight Sync failed';
    await syncJobsRepo.setJobStatus(jobId, 'failed', Date.now(), db);
    await syncJobsRepo.addLog(
      {
        job_id: jobId,
        level: 'error',
        message: `Flight Sync failed: ${msg}`,
      },
      db
    );
    await emitLatest(true);
    throw err;
  } finally {
    await stopFlightForegroundService();
  }
}

export async function startFlightSync(
  deps: SyncRuntimeDeps,
  count: 100 | 200 | 500,
  feeds?: FeedType[]
): Promise<FlightSyncSummary> {
  stopRollingArticleCache();
  if (activeRun) {
    const existing = await activeRun.promise;
    if (existing) return existing;
    if (activeRun) return (await activeRun.promise) as FlightSyncSummary;
  }

  const jobId = `flight_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const controller = new AbortController();
  const runState: ActiveFlightRun = {
    jobId,
    controller,
    controlStatus: 'running',
    promise: Promise.resolve(null),
  };
  activeRun = runState;

  const runner = (async (): Promise<FlightSyncSummary> => {
    const db = deps.db ?? getDb();
    let jobCreated = false;
    try {
      await ensureOnlineForFlightSync(deps);
      if (controller.signal.aborted) throw new AbortError();

      // Start the Android Foreground Service immediately while the app is still in the foreground
      await startFlightForegroundService(
        'CacherNews Flight Sync',
        `Fetching story list (${count} threads)...`,
        0,
        count
      );

      const settings = deps.getSettings();
      const timeoutMs = (settings.requestTimeoutSec ?? 12) * 1000;

      const targetFeeds: FeedType[] =
        feeds && feeds.length > 0
          ? [...new Set(feeds)]
          : settings.autoIncludeFeeds.length > 0
            ? [...new Set(settings.autoIncludeFeeds)]
            : ['top'];

      await syncJobsRepo.createJob(
        {
          id: jobId,
          mode: 'flight',
          target_count: count,
          feed_types_json: JSON.stringify(targetFeeds),
          status: 'running',
          stage: 'stories',
        },
        db
      );
      jobCreated = true;

      await syncJobsRepo.addLog(
        {
          job_id: jobId,
          level: 'info',
          message: `Started Flight Sync (${count} stories)`,
        },
        db
      );

      const seen = new Set<number>();
      const collectedIds: number[] = [];

      for (const feed of targetFeeds) {
        if (controller.signal.aborted) throw new AbortError();
        const ids = await fetchFeedIds(feed, count, controller.signal, timeoutMs);
        for (const id of ids) {
          if (!seen.has(id)) {
            seen.add(id);
            collectedIds.push(id);
            if (collectedIds.length >= count) break;
          }
        }
        if (collectedIds.length >= count) break;
      }

      if (controller.signal.aborted) throw new AbortError();

      await syncJobsRepo.upsertJobItems(
        jobId,
        collectedIds.map((story_id) => ({
          story_id,
          url: null,
          phase1_status: 'pending',
          phase2_status: 'pending',
        })),
        db
      );
      await syncJobsRepo.updateJobProgress(
        jobId,
        { total_stories: collectedIds.length, stage: 'comments' },
        db
      );

      return await executeFlightJob(deps, runState, db);
    } catch (err) {
      if (jobCreated && (err instanceof AbortError || runState.controlStatus !== 'running')) {
        const targetStatus = runState.controlStatus === 'cancelled' ? 'cancelled' : 'paused';
        await syncJobsRepo.setJobStatus(
          jobId,
          targetStatus,
          targetStatus === 'cancelled' ? Date.now() : null,
          db
        );
        const latest = await syncJobsRepo.getJobById(jobId, db);
        if (latest) {
          deps.onProgress?.(latest);
          return buildSummary(latest, false);
        }
      }
      if (jobCreated) {
        await syncJobsRepo.setJobStatus(jobId, 'failed', Date.now(), db).catch(() => {});
      }
      throw err;
    } finally {
      await stopFlightForegroundService();
      if (activeRun === runState) {
        activeRun = null;
      }
    }
  })();

  runState.promise = runner;
  return await runner;
}

export async function pauseFlightSync(db: DbExecutor = getDb()): Promise<void> {
  if (activeRun) {
    const current = activeRun;
    current.controlStatus = 'paused';
    current.controller.abort('paused');
    await current.promise.catch(() => {});
    return;
  }

  const latest = await syncJobsRepo.getActiveOrLatestJob('flight', db);
  if (latest && latest.status === 'running') {
    await syncJobsRepo.setJobStatus(latest.id, 'paused', null, db);
  }
}

export async function cancelFlightSync(jobId?: string, db: DbExecutor = getDb()): Promise<void> {
  if (activeRun && (!jobId || activeRun.jobId === jobId || activeRun.jobId === 'pending')) {
    const current = activeRun;
    current.controlStatus = 'cancelled';
    current.controller.abort('cancelled');
    await current.promise.catch(() => {});
    return;
  }

  const targetId = jobId ?? (await syncJobsRepo.getActiveOrLatestJob('flight', db))?.id;
  if (targetId) {
    await syncJobsRepo.setJobStatus(targetId, 'cancelled', Date.now(), db);
  }
}

export async function resumeFlightSync(
  deps: SyncRuntimeDeps,
  jobId?: string
): Promise<FlightSyncSummary | null> {
  stopRollingArticleCache();
  if (activeRun) {
    return await activeRun.promise;
  }

  const controller = new AbortController();
  const runState: ActiveFlightRun = {
    jobId: jobId ?? 'pending',
    controller,
    controlStatus: 'running',
    promise: Promise.resolve(null),
  };
  activeRun = runState;

  const runner = (async (): Promise<FlightSyncSummary | null> => {
    try {
      const db = deps.db ?? getDb();
      const job = jobId
        ? await syncJobsRepo.getJobById(jobId, db)
        : await syncJobsRepo.getActiveOrLatestJob('flight', db);

      if (!job || (job.status !== 'paused' && job.status !== 'running' && job.status !== 'failed')) {
        return null;
      }

      runState.jobId = job.id;
      if (controller.signal.aborted) {
        const targetStatus = runState.controlStatus === 'cancelled' ? 'cancelled' : 'paused';
        await syncJobsRepo.setJobStatus(
          job.id,
          targetStatus,
          targetStatus === 'cancelled' ? Date.now() : null,
          db
        );
        const latest = await syncJobsRepo.getJobById(job.id, db);
        return latest ? buildSummary(latest, false) : null;
      }

      await ensureOnlineForFlightSync(deps);
      await syncJobsRepo.setJobStatus(job.id, 'running', null, db);
      return await executeFlightJob(deps, runState, db);
    } finally {
      await stopFlightForegroundService();
      if (activeRun === runState) {
        activeRun = null;
      }
    }
  })();

  runState.promise = runner;
  return await runner;
}

export async function retryFailedFlightSync(
  deps: SyncRuntimeDeps,
  jobId?: string
): Promise<FlightSyncSummary | null> {
  stopRollingArticleCache();
  if (activeRun) {
    return await activeRun.promise;
  }

  const controller = new AbortController();
  const runState: ActiveFlightRun = {
    jobId: jobId ?? 'pending',
    controller,
    controlStatus: 'running',
    promise: Promise.resolve(null),
  };
  activeRun = runState;

  const runner = (async (): Promise<FlightSyncSummary | null> => {
    try {
      const db = deps.db ?? getDb();
      const job = jobId
        ? await syncJobsRepo.getJobById(jobId, db)
        : await syncJobsRepo.getActiveOrLatestJob('flight', db);

      if (!job) return null;
      runState.jobId = job.id;

      await ensureOnlineForFlightSync(deps);

      const resetCount = await syncJobsRepo.resetFailedPhase2(job.id, db);
      if (resetCount === 0 && job.status === 'completed') {
        return buildSummary(job, false);
      }

      await syncJobsRepo.setJobStatus(job.id, 'running', null, db);
      await syncJobsRepo.updateJobProgress(job.id, { stage: 'websites' }, db);
      await syncJobsRepo.addLog(
        {
          job_id: job.id,
          level: 'info',
          message: `Retrying ${resetCount} failed article(s)`,
        },
        db
      );

      return await executeFlightJob(deps, runState, db);
    } finally {
      await stopFlightForegroundService();
      if (activeRun === runState) {
        activeRun = null;
      }
    }
  })();

  runState.promise = runner;
  return await runner;
}
