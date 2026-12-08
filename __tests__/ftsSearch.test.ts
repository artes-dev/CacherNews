import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  articlesRepo,
  closeDb,
  commentsRepo,
  initDbWithExecutor,
  sanitizeFtsQuery,
  searchRepo,
  setDbExecutor,
  storiesRepo,
} from '@/db';
import { NodeSqliteAdapter } from '@/db/nodeSqliteAdapter';

describe('FTS5 Offline Search & Query Sanitization', () => {
  let db: NodeSqliteAdapter;

  beforeEach(async () => {
    db = new NodeSqliteAdapter(':memory:');
    await initDbWithExecutor(db);
  });

  afterEach(async () => {
    await closeDb();
    setDbExecutor(null);
  });

  describe('sanitizeFtsQuery edge cases', () => {
    it('never throws fts5 syntax errors on special characters, boolean operators, or empty input', async () => {
      const trickyQueries = [
        '',
        '   ',
        '...',
        '***',
        '""',
        '"unclosed',
        "single'quote",
        'C++',
        'node.js',
        'foo:bar',
        'AND',
        'OR',
        'NOT',
        'NEAR',
        'AND OR NOT NEAR',
        'rust AND wasm OR zig NOT java',
        '(sqlite) [fts5] {unicode61} ^boost ~tilde',
        'a+b -c !d @e #f $g %h &i =j |k <l >m /n \\o ;p',
        '?!@#$%^&*()_+',
      ];

      for (const raw of trickyQueries) {
        const sanitized = sanitizeFtsQuery(raw);
        expect(typeof sanitized).toBe('string');
        const results = await searchRepo.searchOffline(raw, 20, db);
        expect(Array.isArray(results)).toBe(true);
      }

      expect(sanitizeFtsQuery('AND')).toBe('');
      expect(sanitizeFtsQuery('OR')).toBe('');
      expect(sanitizeFtsQuery('NOT')).toBe('');
      expect(sanitizeFtsQuery('   ')).toBe('');
      expect(sanitizeFtsQuery('C++')).toBe('"C"*');
      expect(sanitizeFtsQuery('node.js')).toBe('"node"* "js"*');
      expect(sanitizeFtsQuery('foo:bar')).toBe('"foo"* "bar"*');
      expect(sanitizeFtsQuery('"unclosed')).toBe('"unclosed"*');
    });
  });

  describe('FTS5 indexing, O(log N) updates/deletes & searchOffline ranking', () => {
    it('searches across story titles, comment bodies, and extracted article plain text with snippets', async () => {
      await storiesRepo.upsertStories(
        [
          {
            id: 101,
            title: 'WebAssembly Garbage Collection Deep Dive',
            url: 'https://wasm.example.dev/gc-proposal',
            author: 'linclark',
            text: '<p>Notes on reference types and tail calls in WebAssembly.</p>',
            score: 320,
            descendants: 45,
            time: 1_700_000_100,
          },
          {
            id: 102,
            title: 'Ask HN: Best local-first databases in 2026?',
            author: 'pg',
            text: '<p>Curious what people use for offline-first mobile sync.</p>',
            score: 210,
            descendants: 80,
            time: 1_700_000_200,
          },
        ],
        db
      );

      await commentsRepo.replaceStoryComments(
        102,
        [
          {
            id: 2001,
            story_id: 102,
            parent_id: 102,
            author: 'sqlitefan',
            text: '<p>SQLite with FTS5 and WAL mode handles offline search effortlessly.</p>',
            time: 1_700_000_250,
            depth: 0,
            position: 0,
          },
          {
            id: 2002,
            story_id: 102,
            parent_id: 102,
            author: 'ghost',
            text: '[deleted]',
            plain_text: 'deleted secret token',
            time: 1_700_000_260,
            depth: 0,
            position: 1,
            is_deleted: 1,
          },
        ],
        db
      );

      await articlesRepo.upsertArticle(
        {
          story_id: 101,
          url: 'https://wasm.example.dev/gc-proposal',
          status: 'cached',
          title: 'WebAssembly GC Proposal Specification',
          plain_text:
            'Linear memory allocation and struct types allow languages like Kotlin and Dart to compile cleanly.',
          word_count: 15,
          read_time_minutes: 1,
        },
        db
      );

      // Failed articles must NOT be indexed/returned in article search
      await articlesRepo.upsertArticle(
        {
          story_id: 102,
          url: 'https://broken.example.com/fail',
          status: 'failed',
          plain_text: 'Kotlin failure should never appear',
          error_message: 'HTTP 403',
        },
        db
      );

      const wasmHits = await searchRepo.searchOffline('WebAssembly', 20, db);
      expect(wasmHits.some((r) => r.source === 'story' && r.story_id === 101)).toBe(true);
      expect(wasmHits.some((r) => r.source === 'article' && r.story_id === 101)).toBe(true);

      const commentHits = await searchRepo.searchOffline('WAL mode', 20, db);
      expect(commentHits).toHaveLength(1);
      expect(commentHits[0]?.source).toBe('comment');
      expect(commentHits[0]?.id).toBe(2001);
      expect(commentHits[0]?.story_id).toBe(102);
      expect(commentHits[0]?.snippet.toLowerCase()).toContain('wal');

      const articleHits = await searchRepo.searchOffline('Kotlin', 20, db);
      expect(articleHits).toHaveLength(1);
      expect(articleHits[0]?.source).toBe('article');
      expect(articleHits[0]?.story_id).toBe(101);
      expect(articleHits[0]?.snippet.toLowerCase()).toContain('kotlin');

      // Deleted comments should not be indexed
      const deletedHits = await searchRepo.searchOffline('deleted secret token', 20, db);
      expect(deletedHits).toHaveLength(0);
    });

    it('updates and deletes fts_stories, fts_comments, and fts_articles atomically by rowid', async () => {
      await storiesRepo.upsertStories(
        [{ id: 301, title: 'AlphaQuantum Computing', author: 'alice', time: 1000 }],
        db
      );
      expect(await searchRepo.searchOffline('AlphaQuantum', 10, db)).toHaveLength(1);

      // Update title -> old token disappears, new token matches once
      await storiesRepo.upsertStories(
        [{ id: 301, title: 'BetaPhotonic Computing', author: 'alice', time: 1000 }],
        db
      );
      expect(await searchRepo.searchOffline('AlphaQuantum', 10, db)).toHaveLength(0);
      expect(await searchRepo.searchOffline('BetaPhotonic', 10, db)).toHaveLength(1);

      // Optimistic comment insert -> update -> reconcile -> replace -> prune
      await commentsRepo.insertOptimisticComment(
        {
          id: -301,
          story_id: 301,
          parent_id: 301,
          author: 'bob',
          text: 'InitialZydeco comment',
          depth: 0,
          outbox_id: 1,
        },
        db
      );
      expect(await searchRepo.searchOffline('InitialZydeco', 10, db)).toHaveLength(1);

      await commentsRepo.updateOptimisticComment(-301, 'UpdatedMarimba comment', db);
      expect(await searchRepo.searchOffline('InitialZydeco', 10, db)).toHaveLength(0);
      expect(await searchRepo.searchOffline('UpdatedMarimba', 10, db)).toHaveLength(1);

      await commentsRepo.reconcileOptimisticComment(-301, 3001, db);
      const reconciledHits = await searchRepo.searchOffline('UpdatedMarimba', 10, db);
      expect(reconciledHits).toHaveLength(1);
      expect(reconciledHits[0]?.id).toBe(3001);

      // Article upsert + deleteArticles removes FTS entry
      await articlesRepo.upsertArticle(
        {
          story_id: 301,
          url: 'https://example.com/301',
          status: 'cached',
          title: 'Photonic Chips',
          plain_text: 'Waveguide resonators achieve high bandwidth.',
        },
        db
      );
      expect(await searchRepo.searchOffline('Waveguide', 10, db)).toHaveLength(1);

      await articlesRepo.deleteArticles([301], false, undefined, db);
      expect(await searchRepo.searchOffline('Waveguide', 10, db)).toHaveLength(0);

      // Pruning story removes story + comments from FTS
      await storiesRepo.pruneUnbookmarked(new Set(), undefined, db);
      expect(await searchRepo.searchOffline('BetaPhotonic', 10, db)).toHaveLength(0);
      expect(await searchRepo.searchOffline('UpdatedMarimba', 10, db)).toHaveLength(0);
    });

    it('excludes hidden stories from all FTS search sources and respects limit', async () => {
      await storiesRepo.upsertStories(
        [
          { id: 401, title: 'Zigzag Compiler Story One', author: 'u1', time: 1000 },
          { id: 402, title: 'Zigzag Compiler Story Two', author: 'u2', time: 1001 },
        ],
        db
      );
      await commentsRepo.replaceStoryComments(
        401,
        [
          {
            id: 4100,
            story_id: 401,
            parent_id: 401,
            author: 'u3',
            text: 'Zigzag comment body',
            time: 1002,
            depth: 0,
            position: 0,
          },
        ],
        db
      );
      await articlesRepo.upsertArticle(
        {
          story_id: 401,
          url: 'https://example.com/401',
          status: 'cached',
          title: 'Zigzag Article',
          plain_text: 'Zigzag compiler benchmarks',
        },
        db
      );

      await storiesRepo.setHidden(401, true, db);

      const hits = await searchRepo.searchOffline('Zigzag', 10, db);
      expect(hits).toHaveLength(1);
      expect(hits[0]?.story_id).toBe(402);

      // Unhiding brings story + comment + article back into results, capped by limit
      await storiesRepo.setHidden(401, false, db);
      const allHits = await searchRepo.searchOffline('Zigzag', 10, db);
      expect(allHits.length).toBe(4);
      const limitedHits = await searchRepo.searchOffline('Zigzag', 2, db);
      expect(limitedHits).toHaveLength(2);
    });
  });
});
