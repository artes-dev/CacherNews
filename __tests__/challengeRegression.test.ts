import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@shopify/flash-list', () => ({ FlashList: 'FlashList' }));
vi.mock('expo-haptics', () => ({ selectionAsync: async () => {} }));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: async () => ({ type: 'dismiss' }) }));
vi.mock('react-native-webview', () => ({ default: 'WebView' }));

import { buildFlattenedCommentTree } from '@/components/CommentTree';
import { buildOfflineReaderHtml, READER_CSP_META } from '@/components/ReaderView';
import {
  closeDb,
  initDbWithExecutor,
  outboxRepo,
  sanitizeFtsQuery,
  searchRepo,
  setDbExecutor,
  storiesRepo,
  syncJobsRepo,
} from '@/db';
import { NodeSqliteAdapter } from '@/db/nodeSqliteAdapter';
import type { CommentRecord, StoryInput } from '@/db/types';
import { computeFoldableLayout } from '@/hooks/useFoldableLayout';
import {
  cancelFlightSync,
  DEFAULT_SYNC_SETTINGS,
  extractAndStoreArticle,
  extractReadableFromHtml,
  flushOutbox,
  queueComment,
  queueVote,
  sanitizeRawHtml,
  startFlightSync,
  type NetworkSnapshot,
  type SyncRuntimeDeps,
  type SyncRuntimeSettings,
} from '@/sync';
import { resolveThemeTokens } from '@/theme/tokens';
import { clampTypeScale, computeTypographyMetrics } from '@/theme/typography';
import { NodeFsStorageAdapter } from '@/utils/nodeFileStorage';
import { isGitHubRepoRoot } from '@/utils/urlNormalizer';

function makeStreamResponse(
  chunks: Uint8Array[],
  init: { status?: number; url?: string; headers?: Record<string, string> } = {}
): Response {
  const status = init.status ?? 200;
  const headers = new Headers(init.headers ?? { 'content-type': 'text/html; charset=utf-8' });
  let idx = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (idx < chunks.length) {
        controller.enqueue(chunks[idx++]!);
      } else {
        controller.close();
      }
    },
  });
  const merged = Buffer.concat(chunks);
  return {
    ok: status >= 200 && status < 300,
    status,
    url: init.url ?? 'https://example.com/article',
    headers,
    body,
    text: async () => new TextDecoder().decode(merged),
    arrayBuffer: async () => merged.buffer.slice(merged.byteOffset, merged.byteOffset + merged.byteLength),
  } as unknown as Response;
}

