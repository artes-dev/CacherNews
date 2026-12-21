import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  articlesRepo,
  closeDb,
  commentsRepo,
  initDbWithExecutor,
  metaRepo,
  setDbExecutor,
  storiesRepo,
  syncJobsRepo,
} from '@/db';
import { NodeSqliteAdapter } from '@/db/nodeSqliteAdapter';
import { DEFAULT_SETTINGS, SETTINGS_META_KEY, useSettingsStore } from '@/store/settingsStore';
import {
  CACHERNEWS_ROLLING_SYNC,
  DEFAULT_SYNC_SETTINGS,
  ensureBackgroundTaskDefined,
  intervalSettingToMinutes,
  intervalSettingToMs,
  intervalSettingToSeconds,
  isRollingSyncDue,
  LAST_ROLLING_SYNC_META_KEY,
  registerBackgroundSyncTask,
  runBackgroundSyncCycle,
  runIfRollingSyncDue,
  runRollingArticleCache,
  setBackgroundSyncDepsProvider,
  stopRollingArticleCache,
  unregisterBackgroundSyncTask,
  type NetworkSnapshot,
  type SyncRuntimeDeps,
  type SyncRuntimeSettings,
} from '@/sync';
import { NodeFsStorageAdapter } from '@/utils/nodeFileStorage';
import * as BackgroundTaskMock from './mocks/expo-background-task';
import * as FileSystemMock from './mocks/expo-file-system';
import * as TaskManagerMock from './mocks/expo-task-manager';
import * as NetInfoMock from './mocks/netinfo';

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

