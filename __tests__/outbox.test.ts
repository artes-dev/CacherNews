import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeDb,
  commentsRepo,
  initDbWithExecutor,
  outboxRepo,
  setDbExecutor,
  storiesRepo,
} from '@/db';
import {
  computeOutboxBackoffMs,
  DEFAULT_SYNC_SETTINGS,
  flushOutbox,
  queueComment,
  queueVote,
  type NetworkSnapshot,
  type SyncRuntimeDeps,
  type SyncRuntimeSettings,
} from '@/sync';
import { NodeSqliteAdapter } from '@/db/nodeSqliteAdapter';
import { NodeFsStorageAdapter } from '@/utils/nodeFileStorage';

function makeResponse(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  const status = init.status ?? 200;
  const headers = new Headers(init.headers ?? { 'content-type': 'text/html' });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    text: async () => body,
  } as unknown as Response;
}

describe('Offline Outbox Queue & Flusher (outboxFlusher.ts)', () => {
  let db: NodeSqliteAdapter;
  let tempDir: string;
  let fileStorage: NodeFsStorageAdapter;
  let settings: SyncRuntimeSettings;
  let network: NetworkSnapshot;
  let authCookie: string | null;

  const makeDeps = (overrides: Partial<SyncRuntimeDeps> = {}): SyncRuntimeDeps => ({
    db,
    fileStorage,
    getSettings: () => settings,
    getNetworkState: () => network,
    getAuthCookie: async () => authCookie,
    getUsername: () => 'alice',
    ...overrides,
  });

  beforeEach(async () => {
    db = new NodeSqliteAdapter(':memory:');
    await initDbWithExecutor(db);
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cachernews-outbox-test-'));
    fileStorage = new NodeFsStorageAdapter(tempDir);
    settings = { ...DEFAULT_SYNC_SETTINGS };
    network = { isConnected: false, isInternetReachable: false, type: 'none' };
    authCookie = 'user=alice&xyz';

    await storiesRepo.upsertStories(
      [{ id: 1000, title: 'Outbox Target Story', author: 'op', score: 10, time: 1_700_000_000 }],
      db
    );
    await commentsRepo.replaceStoryComments(
      1000,
      [
        {
          id: 1001,
          story_id: 1000,
          parent_id: 1000,
          author: 'bob',
          text: '<p>Parent comment</p>',
          time: 1_700_000_010,
          depth: 0,
          position: 0,
        },
      ],
      db
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await closeDb();
    setDbExecutor(null);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('queues optimistic votes (with deduplication) and comments offline, supporting edit & delete before flush', async () => {
    const deps = makeDeps();

    // Story vote queued & deduplicated
    const v1 = await queueVote(1000, 1000, deps, db);
    const v2 = await queueVote(1000, 1000, deps, db);
    expect(v1.duplicate).toBe(false);
    expect(v2.duplicate).toBe(true);

    const story = await storiesRepo.getStoryById(1000, db);
    expect(story?.is_upvoted).toBe(1);
    expect(story?.score).toBe(11);

    // Comment reply under 1001 gets depth = 1 and is_pending = 1
    const tempId = await queueComment(1000, 1001, 'My offline reply', deps);
    expect(tempId).toBeLessThan(0);

    const comments = await commentsRepo.getCommentsForStory(1000, db);
    const optimistic = comments.find((c) => c.id === tempId);
    expect(optimistic?.is_pending).toBe(1);
    expect(optimistic?.depth).toBe(1);
    expect(optimistic?.text).toBe('My offline reply');

    // Edit queued comment before flush
    const queuedItems = await outboxRepo.listAll(db);
    const commentOutbox = queuedItems.find((i) => i.temp_comment_id === tempId)!;
    await outboxRepo.updateCommentText(commentOutbox.id, 'Edited offline reply', db);
    const afterEdit = await commentsRepo.getCommentsForStory(1000, db);
    expect(afterEdit.find((c) => c.id === tempId)?.text).toBe('Edited offline reply');

    // Delete queued comment removes both outbox item and temp comment
    await outboxRepo.deleteItem(commentOutbox.id, db);
    const afterDelete = await commentsRepo.getCommentsForStory(1000, db);
    expect(afterDelete.find((c) => c.id === tempId)).toBeUndefined();
    expect(await outboxRepo.getById(commentOutbox.id, db)).toBeNull();
  });

  it('respects offline, manualOfflineMode, and outboxWifiOnly gating before flushing', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    await queueVote(1000, 1000, makeDeps(), db);

    // Offline
    const rOffline = await flushOutbox(makeDeps());
    expect(rOffline.skipped).toBe(true);
    expect(rOffline.skipReason).toBe('offline');

    // Manual offline mode
    network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
    settings.manualOfflineMode = true;
    const rManual = await flushOutbox(makeDeps());
    expect(rManual.skipped).toBe(true);
    expect(rManual.skipReason).toBe('manual_offline');

    // Cellular with outboxWifiOnly = true
    settings.manualOfflineMode = false;
    settings.outboxWifiOnly = true;
    network = { isConnected: true, isInternetReachable: true, type: 'cellular' };
    const rWifi = await flushOutbox(makeDeps());
    expect(rWifi.skipped).toBe(true);
    expect(rWifi.skipReason).toBe('wifi_required');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('flushes FIFO on reconnect, scrapes fresh auth/hmac tokens, reconciles IDs, and prevents concurrent double-post', async () => {
    const deps = makeDeps();
    await queueVote(1000, 1000, deps, db);
    const tempId = await queueComment(1000, 1000, 'Reconnected reply', deps);

    const callOrder: string[] = [];
    const cookiesSeen: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = init?.headers as Record<string, string> | undefined;
        if (headers?.Cookie) cookiesSeen.push(headers.Cookie);
        expect(init?.credentials).toBe('omit');

        if (url === 'https://news.ycombinator.com/item?id=1000') {
          callOrder.push('scrape');
          return makeResponse(`
            <html><body>
              <a id="logout" href="logout?auth=xyz">logout</a>
              <a href="vote?id=1000&amp;how=up&amp;auth=freshVoteToken123&amp;goto=item%3Fid%3D1000">up</a>
              <form action="comment" method="post">
                <input type="hidden" name="parent" value="1000">
                <input type="hidden" name="goto" value="item?id=1000">
                <input type="hidden" name="hmac" value="freshHmac456">
              </form>
            </body></html>
          `);
        }
        if (url.startsWith('https://news.ycombinator.com/vote?')) {
          callOrder.push('vote');
          expect(url).toContain('auth=freshVoteToken123');
          return makeResponse('', { status: 302, headers: { location: 'item?id=1000' } });
        }
        if (url === 'https://news.ycombinator.com/comment') {
          callOrder.push('comment');
          expect(String(init?.body)).toContain('hmac=freshHmac456');
          expect(String(init?.body)).toContain('text=Reconnected+reply');
          return makeResponse('', { status: 302, headers: { location: 'item?id=1000#2055' } });
        }
        return makeResponse('Not found', { status: 404 });
      })
    );

    network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
    const toasts: string[] = [];

    // Concurrent flushOutbox calls must coalesce onto a single flush without double-posting
    const [res1, res2] = await Promise.all([
      flushOutbox(makeDeps({ onToast: (m) => toasts.push(m) })),
      flushOutbox(makeDeps({ onToast: (m) => toasts.push(m) })),
    ]);

    expect(res1).toEqual(res2);
    expect(res1.syncedVotes).toBe(1);
    expect(res1.syncedComments).toBe(1);
    expect(res1.reconciled).toEqual([{ tempId, serverId: 2055, storyId: 1000 }]);
    expect(callOrder).toEqual(['scrape', 'vote', 'scrape', 'comment']);
    expect(cookiesSeen.every((c) => c === 'user=alice&xyz')).toBe(true);
    expect(toasts).toEqual(['Synced 1 vote and 1 comment']);

    const comments = await commentsRepo.getCommentsForStory(1000, db);
    const reconciled = comments.find((c) => c.id === 2055);
    expect(reconciled).toBeDefined();
    expect(reconciled?.is_pending).toBe(0);
    expect(comments.find((c) => c.id === tempId)).toBeUndefined();
  });

  it('reconciles cleanly even when rollingSync already synced serverCommentId before flush completes', async () => {
    const tempId = await queueComment(1000, 1000, 'Already synced by rolling', makeDeps());

    // Simulate rollingSync inserting server ID 3099 while outbox flush is about to reconcile
    await commentsRepo.replaceStoryComments(
      1000,
      [
        {
          id: 3099,
          story_id: 1000,
          parent_id: 1000,
          author: 'alice',
          text: 'Already synced by rolling',
          time: 1_700_000_100,
          depth: 0,
          position: 0,
        },
      ],
      db
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === 'https://news.ycombinator.com/item?id=1000') {
          return makeResponse('<a href="logout?auth=1">logout</a><input type="hidden" name="hmac" value="h1">');
        }
        if (url === 'https://news.ycombinator.com/comment') {
          return makeResponse('', { status: 302, headers: { location: 'item?id=1000#3099' } });
        }
        return makeResponse('', { status: 404 });
      })
    );

    network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
    const res = await flushOutbox(makeDeps());
    expect(res.syncedComments).toBe(1);

    const comments = await commentsRepo.getCommentsForStory(1000, db);
    expect(comments.map((c) => c.id)).toEqual([3099]);
    expect(comments.find((c) => c.id === tempId)).toBeUndefined();
  });

  it('applies exponential backoff on 5xx errors and preserves comment text on HnAuthError / HnPermanentError / missing cookie', async () => {
    expect(computeOutboxBackoffMs(1)).toBe(10_000);
    expect(computeOutboxBackoffMs(2)).toBe(20_000);
    expect(computeOutboxBackoffMs(10)).toBe(300_000);

    // 1. Transient 503 -> retryable failed with future next_retry_at
    const tempRetryId = await queueComment(1000, 1000, 'Retryable comment text', makeDeps());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeResponse('Service Unavailable', { status: 503 }))
    );

    network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
    const transientRes = await flushOutbox(makeDeps());
    expect(transientRes.failed).toBe(1);
    expect(transientRes.authFailed).toBe(0);

    const all1 = await outboxRepo.listAll(db);
    const retryRow = all1.find((i) => i.temp_comment_id === tempRetryId)!;
    expect(retryRow.status).toBe('failed');
    expect(retryRow.attempts).toBe(1);
    expect(retryRow.next_retry_at).toBeGreaterThan(Date.now());
    expect(JSON.parse(retryRow.payload_json)).toEqual({ text: 'Retryable comment text' });

    // Clean up retry row before testing permanent/auth failure
    await outboxRepo.deleteItem(retryRow.id, db);

    // 2. Permanent thread closed error -> permanent failed, comment text preserved
    network = { isConnected: false, isInternetReachable: false, type: 'none' };
    const tempPermId = await queueComment(1000, 1000, 'Important long draft', makeDeps());
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('item?id=1000') || url.includes('reply?id=1000')) {
          return makeResponse('<a href="logout?auth=1">logout</a><div>Thread closed</div>');
        }
        return makeResponse('', { status: 404 });
      })
    );

    network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
    const permRes = await flushOutbox(makeDeps());
    expect(permRes.failed).toBe(1);
    expect(permRes.authFailed).toBe(0);
    const permRow = (await outboxRepo.listAll(db)).find((i) => i.temp_comment_id === tempPermId)!;
    expect(permRow.status).toBe('failed');
    expect(permRow.last_error).toMatch(/closed/i);
    expect(JSON.parse(permRow.payload_json)).toEqual({ text: 'Important long draft' });
    expect((await commentsRepo.getCommentsForStory(1000, db)).find((c) => c.id === tempPermId)?.text).toBe(
      'Important long draft'
    );
    await outboxRepo.deleteItem(permRow.id, db);

    // 3. Expired session cookie (HnAuthError) -> triggers onAuthExpired and preserves comment
    network = { isConnected: false, isInternetReachable: false, type: 'none' };
    const tempAuthId = await queueComment(1000, 1000, 'Auth expired draft', makeDeps());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeResponse('You have to be logged in to comment. <input name="acct">', { status: 200 }))
    );

    network = { isConnected: true, isInternetReachable: true, type: 'wifi' };

    let authExpiredCalled = 0;
    const authRes = await flushOutbox(
      makeDeps({
        onAuthExpired: () => {
          authExpiredCalled++;
        },
      })
    );
    expect(authRes.authFailed).toBe(1);
    expect(authExpiredCalled).toBe(1);
    const authRow = (await outboxRepo.listAll(db)).find((i) => i.temp_comment_id === tempAuthId)!;
    expect(authRow.status).toBe('failed');
    expect(authRow.last_error).toMatch(/Session expired/i);
    expect(JSON.parse(authRow.payload_json)).toEqual({ text: 'Auth expired draft' });

    // 4. Missing cookie -> marks ready items failed with 'Sign in required' & triggers onAuthExpired
    await outboxRepo.resetForRetry(authRow.id, db);
    authCookie = null;
    let missingCookieTriggered = 0;
    const noCookieRes = await flushOutbox(
      makeDeps({
        onAuthExpired: () => {
          missingCookieTriggered++;
        },
      })
    );
    expect(noCookieRes.authFailed).toBe(1);
    expect(missingCookieTriggered).toBe(1);
    expect((await outboxRepo.getById(authRow.id, db))?.last_error).toBe('Sign in required');
  });
});
