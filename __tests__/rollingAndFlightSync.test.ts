import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeModules } from 'react-native';
import {
  articlesRepo,
  closeDb,
  commentsRepo,
  initDbWithExecutor,
  outboxRepo,
  setDbExecutor,
  storiesRepo,
  syncJobsRepo,
} from '@/db';
import type { SyncJobRecord } from '@/db/types';
import {
  cancelFlightSync,
  DEFAULT_SYNC_SETTINGS,
  EAGER_FIRST_SCREEN_COUNT,
  pauseFlightSync,
  resumeFlightSync,
  retryFailedFlightSync,
  runRollingArticleCache,
  runRollingSync,
  startFlightSync,
  stopRollingArticleCache,
  type NetworkSnapshot,
  type SyncRuntimeDeps,
  type SyncRuntimeSettings,
} from '@/sync';
import { NodeSqliteAdapter } from '@/db/nodeSqliteAdapter';
import { NodeFsStorageAdapter } from '@/utils/nodeFileStorage';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function htmlResponse(html: string, url: string, status = 200): Response {
  const bytes = new TextEncoder().encode(html);
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    }),
    arrayBuffer: async () => bytes.buffer,
    text: async () => html,
  } as unknown as Response;
}

describe('Rolling Sync & Flight Sync Orchestrators', () => {
  let db: NodeSqliteAdapter;
  let tempDir: string;
  let fileStorage: NodeFsStorageAdapter;
  let settings: SyncRuntimeSettings;
  let network: NetworkSnapshot;

  const makeDeps = (overrides: Partial<SyncRuntimeDeps> = {}): SyncRuntimeDeps => ({
    db,
    fileStorage,
    getSettings: () => settings,
    getNetworkState: () => network,
    getAuthCookie: async () => 'user=alice&token',
    getUsername: () => 'alice',
    ...overrides,
  });

  beforeEach(async () => {
    db = new NodeSqliteAdapter(':memory:');
    await initDbWithExecutor(db);
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cachernews-sync-test-'));
    fileStorage = new NodeFsStorageAdapter(tempDir);
    settings = { ...DEFAULT_SYNC_SETTINGS };
    network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
  });

  afterEach(async () => {
    stopRollingArticleCache();
    await cancelFlightSync(undefined, db).catch(() => {});
    vi.unstubAllGlobals();
    await closeDb();
    setDbExecutor(null);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('runRollingSync', () => {
    it('skips cleanly when manualOfflineMode, offline, or background wifi-only constraint applies', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      settings.manualOfflineMode = true;
      const r1 = await runRollingSync(makeDeps());
      expect(r1.skipped).toBe(true);
      expect(r1.skipReason).toBe('manual_offline');

      settings.manualOfflineMode = false;
      network = { isConnected: false, isInternetReachable: false, type: 'none' };
      const r2 = await runRollingSync(makeDeps());
      expect(r2.skipped).toBe(true);
      expect(r2.skipReason).toBe('offline');

      network = { isConnected: true, isInternetReachable: true, type: 'cellular' };
      settings.bgWifiOnly = true;
      const r3 = await runRollingSync(makeDeps(), { isBackground: true });
      expect(r3.skipped).toBe(true);
      expect(r3.skipReason).toBe('wifi_required');

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('uses Algolia primary, falls back to Firebase on Algolia error, respects delta check, and coalesces concurrent runs', async () => {
      let algoliaCallsFor101 = 0;
      let feedFetches = 0;
      let activeFetches = 0;
      let maxActiveFetches = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          activeFetches++;
          maxActiveFetches = Math.max(maxActiveFetches, activeFetches);
          try {
            await new Promise((r) => setTimeout(r, 8));

            if (url.endsWith('/topstories.json')) {
              feedFetches++;
              return jsonResponse([101, 102]);
            }
            if (url.endsWith('/item/101.json')) {
              return jsonResponse({
                id: 101,
                type: 'story',
                by: 'alice',
                title: 'Algolia Story',
                url: 'https://example.com/101',
                score: 55,
                descendants: 1,
                time: 1_700_000_001,
              });
            }
            if (url.endsWith('/item/102.json')) {
              return jsonResponse({
                id: 102,
                type: 'story',
                by: 'bob',
                title: 'Firebase Fallback Story',
                url: 'https://example.com/102',
                score: 88,
                descendants: 1,
                time: 1_700_000_002,
                kids: [1021],
              });
            }
            if (url.endsWith('/item/1021.json')) {
              return jsonResponse({
                id: 1021,
                type: 'comment',
                by: 'carol',
                parent: 102,
                text: '<p>Fallback comment from Firebase</p>',
                time: 1_700_000_010,
              });
            }
            if (url.endsWith('/items/101')) {
              algoliaCallsFor101++;
              return jsonResponse({
                id: 101,
                created_at_i: 1_700_000_001,
                type: 'story',
                author: 'alice',
                title: 'Algolia Story',
                url: 'https://example.com/101',
                text: null,
                points: 55,
                parent_id: null,
                story_id: 101,
                children: [
                  {
                    id: 1011,
                    created_at_i: 1_700_000_005,
                    type: 'comment',
                    author: 'dave',
                    title: null,
                    url: null,
                    text: '<p>Primary comment from Algolia</p>',
                    points: null,
                    parent_id: 101,
                    story_id: 101,
                    children: [],
                  },
                ],
              });
            }
            if (url.endsWith('/items/102')) {
              // Simulate Algolia outage for 102 -> forces Firebase fallback
              return jsonResponse({ error: 'Algolia unavailable' }, 503);
            }
            return jsonResponse({}, 404);
          } finally {
            activeFetches--;
          }
        })
      );

      // Single-flight mutex: concurrent triggers coalesce onto one run
      const [resA, resB] = await Promise.all([
        runRollingSync(makeDeps(), { limit: 50, feeds: ['top'] }),
        runRollingSync(makeDeps(), { limit: 50, feeds: ['top'] }),
      ]);

      expect(resA).toEqual(resB);
      expect(feedFetches).toBe(1);
      expect(maxActiveFetches).toBeLessThanOrEqual(6);
      expect(resA.storiesFetched).toBe(2);
      expect(resA.commentsSynced).toBe(2);

      const s101Comments = await commentsRepo.getCommentsForStory(101, db);
      const s102Comments = await commentsRepo.getCommentsForStory(102, db);
      expect(s101Comments[0]?.plain_text).toBe('Primary comment from Algolia');
      expect(s102Comments[0]?.plain_text).toBe('Fallback comment from Firebase');

      // Second sync with unchanged descendants skips full comment re-fetch
      const deltaRes = await runRollingSync(makeDeps(), { limit: 50, feeds: ['top'] });
      expect(deltaRes.storiesSkippedDelta).toBe(2);
      expect(deltaRes.storiesFetched).toBe(0);
      expect(algoliaCallsFor101).toBe(1);

      // force: true bypasses delta skip
      const forcedRes = await runRollingSync(makeDeps(), { limit: 50, feeds: ['top'], force: true });
      expect(forcedRes.storiesFetched).toBe(2);
      expect(algoliaCallsFor101).toBe(2);
    });

    it('prunes old unbookmarked threads while preserving bookmarked and pending outbox threads', async () => {
      await storiesRepo.upsertStories(
        [
          { id: 901, title: 'Old Unbookmarked', author: 'a', time: 100 },
          { id: 902, title: 'Old Bookmarked', author: 'b', time: 100 },
          { id: 903, title: 'Old Pending Outbox', author: 'c', time: 100 },
        ],
        db
      );
      await storiesRepo.setBookmarked(902, true, db);
      await outboxRepo.enqueue(
        {
          action_type: 'VOTE',
          target_id: 903,
          story_id: 903,
          payload_json: JSON.stringify({ direction: 'up' }),
        },
        db
      );

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith('/topstories.json')) return jsonResponse([904]);
          if (url.endsWith('/item/904.json')) {
            return jsonResponse({ id: 904, type: 'story', by: 'd', title: 'Fresh', score: 10, descendants: 0, time: 200 });
          }
          if (url.endsWith('/items/904')) {
            return jsonResponse({
              id: 904,
              created_at_i: 200,
              type: 'story',
              author: 'd',
              title: 'Fresh',
              url: null,
              text: null,
              points: 10,
              parent_id: null,
              story_id: 904,
              children: [],
            });
          }
          return jsonResponse({}, 404);
        })
      );

      const res = await runRollingSync(makeDeps(), { limit: 50, feeds: ['top'] });
      expect(res.prunedCount).toBe(1);
      expect(await storiesRepo.getStoryById(901, db)).toBeNull();
      expect(await storiesRepo.getStoryById(902, db)).not.toBeNull();
      expect(await storiesRepo.getStoryById(903, db)).not.toBeNull();
      expect(await storiesRepo.getStoryById(904, db)).not.toBeNull();
    });

    it('runRollingArticleCache automatically caches up to rollingDepth uncached articles and skips already cached/failed ones', async () => {
      await storiesRepo.upsertStories(
        [
          {
            id: 701,
            title: 'Uncached Article',
            url: 'https://example.com/a701',
            author: 'alice',
            time: 1000,
          },
          {
            id: 702,
            title: 'Already Cached Article',
            url: 'https://example.com/a702',
            author: 'bob',
            time: 1000,
          },
          {
            id: 703,
            title: 'Ask HN Self Post',
            url: null,
            author: 'carol',
            time: 1000,
          },
        ],
        db
      );
      await storiesRepo.replaceFeedItems('top', [701, 702, 703], Date.now(), db);
      await articlesRepo.upsertArticle(
        {
          story_id: 702,
          url: 'https://example.com/a702',
          status: 'cached',
          plain_text: 'Already cached',
          bytes_size: 1024,
        },
        db
      );

      const fetchedUrls: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          fetchedUrls.push(url);
          if (url === 'https://example.com/a701') {
            return htmlResponse(
              '<html><head><title>Article 701</title></head><body><article><h1>Article 701</h1><p>' +
                'Offline content ready for reading in CacherNews. '.repeat(12) +
                '</p></article></body></html>',
              url
            );
          }
          return new Response('Not found', { status: 404 });
        })
      );

      const res = await runRollingArticleCache(makeDeps(), { limit: 100, feeds: ['top'] });
      expect(res.skipped).toBe(false);
      expect(res.attempted).toBe(1);
      expect(res.cached).toBe(1);
      expect(res.failed).toBe(0);
      expect(fetchedUrls).toEqual(['https://example.com/a701']);

      const cached701 = await articlesRepo.getArticleByStoryId(701, db);
      expect(cached701?.status).toBe('cached');
    });

    it('eagerly persists and displays the first screen of stories before comment trees or remaining stories finish', async () => {
      const ids = Array.from({ length: 25 }, (_, i) => 2001 + i);
      let firstCommentCountAtFeedReady = -1;
      let releaseComments!: () => void;
      const commentGate = new Promise<void>((resolve) => {
        releaseComments = resolve;
      });
      let firstAlgoliaCalled = false;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith('/topstories.json')) return jsonResponse(ids);

          const fbMatch = url.match(/\/item\/(\d+)\.json$/);
          if (fbMatch) {
            const id = Number(fbMatch[1]);
            return jsonResponse({
              id,
              type: 'story',
              by: 'poster',
              title: `Story #${id}`,
              url: `https://example.com/${id}`,
              score: 100 - (id - 2000),
              descendants: 1,
              time: 1_700_000_000 + id,
            });
          }

          const algoliaMatch = url.match(/\/items\/(\d+)$/);
          if (algoliaMatch) {
            const id = Number(algoliaMatch[1]);
            if (!firstAlgoliaCalled) {
              firstAlgoliaCalled = true;
              const visibleNow = await storiesRepo.getFeedStories('top', {}, db);
              firstCommentCountAtFeedReady = visibleNow.length;
              releaseComments();
            }
            await commentGate;
            return jsonResponse({
              id,
              created_at_i: 1_700_000_000 + id,
              type: 'story',
              author: 'poster',
              title: `Story #${id}`,
              url: `https://example.com/${id}`,
              text: null,
              points: 100 - (id - 2000),
              parent_id: null,
              story_id: id,
              children: [],
            });
          }

          return jsonResponse({}, 404);
        })
      );

      const res = await runRollingSync(makeDeps(), { limit: 100, feeds: ['top'], isBackground: false });
      expect(firstCommentCountAtFeedReady).toBe(EAGER_FIRST_SCREEN_COUNT);
      expect(res.storiesTotal).toBe(25);
      expect(res.storiesFetched).toBe(25);

      const allVisible = await storiesRepo.getFeedStories('top', {}, db);
      expect(allVisible.length).toBe(25);
    });
  });

  describe('Flight Sync (start, pause, resume, cancel, retryFailed, storageCapMb)', () => {
    it('executes Phase 1 + Phase 2 with live progress, handles Retry Failed, and persists job state', async () => {
      let failStory2Once = true;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith('/topstories.json')) return jsonResponse([1, 2, 3]);
          if (url.endsWith('/item/1.json')) {
            return jsonResponse({ id: 1, type: 'story', by: 'u1', title: 'Article 1', url: 'https://a.example/1', score: 10, descendants: 1, time: 1000 });
          }
          if (url.endsWith('/item/2.json')) {
            return jsonResponse({ id: 2, type: 'story', by: 'u2', title: 'Article 2', url: 'https://a.example/2', score: 20, descendants: 0, time: 1001 });
          }
          if (url.endsWith('/item/3.json')) {
            return jsonResponse({ id: 3, type: 'story', by: 'u3', title: 'Ask HN: No URL', text: '<p>Self post</p>', score: 30, descendants: 0, time: 1002 });
          }
          if (url.endsWith('/items/1')) {
            return jsonResponse({
              id: 1,
              created_at_i: 1000,
              type: 'story',
              author: 'u1',
              title: 'Article 1',
              url: 'https://a.example/1',
              text: null,
              points: 10,
              parent_id: null,
              story_id: 1,
              children: [
                { id: 11, created_at_i: 1005, type: 'comment', author: 'c', title: null, url: null, text: '<p>Nice</p>', points: null, parent_id: 1, story_id: 1, children: [] },
              ],
            });
          }
          if (url.endsWith('/items/2')) {
            return jsonResponse({ id: 2, created_at_i: 1001, type: 'story', author: 'u2', title: 'Article 2', url: 'https://a.example/2', text: null, points: 20, parent_id: null, story_id: 2, children: [] });
          }
          if (url.endsWith('/items/3')) {
            return jsonResponse({ id: 3, created_at_i: 1002, type: 'story', author: 'u3', title: 'Ask HN: No URL', url: null, text: '<p>Self post</p>', points: 30, parent_id: null, story_id: 3, children: [] });
          }
          if (url === 'https://a.example/1') {
            return htmlResponse('<html><body><article><p>Article one cached body text.</p></article></body></html>', url);
          }
          if (url === 'https://a.example/2') {
            if (failStory2Once) {
              failStory2Once = false;
              return htmlResponse('Forbidden', url, 403);
            }
            return htmlResponse('<html><body><article><p>Article two recovered body text.</p></article></body></html>', url);
          }
          return jsonResponse({}, 404);
        })
      );

      const progressSnapshots: SyncJobRecord[] = [];
      const toasts: string[] = [];

      const summary = await startFlightSync(
        makeDeps({
          onProgress: (job) => progressSnapshots.push({ ...job }),
          onToast: (msg) => toasts.push(msg),
        }),
        100,
        ['top']
      );

      expect(summary.status).toBe('completed');
      expect(summary.threads).toBe(3);
      expect(summary.articlesCached).toBe(1);
      expect(summary.failed).toBe(1);
      expect(summary.skipped).toBe(0);
      expect(summary.storageCapReached).toBe(false);
      expect(progressSnapshots.some((j) => j.stage === 'comments')).toBe(true);
      expect(progressSnapshots.some((j) => j.stage === 'websites')).toBe(true);
      expect(toasts.some((t) => t.includes('Ready for Offline'))).toBe(true);

      // Retry Failed recovers story 2 without re-fetching story 1 or 3
      const retrySummary = await retryFailedFlightSync(makeDeps(), summary.jobId);
      expect(retrySummary?.status).toBe('completed');
      expect(retrySummary?.articlesCached).toBe(2);
      expect(retrySummary?.failed).toBe(0);
      expect((await articlesRepo.getArticleByStoryId(2, db))?.status).toBe('cached');
    });

    it('supports pauseFlightSync -> resumeFlightSync from persisted DB state and cancelFlightSync', async () => {
      let releaseSecondFetch!: () => void;
      const secondFetchGate = new Promise<void>((resolve) => {
        releaseSecondFetch = resolve;
      });
      let phase2Requests = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith('/topstories.json')) return jsonResponse([10, 11]);
          if (url.endsWith('/item/10.json')) {
            return jsonResponse({ id: 10, type: 'story', by: 'u', title: 'S10', url: 'https://b.example/10', score: 1, descendants: 0, time: 100 });
          }
          if (url.endsWith('/item/11.json')) {
            return jsonResponse({ id: 11, type: 'story', by: 'u', title: 'S11', url: 'https://b.example/11', score: 1, descendants: 0, time: 101 });
          }
          if (url.endsWith('/items/10')) {
            return jsonResponse({ id: 10, created_at_i: 100, type: 'story', author: 'u', title: 'S10', url: 'https://b.example/10', text: null, points: 1, parent_id: null, story_id: 10, children: [] });
          }
          if (url.endsWith('/items/11')) {
            return jsonResponse({ id: 11, created_at_i: 101, type: 'story', author: 'u', title: 'S11', url: 'https://b.example/11', text: null, points: 1, parent_id: null, story_id: 11, children: [] });
          }
          if (url.startsWith('https://b.example/')) {
            phase2Requests++;
            if (phase2Requests <= 2) {
              // Wait until test triggers pause
              await Promise.race([
                secondFetchGate,
                new Promise<void>((_, reject) => {
                  init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
                }),
              ]);
            }
            return htmlResponse('<html><body><article><p>Resumed body</p></article></body></html>', url);
          }
          return jsonResponse({}, 404);
        })
      );

      const flightPromise = startFlightSync(makeDeps(), 100, ['top']);

      // Wait until Phase 2 starts hitting b.example
      while (phase2Requests < 2) {
        await new Promise((r) => setTimeout(r, 5));
      }

      await pauseFlightSync(db);
      const pausedSummary = await flightPromise;
      expect(pausedSummary.status).toBe('paused');

      const pausedJob = await syncJobsRepo.getJobById(pausedSummary.jobId, db);
      expect(pausedJob?.status).toBe('paused');

      // Resume from persisted state
      releaseSecondFetch();
      const resumedSummary = await resumeFlightSync(makeDeps(), pausedSummary.jobId);
      expect(resumedSummary?.status).toBe('completed');
      expect(resumedSummary?.articlesCached).toBe(2);

      // Cancel on a separate paused job sets status = 'cancelled'
      await syncJobsRepo.createJob(
        { id: 'flight-to-cancel', mode: 'flight', target_count: 100, feed_types_json: '["top"]', status: 'paused', stage: 'websites' },
        db
      );
      await cancelFlightSync('flight-to-cancel', db);
      expect((await syncJobsRepo.getJobById('flight-to-cancel', db))?.status).toBe('cancelled');
    });

    it('enforces storageCapMb and skips remaining Phase 2 downloads when cap is exceeded', async () => {
      // Pre-populate DB storage stats so initial totalBytes >= 250 MB cap
      await storiesRepo.upsertStories([{ id: 50, title: 'Existing Big', author: 'x', time: 100 }], db);
      await articlesRepo.upsertArticle(
        {
          story_id: 50,
          url: 'https://old.example/big',
          status: 'cached',
          plain_text: 'existing',
          bytes_size: 250 * 1024 * 1024,
        },
        db
      );

      settings.storageCapMb = 250;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith('/topstories.json')) return jsonResponse([60]);
          if (url.endsWith('/item/60.json')) {
            return jsonResponse({ id: 60, type: 'story', by: 'u', title: 'Capped Story', url: 'https://cap.example/60', score: 1, descendants: 0, time: 200 });
          }
          if (url.endsWith('/items/60')) {
            return jsonResponse({ id: 60, created_at_i: 200, type: 'story', author: 'u', title: 'Capped Story', url: 'https://cap.example/60', text: null, points: 1, parent_id: null, story_id: 60, children: [] });
          }
          throw new Error(`Should not fetch external article when over cap: ${url}`);
        })
      );

      const toasts: string[] = [];
      const summary = await startFlightSync(
        makeDeps({ onToast: (m) => toasts.push(m) }),
        100,
        ['top']
      );

      expect(summary.status).toBe('completed');
      expect(summary.storageCapReached).toBe(true);
      expect(summary.articlesCached).toBe(0);
      expect(summary.skipped).toBe(1);
      expect(toasts.some((t) => t.includes('Storage cap reached'))).toBe(true);
    });

    it('starts, updates, and stops the Android foreground service across Flight Sync phases', async () => {
      const startSpy = vi.fn(async () => true);
      const updateSpy = vi.fn(async () => true);
      const stopSpy = vi.fn(async () => true);
      (NativeModules as Record<string, unknown>).FlightSyncService = {
        start: startSpy,
        update: updateSpy,
        stop: stopSpy,
      };

      try {
        vi.stubGlobal(
          'fetch',
          vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith('/topstories.json')) return jsonResponse([801]);
            if (url.endsWith('/item/801.json')) {
              return jsonResponse({
                id: 801,
                type: 'story',
                by: 'alice',
                title: 'Foreground Story',
                url: 'https://fgs.example/801',
                score: 12,
                descendants: 0,
                time: 500,
              });
            }
            if (url.endsWith('/items/801')) {
              return jsonResponse({
                id: 801,
                created_at_i: 500,
                type: 'story',
                author: 'alice',
                title: 'Foreground Story',
                url: 'https://fgs.example/801',
                text: null,
                points: 12,
                parent_id: null,
                story_id: 801,
                children: [],
              });
            }
            if (url === 'https://fgs.example/801') {
              return htmlResponse(
                '<html><head><title>FGS</title></head><body><article><h1>FGS</h1><p>' +
                  'Background download body text kept alive by foreground service. '.repeat(10) +
                  '</p></article></body></html>',
                url
              );
            }
            return jsonResponse({}, 404);
          })
        );

        const progressEvents: Array<{ storyId: number; progress: number | null }> = [];
        const summary = await startFlightSync(
          makeDeps({
            onStoryProgress: (storyId, progress) => {
              progressEvents.push({ storyId, progress });
            },
          }),
          100,
          ['top']
        );
        expect(summary.status).toBe('completed');
        expect(summary.threads).toBe(1);
        expect(summary.articlesCached).toBe(1);
        expect(startSpy).toHaveBeenCalledTimes(1);
        expect(updateSpy).toHaveBeenCalled();
        expect(stopSpy).toHaveBeenCalled();

        const storyEvents = progressEvents.filter((e) => e.storyId === 801);
        const numericValues = storyEvents
          .map((e) => e.progress)
          .filter((p): p is number => typeof p === 'number');
        expect(numericValues.length).toBeGreaterThanOrEqual(4);
        expect(Math.min(...numericValues)).toBeGreaterThan(0);
        expect(Math.max(...numericValues)).toBeGreaterThanOrEqual(0.9);
        expect(storyEvents[storyEvents.length - 1]?.progress).toBeNull();
      } finally {
        delete (NativeModules as Record<string, unknown>).FlightSyncService;
      }
    });
  });
});