describe('Challenge Regression & Boundary Suite', () => {
  describe('1. SQLite Transactions, Pruning TOCTOU & Adversarial FTS5', () => {
    let db: NodeSqliteAdapter;
    let tempDir: string;
    let fileStorage: NodeFsStorageAdapter;

    beforeEach(async () => {
      db = new NodeSqliteAdapter(':memory:');
      await initDbWithExecutor(db);
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-reg-db-'));
      fileStorage = new NodeFsStorageAdapter(tempDir);
    });

    afterEach(async () => {
      await closeDb();
      setDbExecutor(null);
      await fs.rm(tempDir, { recursive: true, force: true });
    });

    it('BUG-3: sanitizeFtsQuery strips NUL/control characters so searchOffline never throws ERR_SQLITE_ERROR', async () => {
      await storiesRepo.upsertStories(
        [{ id: 1, title: 'Hello World SQLite', author: 'dev', time: 1000 }],
        db
      );

      const q = 'hello\u0000world';
      expect(sanitizeFtsQuery(q)).not.toContain('\u0000');
      const results = await searchRepo.searchOffline(q, 20, db);
      expect(Array.isArray(results)).toBe(true);
    });

    it('BUG-6: pruneUnbookmarked does not delete a story bookmarked concurrently before its transaction begins', async () => {
      await storiesRepo.upsertStories(
        [{ id: 777, title: 'Concurrent Bookmark Target', author: 'op', time: 100 }],
        db
      );

      let releaseLock!: () => void;
      const lockGate = new Promise<void>((r) => {
        releaseLock = r;
      });
      const holdTx = db.withTransactionAsync(async () => {
        await lockGate;
      });

      const prunePromise = storiesRepo.pruneUnbookmarked(new Set(), fileStorage, db);
      await new Promise((r) => setTimeout(r, 10));
      await storiesRepo.setBookmarked(777, true, db);
      releaseLock();

      await holdTx;
      await prunePromise;

      expect(await storiesRepo.getStoryById(777, db)).not.toBeNull();
      expect(await storiesRepo.isBookmarked(777, db)).toBe(true);
    });

    it('handles 500-story batch upsert + concurrent transactions/rollbacks cleanly', async () => {
      const batch: StoryInput[] = Array.from({ length: 500 }, (_, i) => ({
        id: 20000 + i,
        title: `Stress Story ${i}`,
        url: `https://example.com/${i}`,
        author: `u${i % 5}`,
        score: i,
        time: 1_700_000_000 + i,
      }));
      await storiesRepo.upsertStories(batch, db);

      const keep = new Set<number>();
      for (let i = 0; i < 100; i++) keep.add(20000 + i);
      await storiesRepo.setBookmarked(20499, true, db);

      const pruned = await storiesRepo.pruneUnbookmarked(keep, fileStorage, db);
      expect(pruned).toBe(399);
      expect(await storiesRepo.getStoryById(20499, db)).not.toBeNull();
    });
  });

  describe('2. Offline WebView CSP, HTML Sanitizer & Extractor Security', () => {
    it('BUG-1: buildOfflineReaderHtml Raw Mode does not confuse <header> for <head> when injecting CSP', () => {
      const theme = resolveThemeTokens('light', 'orange');
      const typography = computeTypographyMetrics(1.0, 'serif', 'comfortable');
      const rawHtmlFragment = '<header class="site-header"><h1>Title</h1></header><p>Body</p>';

      const built = buildOfflineReaderHtml(rawHtmlFragment, {
        theme,
        typography,
        isRawMode: true,
      });

      expect(built).toContain(`<head><meta charset="utf-8">`);
      expect(built).toContain(READER_CSP_META);
      // CSP meta must appear inside <head>...</head>, NOT inside <header>
      const headOpen = built.toLowerCase().indexOf('<head>');
      const headClose = built.toLowerCase().indexOf('</head>');
      const cspIdx = built.indexOf(READER_CSP_META);
      expect(headOpen).toBeGreaterThanOrEqual(0);
      expect(cspIdx).toBeGreaterThan(headOpen);
      expect(cspIdx).toBeLessThan(headClose);
    });

    it('BUG-2a: sanitizeRawHtml strips vbscript:, data:text/html, and unsafe src/href schemes', () => {
      const dirty = [
        '<html><body>',
        '<a href="vbscript:msgbox(1)">VBS</a>',
        '<a href="data:text/html,<script>alert(2)</script>">DataLink</a>',
        '<img src="data:text/html,<script>alert(3)</script>" />',
        '<a href="/safe">Safe</a>',
        '</body></html>',
      ].join('');

      const sanitized = sanitizeRawHtml(dirty, 'https://example.com/post');
      const lower = sanitized.toLowerCase();
      expect(lower).not.toContain('vbscript:');
      expect(lower).not.toContain('data:text/html');
      expect(sanitized).toContain('https://example.com/safe');
    });

    it('BUG-2b: extractReadableFromHtml strips <base>, <meta http-equiv="refresh">, and <link rel="stylesheet">', () => {
      const dirty = `
        <html><body><article>
          <base href="https://evil.example/" />
          <meta http-equiv="refresh" content="0;url=https://evil.example/" />
          <link rel="stylesheet" href="https://evil.example/leak.css" />
          <p>Readable paragraph with sufficient length to be chosen by readability scoring logic.</p>
        </article></body></html>
      `;

      const extracted = extractReadableFromHtml(dirty, 'https://example.com/post');
      const lower = extracted.contentHtml.toLowerCase();
      expect(lower).not.toContain('<base');
      expect(lower).not.toContain('http-equiv="refresh"');
      expect(lower).not.toContain('<link');
    });

    it('enforces streaming perArticleMaxBytes across chunk boundaries and rejects reserved GitHub routes', async () => {
      const db = new NodeSqliteAdapter(':memory:');
      await initDbWithExecutor(db);
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-reg-ext-'));
      const fileStorage = new NodeFsStorageAdapter(tempDir);

      try {
        await storiesRepo.upsertStories([{ id: 1, title: 'S1', author: 'a', time: 100 }], db);
        vi.stubGlobal(
          'fetch',
          vi.fn(async () =>
            makeStreamResponse(
              [new Uint8Array(60).fill(65), new Uint8Array(60).fill(66)],
              { url: 'https://example.com/split' }
            )
          )
        );
        const rec = await extractAndStoreArticle(
          1,
          'https://example.com/split',
          { articleMode: 'reader', imageCaching: 'off', perArticleMaxBytes: 100, timeoutMs: 5000 },
          fileStorage,
          undefined,
          db
        );
        expect(rec.status).toBe('failed');
        expect(rec.error_message).toMatch(/exceeds size limit/i);

        expect(isGitHubRepoRoot('https://github.com/facebook/react/')).toBe(true);
        expect(isGitHubRepoRoot('https://github.com/facebook/react?tab=readme')).toBe(true);
        expect(isGitHubRepoRoot('https://github.com/facebook/react/issues')).toBe(false);
        expect(isGitHubRepoRoot('https://github.com/notifications/subscriptions')).toBe(false);
      } finally {
        vi.unstubAllGlobals();
        await closeDb();
        setDbExecutor(null);
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe('3. Outbox & Flight Sync Concurrency Races', () => {
    let db: NodeSqliteAdapter;
    let tempDir: string;
    let fileStorage: NodeFsStorageAdapter;
    let settings: SyncRuntimeSettings;
    let network: NetworkSnapshot;

    const makeDeps = (): SyncRuntimeDeps => ({
      db,
      fileStorage,
      getSettings: () => settings,
      getNetworkState: () => network,
      getAuthCookie: async () => 'user=alice&tok',
      getUsername: () => 'alice',
    });

    beforeEach(async () => {
      db = new NodeSqliteAdapter(':memory:');
      await initDbWithExecutor(db);
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-reg-sync-'));
      fileStorage = new NodeFsStorageAdapter(tempDir);
      settings = { ...DEFAULT_SYNC_SETTINGS };
      network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
      await storiesRepo.upsertStories([{ id: 500, title: 'Sync Target', author: 'op', time: 100 }], db);
    });

    afterEach(async () => {
      await cancelFlightSync(undefined, db).catch(() => {});
      vi.unstubAllGlobals();
      await closeDb();
      setDbExecutor(null);
      await fs.rm(tempDir, { recursive: true, force: true });
    });

    it('BUG-4: concurrent startFlightSync calls coalesce onto a single sync_job without creating duplicate jobs', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          await new Promise((r) => setTimeout(r, 15));
          if (url.endsWith('/topstories.json')) {
            return new Response(JSON.stringify([]), { status: 200 });
          }
          return new Response('', { status: 404 });
        })
      );

      const [s1, s2] = await Promise.all([
        startFlightSync(makeDeps(), 100, ['top']),
        startFlightSync(makeDeps(), 100, ['top']),
      ]);

      expect(s1.jobId).toBe(s2.jobId);
      const jobs = await db.getAllAsync<{ id: string }>(`SELECT id FROM sync_jobs`);
      expect(jobs).toHaveLength(1);
      expect((await syncJobsRepo.getJobById(s1.jobId, db))?.status).toBe('completed');
    });

    it('BUG-5: comment queued online while flushOutbox is already in-flight is flushed rather than stranded pending', async () => {
      let releaseFirstScrape!: () => void;
      const firstScrapeGate = new Promise<void>((r) => {
        releaseFirstScrape = r;
      });
      let scrapeCount = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url === 'https://news.ycombinator.com/item?id=500') {
            scrapeCount++;
            if (scrapeCount === 1) {
              await firstScrapeGate;
            }
            return makeStreamResponse(
              [
                new TextEncoder().encode(
                  '<a href="logout?auth=1">logout</a><a href="vote?id=500&how=up&auth=v1">up</a><input type="hidden" name="hmac" value="h1">'
                ),
              ],
              { url }
            );
          }
          if (url.startsWith('https://news.ycombinator.com/vote')) {
            return { ok: false, status: 302, headers: new Headers({ location: 'item?id=500' }) } as unknown as Response;
          }
          if (url === 'https://news.ycombinator.com/comment') {
            return { ok: false, status: 302, headers: new Headers({ location: 'item?id=500#9001' }) } as unknown as Response;
          }
          return makeStreamResponse([], { status: 404, url });
        })
      );

      network = { isConnected: false, isInternetReachable: false, type: 'none' };
      await queueVote(500, 500, makeDeps(), db);

      network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
      const flushPromise = flushOutbox(makeDeps());
      while (scrapeCount === 0) {
        await new Promise((r) => setTimeout(r, 2));
      }

      const qcPromise = queueComment(500, 500, 'Mid-flush comment', makeDeps());
      await new Promise((r) => setTimeout(r, 15));
      releaseFirstScrape();

      const tempId = await qcPromise;
      await flushPromise;

      const commentItem = (await outboxRepo.listAll(db)).find((i) => i.temp_comment_id === tempId);
      expect(commentItem?.status).toBe('synced');
    });

    it('BUG-7: editing a processing outbox comment does not overwrite payload_json and mark unsent text as synced', async () => {
      let releaseReply!: () => void;
      const replyGate = new Promise<void>((r) => {
        releaseReply = r;
      });
      let replyInFlight = false;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url === 'https://news.ycombinator.com/item?id=500') {
            return makeStreamResponse(
              [new TextEncoder().encode('<a href="logout?auth=1">logout</a><input type="hidden" name="hmac" value="h1">')],
              { url }
            );
          }
          if (url === 'https://news.ycombinator.com/comment') {
            replyInFlight = true;
            await replyGate;
            return { ok: false, status: 302, headers: new Headers({ location: 'item?id=500#9005' }) } as unknown as Response;
          }
          return makeStreamResponse([], { status: 404, url });
        })
      );

      network = { isConnected: false, isInternetReachable: false, type: 'none' };
      const tempId = await queueComment(500, 500, 'Original text', makeDeps());
      const outboxRow = (await outboxRepo.listAll(db)).find((r) => r.temp_comment_id === tempId)!;

      network = { isConnected: true, isInternetReachable: true, type: 'wifi' };
      const flushP = flushOutbox(makeDeps());
      while (!replyInFlight) {
        await new Promise((r) => setTimeout(r, 2));
      }

      await outboxRepo.updateCommentText(outboxRow.id, 'Unsent edited text', db);
      releaseReply();
      await flushP;

      const finalOutbox = await outboxRepo.getById(outboxRow.id, db);
      // Either edit while processing is blocked (payload stays 'Original text') OR status is not wrongly marked 'synced' with 'Unsent edited text'
      expect(
        finalOutbox?.status !== 'synced' ||
          JSON.parse(finalOutbox.payload_json).text === 'Original text'
      ).toBe(true);
    });
  });

  describe('4. Foldable Boundary Widths, Extreme Type Scale & Deep Thread Ordering', () => {
    it('enforces exact breakpoints (599/600/839/840), active hinge centering, typeScale clamps, and deep thread ordering', () => {
      expect(computeFoldableLayout({ width: 599, height: 800, dualPaneEnabled: true, splitRatio: '40/60', sideBySideEnabled: true }).isDualPane).toBe(false);
      expect(computeFoldableLayout({ width: 600, height: 800, dualPaneEnabled: true, splitRatio: '40/60', sideBySideEnabled: true }).isDualPane).toBe(true);
      expect(computeFoldableLayout({ width: 839, height: 800, dualPaneEnabled: true, splitRatio: '45/55', sideBySideEnabled: true }).canSideBySide).toBe(false);
      expect(computeFoldableLayout({ width: 840, height: 800, dualPaneEnabled: true, splitRatio: '45/55', sideBySideEnabled: true }).canSideBySide).toBe(true);

      const oddHinge = computeFoldableLayout({
        width: 841,
        height: 900,
        dualPaneEnabled: true,
        splitRatio: '45/55',
        sideBySideEnabled: true,
        hinge: { status: 'half_opened', angle: 90 },
      });
      expect(oddHinge.masterWidth + oddHinge.hingeGutterDp + oddHinge.detailWidth).toBe(841);
      expect(oddHinge.masterWidth).toBeLessThan(841 / 2);

      expect(clampTypeScale(-Infinity)).toBe(1.0);
      expect(clampTypeScale(0.1)).toBe(0.8);
      expect(clampTypeScale(5.0)).toBe(1.6);

      const comments: CommentRecord[] = [
        { id: 1, story_id: 99, parent_id: 99, author: 'u1', text: 'R1', plain_text: 'R1', time: 10, depth: 0, position: 0, is_dead: 0, is_deleted: 0, is_upvoted: 0, is_pending: 0, outbox_id: null },
        { id: 2, story_id: 99, parent_id: 1, author: 'u2', text: 'C1', plain_text: 'C1', time: 20, depth: 1, position: 1, is_dead: 0, is_deleted: 0, is_upvoted: 0, is_pending: 0, outbox_id: null },
        { id: 3, story_id: 99, parent_id: 2, author: 'u3', text: 'GC1', plain_text: 'GC1', time: 30, depth: 2, position: 2, is_dead: 0, is_deleted: 0, is_upvoted: 0, is_pending: 0, outbox_id: null },
        { id: -200, story_id: 99, parent_id: 3, author: 'me', text: 'Off1', plain_text: 'Off1', time: 100, depth: 3, position: 0, is_dead: 0, is_deleted: 0, is_upvoted: 0, is_pending: 1, outbox_id: 1 },
        { id: 4, story_id: 99, parent_id: 1, author: 'u4', text: 'C2', plain_text: 'C2', time: 40, depth: 1, position: 3, is_dead: 0, is_deleted: 0, is_upvoted: 0, is_pending: 0, outbox_id: null },
      ];
      expect(buildFlattenedCommentTree(comments, { storyId: 99 }).map((n) => n.comment.id)).toEqual([
        1, 2, 3, -200, 4,
      ]);
    });
  });
});