describe('Hourly Background Sync & Caching', () => {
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
    getAuthCookie: async () => null,
    getUsername: () => null,
    ...overrides,
  });

  beforeEach(async () => {
    TaskManagerMock.__resetMockTaskManager({ keepDefined: true });
    BackgroundTaskMock.__resetMockBackgroundTask();
    FileSystemMock.__resetMockFileSystem();
    NetInfoMock.__setMockNetInfoState({
      type: 'wifi',
      isConnected: true,
      isInternetReachable: true,
    });
    setBackgroundSyncDepsProvider(null);
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, hydrated: false });

    db = new NodeSqliteAdapter(':memory:');
    await initDbWithExecutor(db);
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cachernews-bgsync-test-'));
    fileStorage = new NodeFsStorageAdapter(tempDir);
    settings = { ...DEFAULT_SYNC_SETTINGS };
    network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
  });

  afterEach(async () => {
    stopRollingArticleCache();
    setBackgroundSyncDepsProvider(null);
    vi.unstubAllGlobals();
    await closeDb();
    setDbExecutor(null);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('Interval & Staleness Helpers', () => {
    it('converts bgRefreshInterval to minutes, seconds, and milliseconds accurately', () => {
      expect(intervalSettingToMinutes('30m')).toBe(30);
      expect(intervalSettingToMinutes('1h')).toBe(60);
      expect(intervalSettingToMinutes('3h')).toBe(180);
      expect(intervalSettingToMinutes('manual')).toBeNull();

      expect(intervalSettingToSeconds('1h')).toBe(3600);
      expect(intervalSettingToSeconds('manual')).toBeNull();

      expect(intervalSettingToMs('1h')).toBe(60 * 60 * 1000);
      expect(intervalSettingToMs('manual')).toBeNull();
    });

    it('computes isRollingSyncDue accurately for fresh, stale, never-synced, and manual modes', () => {
      const now = 1_700_000_000_000;
      expect(isRollingSyncDue(0, '1h', now)).toBe(true);
      expect(isRollingSyncDue(null, '1h', now)).toBe(true);
      expect(isRollingSyncDue(now - 59 * 60 * 1000, '1h', now)).toBe(false);
      expect(isRollingSyncDue(now - 60 * 60 * 1000, '1h', now)).toBe(true);
      expect(isRollingSyncDue(now - 31 * 60 * 1000, '30m', now)).toBe(true);
      expect(isRollingSyncDue(now - 2 * 60 * 60 * 1000, '3h', now)).toBe(false);
      expect(isRollingSyncDue(now - 3 * 60 * 60 * 1000, '3h', now)).toBe(true);
      expect(isRollingSyncDue(0, 'manual', now)).toBe(false);
    });
  });

  describe('Task Registration (WorkManager via expo-background-task)', () => {
    it('registers hourly task with minimumInterval in minutes, avoids resetting identical schedules, and re-registers on interval change or legacy migration', async () => {
      const ok1 = await registerBackgroundSyncTask('1h');
      expect(ok1).toBe(true);
      expect(await TaskManager.isTaskRegisteredAsync(CACHERNEWS_ROLLING_SYNC)).toBe(true);
      expect(await TaskManager.getTaskOptionsAsync(CACHERNEWS_ROLLING_SYNC)).toEqual({
        minimumInterval: 60,
      });
      expect(BackgroundTaskMock.__getMockRegisterCalls()).toHaveLength(1);
      expect(BackgroundTaskMock.__getMockUnregisterCalls()).toHaveLength(0);

      // Re-registering with the same interval ('1h') must be a no-op so WorkManager's countdown isn't reset
      const ok2 = await registerBackgroundSyncTask('1h');
      expect(ok2).toBe(true);
      expect(BackgroundTaskMock.__getMockRegisterCalls()).toHaveLength(1);
      expect(BackgroundTaskMock.__getMockUnregisterCalls()).toHaveLength(0);

      // Changing interval ('1h' -> '30m') must unregister first and re-register with 30 minutes
      const ok3 = await registerBackgroundSyncTask('30m');
      expect(ok3).toBe(true);
      expect(await TaskManager.getTaskOptionsAsync(CACHERNEWS_ROLLING_SYNC)).toEqual({
        minimumInterval: 30,
      });
      expect(BackgroundTaskMock.__getMockUnregisterCalls()).toEqual([CACHERNEWS_ROLLING_SYNC]);
      expect(BackgroundTaskMock.__getMockRegisterCalls()).toHaveLength(2);

      // Migrating from legacy seconds-based registration (3600) must unregister and re-register with 60 minutes
      TaskManagerMock.__setRegisteredTask(CACHERNEWS_ROLLING_SYNC, { minimumInterval: 3600 });
      const ok4 = await registerBackgroundSyncTask('1h');
      expect(ok4).toBe(true);
      expect(await TaskManager.getTaskOptionsAsync(CACHERNEWS_ROLLING_SYNC)).toEqual({
        minimumInterval: 60,
      });

      // Switching to 'manual' unregisters the task
      const okManual = await registerBackgroundSyncTask('manual');
      expect(okManual).toBe(false);
      expect(await TaskManager.isTaskRegisteredAsync(CACHERNEWS_ROLLING_SYNC)).toBe(false);
    });

    it('returns false gracefully when BackgroundTask is restricted or TaskManager unavailable', async () => {
      BackgroundTaskMock.__setMockBackgroundTaskStatus(BackgroundTask.BackgroundTaskStatus.Restricted);
      expect(await registerBackgroundSyncTask('1h')).toBe(false);

      BackgroundTaskMock.__setMockBackgroundTaskStatus(BackgroundTask.BackgroundTaskStatus.Available);
      TaskManagerMock.__setMockTaskManagerAvailable(false);
      expect(await registerBackgroundSyncTask('1h')).toBe(false);

      await unregisterBackgroundSyncTask();
    });
  });

  describe('Headless Background Task Execution', () => {
    it('bootstraps persisted settings headlessly (without depsProvider), pulls new stories + comments, caches linked articles, and logs diagnostics', async () => {
      // Persist settings to SQLite as if a previous foreground session saved them,
      // while in-memory settingsStore is unhydrated (cold headless wake)
      await metaRepo.setJson(
        SETTINGS_META_KEY,
        {
          ...DEFAULT_SETTINGS,
          bgRefreshInterval: '1h',
          bgWifiOnly: true,
          autoIncludeFeeds: ['top'],
          rollingDepth: 50,
          imageCaching: 'off',
        },
        db
      );
      useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, hydrated: false });
      setBackgroundSyncDepsProvider(null);

      const requestedUrls: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          requestedUrls.push(url);
          if (url.endsWith('/topstories.json')) return jsonResponse([501]);
          if (url.endsWith('/item/501.json')) {
            return jsonResponse({
              id: 501,
              type: 'story',
              by: 'alice',
              title: 'Headless Background Story',
              url: 'https://headless.example/post-501',
              score: 99,
              descendants: 1,
              time: 1_700_000_501,
            });
          }
          if (url.endsWith('/items/501')) {
            return jsonResponse({
              id: 501,
              created_at_i: 1_700_000_501,
              type: 'story',
              author: 'alice',
              title: 'Headless Background Story',
              url: 'https://headless.example/post-501',
              text: null,
              points: 99,
              parent_id: null,
              story_id: 501,
              children: [
                {
                  id: 5011,
                  created_at_i: 1_700_000_505,
                  type: 'comment',
                  author: 'bob',
                  title: null,
                  url: null,
                  text: '<p>Cached headlessly in background</p>',
                  points: null,
                  parent_id: 501,
                  story_id: 501,
                  children: [],
                },
              ],
            });
          }
          if (url === 'https://headless.example/post-501') {
            return htmlResponse(
              '<html><head><title>Post 501</title></head><body><article><h1>Post 501</h1><p>' +
                'This article was pulled and cached automatically in the background. '.repeat(10) +
                '</p></article></body></html>',
              url
            );
          }
          return jsonResponse({}, 404);
        })
      );

      ensureBackgroundTaskDefined();
      const result = await TaskManagerMock.__executeDefinedTask(CACHERNEWS_ROLLING_SYNC);
      expect(result).toBe(BackgroundTask.BackgroundTaskResult.Success);

      // Settings were hydrated from SQLite
      expect(useSettingsStore.getState().hydrated).toBe(true);
      expect(useSettingsStore.getState().settings.rollingDepth).toBe(50);

      // Story, comments, AND linked article were all cached
      const story = await storiesRepo.getStoryById(501, db);
      expect(story?.title).toBe('Headless Background Story');
      expect(story?.comments_cached).toBe(1);
      expect(story?.article_status).toBe('cached');

      const comments = await commentsRepo.getCommentsForStory(501, db);
      expect(comments).toHaveLength(1);
      expect(comments[0]?.plain_text).toBe('Cached headlessly in background');

      const lastSyncAt = await metaRepo.getNumber(LAST_ROLLING_SYNC_META_KEY, 0, db);
      expect(lastSyncAt).toBeGreaterThan(0);

      const logs = await syncJobsRepo.getRecentLogs(5, db);
      expect(logs.some((l) => l.message.includes('Background refresh:') && l.message.includes('1 article cached'))).toBe(true);
    });

    it('pulls only new/updated stories and caches newly appearing articles on subsequent hourly runs while pruning dropped stories', async () => {
      let feedIds = [101, 102];
      const articleFetchCounts = new Map<string, number>();

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith('/topstories.json')) return jsonResponse(feedIds);

          const fbMatch = url.match(/\/item\/(\d+)\.json$/);
          if (fbMatch) {
            const id = Number(fbMatch[1]);
            return jsonResponse({
              id,
              type: 'story',
              by: `author${id}`,
              title: `Story ${id}`,
              url: `https://news.example/${id}`,
              score: id,
              descendants: 1,
              time: 1_700_000_000 + id,
            });
          }

          const algoliaMatch = url.match(/\/items\/(\d+)$/);
          if (algoliaMatch) {
            const id = Number(algoliaMatch[1]);
            return jsonResponse({
              id,
              created_at_i: 1_700_000_000 + id,
              type: 'story',
              author: `author${id}`,
              title: `Story ${id}`,
              url: `https://news.example/${id}`,
              text: null,
              points: id,
              parent_id: null,
              story_id: id,
              children: [
                {
                  id: id * 10 + 1,
                  created_at_i: 1_700_000_010 + id,
                  type: 'comment',
                  author: 'commenter',
                  title: null,
                  url: null,
                  text: `<p>Comment for ${id}</p>`,
                  points: null,
                  parent_id: id,
                  story_id: id,
                  children: [],
                },
              ],
            });
          }

          if (url.startsWith('https://news.example/')) {
            articleFetchCounts.set(url, (articleFetchCounts.get(url) ?? 0) + 1);
            return htmlResponse(
              `<html><body><article><h1>${url}</h1><p>${'Fresh cached article body content. '.repeat(10)}</p></article></body></html>`,
              url
            );
          }

          return jsonResponse({}, 404);
        })
      );

      // Hour 1: stories 101 and 102 pulled and cached
      const run1 = await runBackgroundSyncCycle(makeDeps());
      expect(run1.rolling.skipped).toBe(false);
      expect(run1.rolling.storiesFetched).toBe(2);
      expect(run1.articles?.cached).toBe(2);
      expect(articleFetchCounts.get('https://news.example/101')).toBe(1);
      expect(articleFetchCounts.get('https://news.example/102')).toBe(1);

      // Hour 2: story 101 remains unchanged, story 102 drops off, story 103 is NEW
      feedIds = [103, 101];
      const run2 = await runBackgroundSyncCycle(makeDeps());
      expect(run2.rolling.skipped).toBe(false);
      expect(run2.rolling.storiesFetched).toBe(1);
      expect(run2.rolling.storiesSkippedDelta).toBe(1);
      expect(run2.rolling.prunedCount).toBe(1);
      expect(run2.articles?.attempted).toBe(1);
      expect(run2.articles?.cached).toBe(1);

      // Story 101 article was NOT re-downloaded; Story 103 article WAS downloaded; Story 102 was pruned
      expect(articleFetchCounts.get('https://news.example/101')).toBe(1);
      expect(articleFetchCounts.get('https://news.example/103')).toBe(1);
      expect(await storiesRepo.getStoryById(102, db)).toBeNull();
      expect((await articlesRepo.getArticleByStoryId(103, db))?.status).toBe('cached');
    });

    it('respects bgWifiOnly on cellular, skips when Flight Sync is running, and allows Unlimited storageCapMb (0)', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      // Cellular + bgWifiOnly = true -> skips cleanly without hitting network
      network = { isConnected: true, isInternetReachable: true, type: 'cellular' };
      settings.bgWifiOnly = true;
      const cellularRes = await runBackgroundSyncCycle(makeDeps());
      expect(cellularRes.rolling.skipped).toBe(true);
      expect(cellularRes.rolling.skipReason).toBe('wifi_required');
      expect(cellularRes.articles).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();

      // Active Flight Sync -> skips cleanly without interfering
      network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
      await syncJobsRepo.createJob(
        {
          id: 'flight_active_test',
          mode: 'flight',
          target_count: 100,
          feed_types_json: '["top"]',
          status: 'running',
          stage: 'websites',
        },
        db
      );
      const flightRes = await runBackgroundSyncCycle(makeDeps());
      expect(flightRes.rolling.skipped).toBe(true);
      expect(flightRes.rolling.skipReason).toBe('flight_active');
      expect(fetchSpy).not.toHaveBeenCalled();

      // Clear flight job & test storageCapMb === 0 (Unlimited) does NOT cap at 20 MB
      await syncJobsRepo.setJobStatus('flight_active_test', 'completed', Date.now(), db);
      await storiesRepo.upsertStories(
        [
          { id: 801, title: 'Big Existing', url: 'https://big.example/801', author: 'a', time: 100 },
          { id: 802, title: 'New Unlimited', url: 'https://big.example/802', author: 'b', time: 200 },
        ],
        db
      );
      await storiesRepo.replaceFeedItems('top', [801, 802], Date.now(), db);
      await articlesRepo.upsertArticle(
        {
          story_id: 801,
          url: 'https://big.example/801',
          status: 'cached',
          plain_text: 'huge',
          bytes_size: 40 * 1024 * 1024, // 40 MB (> old buggy 20 MB floor)
        },
        db
      );

      settings.storageCapMb = 0; // Unlimited
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url === 'https://big.example/802') {
            return htmlResponse(
              '<html><body><article><h1>802</h1><p>' +
                'Unlimited cache should allow caching beyond 20 MB. '.repeat(10) +
                '</p></article></body></html>',
              url
            );
          }
          return new Response('Not found', { status: 404 });
        })
      );

      const unlimitedRes = await runRollingArticleCache(makeDeps(), { feeds: ['top'], limit: 100 });
      expect(unlimitedRes.skipped).toBe(false);
      expect(unlimitedRes.cached).toBe(1);
    });

    it('caches articles across multiple autoIncludeFeeds and supports runIfRollingSyncDue catch-up', async () => {
      settings.autoIncludeFeeds = ['top', 'new'];
      settings.rollingDepth = 50;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith('/topstories.json')) return jsonResponse([301]);
          if (url.endsWith('/newstories.json')) return jsonResponse([302]);

          const fbMatch = url.match(/\/item\/(\d+)\.json$/);
          if (fbMatch) {
            const id = Number(fbMatch[1]);
            return jsonResponse({
              id,
              type: 'story',
              by: 'dev',
              title: `Multi-feed ${id}`,
              url: `https://multi.example/${id}`,
              score: 10,
              descendants: 0,
              time: 1_700_000_000 + id,
            });
          }

          const algoliaMatch = url.match(/\/items\/(\d+)$/);
          if (algoliaMatch) {
            const id = Number(algoliaMatch[1]);
            return jsonResponse({
              id,
              created_at_i: 1_700_000_000 + id,
              type: 'story',
              author: 'dev',
              title: `Multi-feed ${id}`,
              url: `https://multi.example/${id}`,
              text: null,
              points: 10,
              parent_id: null,
              story_id: id,
              children: [],
            });
          }

          if (url.startsWith('https://multi.example/')) {
            return htmlResponse(
              `<html><body><article><h1>${url}</h1><p>${'Multi-feed article body text. '.repeat(10)}</p></article></body></html>`,
              url
            );
          }

          return jsonResponse({}, 404);
        })
      );

      // Never synced yet -> runIfRollingSyncDue triggers sync for both feeds + caches both articles
      const t0 = 1_700_000_000_000;
      const firstDue = await runIfRollingSyncDue(makeDeps(), { now: t0 });
      expect(firstDue).not.toBeNull();
      expect(firstDue?.rolling.feedsSynced).toEqual(['top', 'new']);
      expect(firstDue?.articles?.cached).toBe(2);
      expect((await articlesRepo.getArticleByStoryId(301, db))?.status).toBe('cached');
      expect((await articlesRepo.getArticleByStoryId(302, db))?.status).toBe('cached');

      // 10 minutes after last_rolling_sync_at -> NOT due yet
      const actualLastSync = await metaRepo.getNumber(LAST_ROLLING_SYNC_META_KEY, 0, db);
      const notDueYet = await runIfRollingSyncDue(makeDeps(), {
        now: actualLastSync + 10 * 60 * 1000,
      });
      expect(notDueYet).toBeNull();

      // 60 minutes after last_rolling_sync_at -> DUE again
      const dueAgain = await runIfRollingSyncDue(makeDeps(), {
        now: actualLastSync + 60 * 60 * 1000,
      });
      expect(dueAgain).not.toBeNull();
      expect(dueAgain?.rolling.storiesSkippedDelta).toBe(2);
    });

    it('resumes unfinished article work while the thread refresh is still fresh', async () => {
      await metaRepo.set(LAST_ROLLING_SYNC_META_KEY, String(Date.now()), db);
      const ids = [11, 12, 13, 14, 15, 16];
      const url = (id: number) => `https://resume.example/${id}`;
      await storiesRepo.upsertStories(ids.map(id => ({
        id, title: 'Resume', url: url(id), author: 'a', time: 1,
      })), db);
      await storiesRepo.replaceFeedItems('top', ids, Date.now(), db);
      for (const id of ids) await storiesRepo.markCommentsSynced(id, 0, Date.now(), db);
      for (const id of [12, 13, 14, 15]) {
        await articlesRepo.upsertArticle({
          story_id: id, url: url(id), status: id === 15 ? 'cached' : 'failed',
          http_status: id === 14 ? 404 : 503,
          fetched_at: id === 13 ? Date.now() : Date.now() - 3600000,
        }, db);
      }
      await storiesRepo.setHidden(16, true, db);
      const fetch = vi.fn(async (input: string) =>
        htmlResponse('<article><p>' + 'Ready offline. '.repeat(40) + '</p></article>', input));
      vi.stubGlobal('fetch', fetch);
      await runIfRollingSyncDue(makeDeps());
      expect(fetch.mock.calls.map(([input]) => input).sort()).toEqual([url(11), url(12)]);
      expect((await articlesRepo.getStorageStats(db)).cachedArticleCount).toBe(3);
    });

    it('saves first-screen articles while comments are blocked and drains stories published later', async () => {
      const ids = Array.from({ length: 25 }, (_, i) => i + 1);
      let release!: () => void;
      const blocked = new Promise<void>(resolve => { release = resolve; });
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.endsWith('/topstories.json')) return jsonResponse(ids);
        const id = Number(url.match(/(\d+)(?:\.json)?$/)?.[1]);
        if (url.includes('/items/')) await blocked;
        if (url.startsWith('https://early.example/')) {
          return htmlResponse(`<article><p>${'Article body. '.repeat(30)}</p></article>`, url);
        }
        return jsonResponse({ id, title: 'A', descendants: 1, url: `https://early.example/${id}`,
          children: [{ id: id + 1000, text: 'Comment' }] });
      }));
      const cycle = runBackgroundSyncCycle(makeDeps());
      try {
        await vi.waitFor(async () => {
          const early = await storiesRepo.getStoryById(1, db);
          expect(early).toMatchObject({ article_status: 'cached', comments_cached: 0 });
        }, { timeout: 700 });
      } finally {
        release();
        await cycle;
      }
      expect((await cycle).articles?.cached).toBe(25);
      const rows = await storiesRepo.getFeedStories('top', {}, db);
      expect(rows.filter(row => row.article_status === 'cached' && row.comments_cached)).toHaveLength(25);
    });

    it('keeps both feeds when a tab opens during a different refresh', async () => {
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.endsWith('/topstories.json')) return jsonResponse([101]);
        if (url.endsWith('/newstories.json')) return jsonResponse([202]);
        const id = url.includes('101') ? 101 : 202;
        if (url.startsWith('https://race.example/')) {
          return htmlResponse(`<article><p>${'Article body. '.repeat(30)}</p></article>`, url);
        }
        return jsonResponse({ id, title: 'Race', descendants: 0, url: `https://race.example/${id}`, children: [] });
      }));
      await Promise.all([
        runBackgroundSyncCycle(makeDeps(), { isBackground: false }),
        runBackgroundSyncCycle(makeDeps(), { isBackground: false, feeds: ['new'] }),
      ]);
      for (const feed of ['top', 'new'] as const) {
        const rows = await storiesRepo.getFeedStories(feed, {}, db);
        expect(rows[0]).toMatchObject({ article_status: 'cached', comments_cached: 1 });
      }
    });

    it('leaves failed thread refreshes due and retries failed articles once on explicit refresh', async () => {
      const url = 'https://blocked.example/article';
      let articleCalls = 0;
      let failFeed = true;
      vi.stubGlobal('fetch', vi.fn(async (input: string) => {
        if (input.endsWith('/topstories.json')) return jsonResponse([100], failFeed ? 503 : 200);
        if (input === url) {
          articleCalls++;
          return jsonResponse({}, 403);
        }
        return jsonResponse({ id: 100, url, title: 'Blocked', descendants: 0, children: [] });
      }));
      await runBackgroundSyncCycle(makeDeps());
      expect(await metaRepo.get(LAST_ROLLING_SYNC_META_KEY, db)).toBeNull();
      failFeed = false;
      await runIfRollingSyncDue(makeDeps());
      expect(articleCalls).toBe(1);
      await runIfRollingSyncDue(makeDeps());
      expect(articleCalls).toBe(1);
      await runBackgroundSyncCycle(makeDeps(), { force: true, isBackground: false });
      expect(articleCalls).toBe(2);
    });

    it('repairs a header-only feed on resume without downloading an already cached article again', async () => {
      const url = 'https://ready.example/120';
      await storiesRepo.upsertStories([{ id: 120, title: 'Ready', time: 1, author: 'a', url }], db);
      await storiesRepo.replaceFeedItems('top', [120], Date.now(), db);
      await articlesRepo.upsertArticle({ story_id: 120, status: 'cached', url }, db);
      await metaRepo.set(LAST_ROLLING_SYNC_META_KEY, String(Date.now()), db);
      const fetch = vi.fn(async (input: string) => {
        if (input.endsWith('/topstories.json')) return jsonResponse([120]);
        return jsonResponse({ id: 120, url, title: 'Ready', descendants: 1,
          children: [{ id: 121, text: 'Restored' }] });
      });
      vi.stubGlobal('fetch', fetch);
      await runIfRollingSyncDue(makeDeps());
      expect((await storiesRepo.getStoryById(120, db))?.comments_cached).toBe(1);
      expect(fetch.mock.calls.map(([input]) => input)).not.toContain(url);
    });

    it('aborts cleanly on mid-run Wi-Fi drop (when bgWifiOnly is on) and on OS expiration signal', async () => {
      // Seed 3 uncached stories
      await storiesRepo.upsertStories(
        [
          { id: 901, title: 'S1', url: 'https://drop.example/1', author: 'a', time: 100 },
          { id: 902, title: 'S2', url: 'https://drop.example/2', author: 'a', time: 101 },
          { id: 903, title: 'S3', url: 'https://drop.example/3', author: 'a', time: 102 },
        ],
        db
      );
      await storiesRepo.replaceFeedItems('top', [901, 902, 903], Date.now(), db);

      let articleCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          articleCalls++;
          // Switch to cellular after first article starts
          network = { isConnected: true, isInternetReachable: true, type: 'cellular' };
          return htmlResponse(
            `<html><body><article><h1>${url}</h1><p>${'Body text for wifi drop test. '.repeat(10)}</p></article></body></html>`,
            url
          );
        })
      );

      settings.bgWifiOnly = true;
      network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
      const res = await runRollingArticleCache(makeDeps(), { isBackground: true, feeds: ['top'] });
      expect(res.skipped).toBe(false);
      // With concurrency 2, at most 2 articles can start before cellular abort prevents the 3rd
      expect(articleCalls).toBeLessThan(3);

      // Test OS expiration listener aborts gracefully and returns BackgroundTaskResult.Success
      network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
      setBackgroundSyncDepsProvider(() => makeDeps());
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith('/topstories.json')) {
            BackgroundTaskMock.__triggerMockExpiration();
            return jsonResponse([950]);
          }
          return jsonResponse({}, 404);
        })
      );

      ensureBackgroundTaskDefined();
      const taskResult = await TaskManagerMock.__executeDefinedTask(CACHERNEWS_ROLLING_SYNC);
      expect(taskResult).toBe(BackgroundTask.BackgroundTaskResult.Success);
    });
  });
});
