import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  articlesRepo,
  closeDb,
  commentsRepo,
  emitDbChange,
  initDbWithExecutor,
  metaRepo,
  outboxRepo,
  runCrashRecovery,
  runMigrations,
  setDbExecutor,
  storiesRepo,
  subscribeDb,
  syncJobsRepo,
  usersRepo,
} from '@/db';
import { NodeSqliteAdapter } from '@/db/nodeSqliteAdapter';
import { NodeFsStorageAdapter } from '@/utils/nodeFileStorage';

describe('SQLite Schema, Crash Recovery & Repositories', () => {
  let db: NodeSqliteAdapter;
  let tempDir: string;
  let fileStorage: NodeFsStorageAdapter;

  beforeEach(async () => {
    db = new NodeSqliteAdapter(':memory:');
    await initDbWithExecutor(db);
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cachernews-db-test-'));
    fileStorage = new NodeFsStorageAdapter(tempDir);
  });

  afterEach(async () => {
    await closeDb();
    setDbExecutor(null);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('Migrations, PRAGMAs, Transactions & Crash Recovery', () => {
    it('enforces startup PRAGMAs (foreign_keys=ON) and keeps migrations idempotent', async () => {
      const fkRow = await db.getFirstAsync<{ foreign_keys: number }>('PRAGMA foreign_keys');
      expect(fkRow?.foreign_keys).toBe(1);

      const versionBefore = await metaRepo.get('schema_version', db);
      expect(versionBefore).toBe('2');

      // Re-running migrations should be completely idempotent
      await runMigrations(db);
      await runMigrations(db);

      const versionAfter = await metaRepo.get('schema_version', db);
      expect(versionAfter).toBe('2');

      // FK violation check: inserting feed_items without parent story must reject
      await expect(
        db.runAsync(
          `INSERT INTO feed_items (feed_type, story_id, rank, fetched_at) VALUES ('top', 999999, 1, ?)`,
          [Date.now()]
        )
      ).rejects.toThrow();
    });

    it('reclaims orphaned cache bytes on upgrade and prunes without connection-local cascades', async () => {
      await db.execAsync('PRAGMA foreign_keys = OFF');
      await metaRepo.set('schema_version', '1', db);
      for (const id of [10, 11]) {
        await storiesRepo.upsertStories([{ id, title: 'Cached', author: 'a', time: 1 }], db);
        await articlesRepo.upsertArticle({
          story_id: id, url: 'https://example.com', status: 'cached', bytes_size: 500 * 1024 * 1024,
        }, db);
        await commentsRepo.replaceStoryComments(id, [{
          id: id * 10, story_id: id, parent_id: id, author: 'a', text: 'cached',
          time: 1, depth: 0, position: 0,
        }], db);
      }
      await storiesRepo.replaceFeedItems('top', [10, 11], Date.now(), db);
      await db.runAsync('DELETE FROM stories WHERE id = 10');
      await runMigrations(db);
      expect(await articlesRepo.getStorageStats(db)).toMatchObject({
        totalBytes: 500 * 1024 * 1024, commentCount: 1, cachedArticleCount: 1,
      });
      expect(await db.getAllAsync('PRAGMA foreign_key_check')).toEqual([]);
      await storiesRepo.pruneUnbookmarked(new Set(), fileStorage, db);
      expect(await articlesRepo.getStorageStats(db)).toMatchObject({ totalBytes: 0, commentCount: 0 });
      expect(await db.getAllAsync('PRAGMA foreign_key_check')).toEqual([]);
      expect(await db.getAllAsync('SELECT rowid FROM fts_comments')).toEqual([]);
      await expect(articlesRepo.upsertArticle({
        story_id: 11, url: 'https://example.com', status: 'cached', bytes_size: 100,
      }, db)).rejects.toThrow('Story removed');
      expect((await articlesRepo.getStorageStats(db)).totalBytes).toBe(0);
    });

    it('recovers wedged running sync_jobs -> paused and processing outbox_queue -> pending on init/recovery', async () => {
      const now = 1_700_000_000_000;
      await syncJobsRepo.createJob(
        {
          id: 'job-running',
          mode: 'flight',
          target_count: 100,
          feed_types_json: '["top"]',
          status: 'running',
          stage: 'websites',
          started_at: now - 10_000,
        },
        db
      );
      await syncJobsRepo.createJob(
        {
          id: 'job-completed',
          mode: 'rolling',
          target_count: 100,
          feed_types_json: '["top"]',
          status: 'completed',
          stage: 'done',
          started_at: now - 20_000,
        },
        db
      );

      const pendingOutbox = await outboxRepo.enqueue(
        {
          action_type: 'VOTE',
          target_id: 101,
          story_id: 101,
          payload_json: JSON.stringify({ direction: 'up' }),
        },
        db
      );
      await outboxRepo.markProcessing(pendingOutbox.id, db);

      const syncedOutbox = await outboxRepo.enqueue(
        {
          action_type: 'VOTE',
          target_id: 102,
          story_id: 102,
          payload_json: JSON.stringify({ direction: 'up' }),
        },
        db
      );
      await outboxRepo.markSynced(syncedOutbox.id, db);

      await runCrashRecovery(db, now);

      const recoveredJob = await syncJobsRepo.getJobById('job-running', db);
      const completedJob = await syncJobsRepo.getJobById('job-completed', db);
      expect(recoveredJob?.status).toBe('paused');
      expect(recoveredJob?.updated_at).toBe(now);
      expect(completedJob?.status).toBe('completed');

      const recoveredOutbox = await outboxRepo.getById(pendingOutbox.id, db);
      const untouchedOutbox = await outboxRepo.getById(syncedOutbox.id, db);
      expect(recoveredOutbox?.status).toBe('pending');
      expect(recoveredOutbox?.updated_at).toBe(now);
      expect(untouchedOutbox?.status).toBe('synced');
    });

    it('serializes concurrent transactions via FIFO mutex and rolls back on failure', async () => {
      await Promise.all([
        db.withTransactionAsync(async (tx) => {
          await metaRepo.set('seq_a', '1', tx);
        }),
        db.withTransactionAsync(async (tx) => {
          await metaRepo.set('seq_b', '2', tx);
        }),
      ]);

      expect(await metaRepo.get('seq_a', db)).toBe('1');
      expect(await metaRepo.get('seq_b', db)).toBe('2');

      await expect(
        db.withTransactionAsync(async (tx) => {
          await metaRepo.set('rolled_back_key', 'should_not_persist', tx);
          throw new Error('simulated failure');
        })
      ).rejects.toThrow('simulated failure');

      expect(await metaRepo.get('rolled_back_key', db)).toBeNull();
    });
  });

  describe('storiesRepo & hidden_stories persistence', () => {
    it('upserts server metadata while preserving local state (is_read, is_upvoted, comments_cached, comments_fetched_at, last_synced_descendants)', async () => {
      await storiesRepo.upsertStories(
        [
          {
            id: 1001,
            title: 'Original Title',
            url: 'https://example.com/post?utm_source=hn',
            author: 'alice',
            score: 10,
            descendants: 5,
            time: 1_700_000_000,
          },
        ],
        db
      );

      await storiesRepo.markRead(1001, true, db);
      await storiesRepo.setOptimisticUpvoted(1001, true, 1, db);
      await storiesRepo.markCommentsSynced(1001, 5, 1_700_000_500_000, db);

      // Re-upsert from server with updated title, score, descendants
      await storiesRepo.upsertStories(
        [
          {
            id: 1001,
            title: 'Updated Title From HN',
            url: 'https://www.example.com/post/',
            author: 'alice',
            score: 142,
            descendants: 37,
            time: 1_700_000_000,
          },
        ],
        db
      );

      const story = await storiesRepo.getStoryById(1001, db);
      expect(story).not.toBeNull();
      expect(story?.title).toBe('Updated Title From HN');
      expect(story?.score).toBe(142);
      expect(story?.descendants).toBe(37);
      expect(story?.normalized_url).toBe('https://www.example.com/post');
      expect(story?.domain).toBe('example.com');
      // Preserved local fields
      expect(story?.is_read).toBe(1);
      expect(story?.is_upvoted).toBe(1);
      expect(story?.comments_cached).toBe(1);
      expect(story?.comments_fetched_at).toBe(1_700_000_500_000);
      expect(story?.last_synced_descendants).toBe(5);
    });

    it('persists hidden_stories across pruning and re-insertion', async () => {
      await storiesRepo.upsertStories(
        [
          { id: 2001, title: 'Hidden Story', author: 'bob', time: 1_700_000_100 },
          { id: 2002, title: 'Visible Story', author: 'carol', time: 1_700_000_200 },
        ],
        db
      );
      await storiesRepo.replaceFeedItems('top', [2001, 2002], Date.now(), db);
      await storiesRepo.setHidden(2001, true, db);

      let feed = await storiesRepo.getFeedStories('top', {}, db);
      expect(feed.map((s) => s.id)).toEqual([2002]);

      const feedWithHidden = await storiesRepo.getFeedStories('top', { includeHidden: true }, db);
      expect(feedWithHidden.map((s) => s.id)).toEqual([2001, 2002]);

      // Prune 2001 completely from stories table
      const pruned = await storiesRepo.pruneUnbookmarked(new Set([2002]), fileStorage, db);
      expect(pruned).toBe(1);
      expect(await storiesRepo.getStoryById(2001, db)).toBeNull();
      // hidden_stories remains intact
      expect(await storiesRepo.isHidden(2001, db)).toBe(true);
      expect(await storiesRepo.listHiddenStoryIds(db)).toEqual([2001]);

      // Re-insert 2001 later via feed refresh
      await storiesRepo.upsertStories(
        [{ id: 2001, title: 'Hidden Story Returned', author: 'bob', time: 1_700_000_100 }],
        db
      );
      await storiesRepo.replaceFeedItems('top', [2001, 2002], Date.now(), db);

      feed = await storiesRepo.getFeedStories('top', {}, db);
      expect(feed.map((s) => s.id)).toEqual([2002]);

      // Unhide restores it
      await storiesRepo.setHidden(2001, false, db);
      feed = await storiesRepo.getFeedStories('top', {}, db);
      expect(feed.map((s) => s.id)).toEqual([2001, 2002]);
    });

    it('finds stories by normalized URL and prefers cached articles', async () => {
      await storiesRepo.upsertStories(
        [
          {
            id: 3001,
            title: 'Older Uncached',
            url: 'https://example.org/deep/guide/?utm_medium=social#intro',
            author: 'a',
            time: 1000,
          },
          {
            id: 3002,
            title: 'Cached Article',
            url: 'https://example.org/deep/guide/',
            author: 'b',
            time: 900,
          },
        ],
        db
      );
      await articlesRepo.upsertArticle(
        {
          story_id: 3002,
          url: 'https://example.org/deep/guide/',
          status: 'cached',
          plain_text: 'Deep guide content',
        },
        db
      );

      const found = await storiesRepo.findStoryByUrl('https://example.org/deep/guide?fbclid=xyz', db);
      expect(found?.id).toBe(3002);
      expect(found?.article_status).toBe('cached');
    });

    it('prunes unbookmarked old threads and cleans up disk files while preserving bookmarks and pending/failed outbox threads', async () => {
      await storiesRepo.upsertStories(
        [
          { id: 4001, title: 'Keep In Feed', author: 'u1', time: 100 },
          { id: 4002, title: 'Bookmarked Old', author: 'u2', time: 100 },
          { id: 4003, title: 'Pending Outbox Old', author: 'u3', time: 100 },
          { id: 4004, title: 'Failed Outbox Old', author: 'u4', time: 100 },
          { id: 4005, title: 'Synced Outbox Prunable', author: 'u5', time: 100 },
          { id: 4006, title: 'Unbookmarked Prunable', author: 'u6', time: 100 },
        ],
        db
      );

      await storiesRepo.setBookmarked(4002, true, db);

      await outboxRepo.enqueue(
        {
          action_type: 'COMMENT',
          target_id: 4003,
          story_id: 4003,
          temp_comment_id: -4003,
          payload_json: JSON.stringify({ text: 'Offline reply' }),
        },
        db
      );

      const failedItem = await outboxRepo.enqueue(
        {
          action_type: 'COMMENT',
          target_id: 4004,
          story_id: 4004,
          temp_comment_id: -4004,
          payload_json: JSON.stringify({ text: 'Failed reply' }),
        },
        db
      );
      await outboxRepo.markFailed(failedItem.id, 'Session expired', 0, true, db);

      const syncedItem = await outboxRepo.enqueue(
        {
          action_type: 'VOTE',
          target_id: 4005,
          story_id: 4005,
          payload_json: JSON.stringify({ direction: 'up' }),
        },
        db
      );
      await outboxRepo.markSynced(syncedItem.id, db);

      // Write article files on disk for bookmarked (4002) and prunable (4005, 4006)
      for (const id of [4002, 4005, 4006]) {
        await fileStorage.writeText(`articles/${id}.extracted.html`, `<p>Article ${id}</p>`);
        await fileStorage.writeText(`articles/${id}.raw.html`, `<html>${id}</html>`);
        await fileStorage.writeBytes(`images/${id}/hero.jpg`, new Uint8Array([1, 2, 3, 4]));
        await fileStorage.writeBytes(`pdfs/${id}.pdf`, new Uint8Array([37, 80, 68, 70]));
        await articlesRepo.upsertArticle(
          {
            story_id: id,
            url: `https://example.com/${id}`,
            status: 'cached',
            extracted_html_path: `articles/${id}.extracted.html`,
            raw_html_path: `articles/${id}.raw.html`,
            hero_image_path: `images/${id}/hero.jpg`,
            plain_text: `Article ${id} text`,
          },
          db
        );
      }

      const prunedCount = await storiesRepo.pruneUnbookmarked(new Set([4001]), fileStorage, db);
      expect(prunedCount).toBe(2); // 4005 and 4006

      // Preserved stories
      expect(await storiesRepo.getStoryById(4001, db)).not.toBeNull();
      expect(await storiesRepo.getStoryById(4002, db)).not.toBeNull();
      expect(await storiesRepo.getStoryById(4003, db)).not.toBeNull();
      expect(await storiesRepo.getStoryById(4004, db)).not.toBeNull();

      // Pruned stories
      expect(await storiesRepo.getStoryById(4005, db)).toBeNull();
      expect(await storiesRepo.getStoryById(4006, db)).toBeNull();

      // Bookmarked disk files preserved
      expect(await fileStorage.exists('articles/4002.extracted.html')).toBe(true);
      expect(await fileStorage.exists('images/4002/hero.jpg')).toBe(true);
      expect(await fileStorage.exists('pdfs/4002.pdf')).toBe(true);

      // Pruned disk files removed
      expect(await fileStorage.exists('articles/4005.extracted.html')).toBe(false);
      expect(await fileStorage.exists('articles/4006.extracted.html')).toBe(false);
      expect(await fileStorage.exists('articles/4006.raw.html')).toBe(false);
      expect(await fileStorage.exists('images/4006')).toBe(false);
      expect(await fileStorage.exists('pdfs/4006.pdf')).toBe(false);
    });
  });

  describe('commentsRepo optimistic preservation & collision-safe reconciliation', () => {
    beforeEach(async () => {
      await storiesRepo.upsertStories(
        [{ id: 5000, title: 'Discussion Thread', author: 'op', time: 1_700_000_000 }],
        db
      );
    });

    it('replaceStoryComments preserves is_pending=1 optimistic comments and is_upvoted flags', async () => {
      await commentsRepo.replaceStoryComments(
        5000,
        [
          {
            id: 5001,
            story_id: 5000,
            parent_id: 5000,
            author: 'c1',
            text: '<p>First server comment</p>',
            time: 100,
            depth: 0,
            position: 0,
          },
          {
            id: 5002,
            story_id: 5000,
            parent_id: 5001,
            author: 'c2',
            text: '<p>Second server comment</p>',
            time: 110,
            depth: 1,
            position: 1,
          },
        ],
        db
      );

      await commentsRepo.setOptimisticUpvoted(5002, true, db);

      await commentsRepo.insertOptimisticComment(
        {
          id: -9001,
          story_id: 5000,
          parent_id: 5001,
          author: 'me',
          text: 'Pending offline reply',
          depth: 1,
          outbox_id: 42,
          time: 120,
        },
        db
      );

      // Refresh comments from server (5001, 5002 updated + new 5003)
      await commentsRepo.replaceStoryComments(
        5000,
        [
          {
            id: 5001,
            story_id: 5000,
            parent_id: 5000,
            author: 'c1',
            text: '<p>First server comment edited</p>',
            time: 100,
            depth: 0,
            position: 0,
          },
          {
            id: 5002,
            story_id: 5000,
            parent_id: 5001,
            author: 'c2',
            text: '<p>Second server comment</p>',
            time: 110,
            depth: 1,
            position: 1,
          },
          {
            id: 5003,
            story_id: 5000,
            parent_id: 5000,
            author: 'c3',
            text: '<p>Third server comment</p>',
            time: 130,
            depth: 0,
            position: 2,
          },
        ],
        db
      );

      const all = await commentsRepo.getCommentsForStory(5000, db);
      expect(all.map((c) => c.id)).toEqual([5001, 5002, 5003, -9001]);
      expect(all.find((c) => c.id === 5002)?.is_upvoted).toBe(1);
      const pending = all.find((c) => c.id === -9001);
      expect(pending?.is_pending).toBe(1);
      expect(pending?.outbox_id).toBe(42);
    });

    it('reconcileOptimisticComment promotes temp ID to server ID and handles pre-synced collisions cleanly', async () => {
      // Case 1: serverId does not exist yet -> temp ID promoted to serverId
      await commentsRepo.insertOptimisticComment(
        {
          id: -100,
          story_id: 5000,
          parent_id: 5000,
          author: 'me',
          text: 'Offline comment one',
          depth: 0,
          outbox_id: 1,
          time: 200,
        },
        db
      );

      await commentsRepo.reconcileOptimisticComment(-100, 5100, db);
      const afterPromote = await commentsRepo.getCommentsForStory(5000, db);
      expect(afterPromote).toHaveLength(1);
      expect(afterPromote[0]?.id).toBe(5100);
      expect(afterPromote[0]?.is_pending).toBe(0);
      expect(afterPromote[0]?.outbox_id).toBeNull();

      // Case 2: rollingSync already inserted serverId 5101 before reconcile runs -> temp row dropped without UNIQUE constraint failure
      await commentsRepo.insertOptimisticComment(
        {
          id: -101,
          story_id: 5000,
          parent_id: 5000,
          author: 'me',
          text: 'Offline comment two',
          depth: 0,
          outbox_id: 2,
          time: 210,
        },
        db
      );
      await commentsRepo.replaceStoryComments(
        5000,
        [
          {
            id: 5100,
            story_id: 5000,
            parent_id: 5000,
            author: 'me',
            text: 'Offline comment one',
            time: 200,
            depth: 0,
            position: 0,
          },
          {
            id: 5101,
            story_id: 5000,
            parent_id: 5000,
            author: 'me',
            text: 'Offline comment two',
            time: 210,
            depth: 0,
            position: 1,
          },
        ],
        db
      );

      await commentsRepo.reconcileOptimisticComment(-101, 5101, db);
      const afterCollision = await commentsRepo.getCommentsForStory(5000, db);
      expect(afterCollision.map((c) => c.id)).toEqual([5100, 5101]);
      expect(afterCollision.every((c) => c.is_pending === 0)).toBe(true);
    });
  });

  describe('outboxRepo, articlesRepo, syncJobsRepo, usersRepo & eventBus', () => {
    it('deduplicates pending votes, respects FIFO readiness/backoff, and updates/deletes queued comments', async () => {
      await storiesRepo.upsertStories(
        [{ id: 6000, title: 'Outbox Story', author: 'op', time: 1000 }],
        db
      );

      const v1 = await outboxRepo.enqueue(
        {
          action_type: 'VOTE',
          target_id: 6000,
          story_id: 6000,
          payload_json: JSON.stringify({ direction: 'up' }),
          created_at: 1000,
        },
        db
      );
      const v2 = await outboxRepo.enqueue(
        {
          action_type: 'VOTE',
          target_id: 6000,
          story_id: 6000,
          payload_json: JSON.stringify({ direction: 'up' }),
          created_at: 1005,
        },
        db
      );
      expect(v1.deduplicated).toBe(false);
      expect(v2.deduplicated).toBe(true);
      expect(v2.id).toBe(v1.id);

      const c1 = await outboxRepo.enqueue(
        {
          action_type: 'COMMENT',
          target_id: 6000,
          story_id: 6000,
          temp_comment_id: -6001,
          payload_json: JSON.stringify({ text: 'Initial draft' }),
          created_at: 2000,
        },
        db
      );
      await commentsRepo.insertOptimisticComment(
        {
          id: -6001,
          story_id: 6000,
          parent_id: 6000,
          author: 'me',
          text: 'Initial draft',
          depth: 0,
          outbox_id: c1.id,
        },
        db
      );

      await outboxRepo.markFailed(c1.id, 'Network timeout', 5000, false, db);
      expect(await outboxRepo.getPendingCounts(db)).toEqual({ votes: 1, comments: 0, failed: 1 });

      // Not ready at t=4000, ready at t=5000
      expect((await outboxRepo.listReadyToFlush(4000, db)).map((x) => x.id)).toEqual([v1.id]);
      expect((await outboxRepo.listReadyToFlush(5000, db)).map((x) => x.id)).toEqual([v1.id, c1.id]);

      // Editing comment text resets failed state to pending and updates optimistic comment row
      await outboxRepo.updateCommentText(c1.id, 'Edited draft', db);
      const editedOutbox = await outboxRepo.getById(c1.id, db);
      expect(editedOutbox?.status).toBe('pending');
      expect(JSON.parse(editedOutbox!.payload_json)).toEqual({ text: 'Edited draft' });
      const comments = await commentsRepo.getCommentsForStory(6000, db);
      expect(comments[0]?.text).toBe('Edited draft');

      // Deleting outbox item also cleans up optimistic comment
      await outboxRepo.deleteItem(c1.id, db);
      expect(await outboxRepo.getById(c1.id, db)).toBeNull();
      expect(await commentsRepo.getCommentsForStory(6000, db)).toHaveLength(0);
    });

    it('tracks storage stats and preserves bookmarks on deleteArticles / clearImages', async () => {
      await storiesRepo.upsertStories(
        [
          { id: 7001, title: 'Bookmarked', author: 'a', time: 1000 },
          { id: 7002, title: 'Unbookmarked', author: 'b', time: 1000 },
        ],
        db
      );
      await storiesRepo.setBookmarked(7001, true, db);

      await fileStorage.writeText('articles/7001.extracted.html', 'keep me');
      await fileStorage.writeBytes('images/7001/a.png', new Uint8Array(10));
      await fileStorage.writeText('articles/7002.extracted.html', 'delete me');
      await fileStorage.writeBytes('images/7002/a.png', new Uint8Array(20));

      await articlesRepo.upsertArticle(
        {
          story_id: 7001,
          url: 'https://example.com/1',
          status: 'cached',
          extracted_html_path: 'articles/7001.extracted.html',
          hero_image_path: 'images/7001/a.png',
          plain_text: 'keep me',
          bytes_size: 100,
          image_bytes_size: 50,
        },
        db
      );
      await articlesRepo.upsertArticle(
        {
          story_id: 7002,
          url: 'https://example.com/2',
          status: 'cached',
          extracted_html_path: 'articles/7002.extracted.html',
          hero_image_path: 'images/7002/a.png',
          plain_text: 'delete me',
          bytes_size: 200,
          image_bytes_size: 80,
        },
        db
      );

      const statsBefore = await articlesRepo.getStorageStats(db);
      expect(statsBefore.cachedArticleCount).toBe(2);
      expect(statsBefore.articleBytes).toBe(300);
      expect(statsBefore.imageBytes).toBe(130);
      expect(statsBefore.totalBytes).toBe(430);

      const clearedImages = await articlesRepo.clearImages(true, fileStorage, db);
      expect(clearedImages).toBe(1);
      expect(await fileStorage.exists('images/7001/a.png')).toBe(true);
      expect(await fileStorage.exists('images/7002')).toBe(false);

      const deletedArticles = await articlesRepo.deleteArticles(undefined, true, fileStorage, db);
      expect(deletedArticles).toBe(1);
      expect(await articlesRepo.getArticleByStoryId(7001, db)).not.toBeNull();
      expect(await articlesRepo.getArticleByStoryId(7002, db)).toBeNull();
      expect(await fileStorage.exists('articles/7001.extracted.html')).toBe(true);
      expect(await fileStorage.exists('articles/7002.extracted.html')).toBe(false);
    });

    it('manages syncJobsRepo progress, failed item reset, usersRepo, and eventBus isolation', async () => {
      await syncJobsRepo.createJob(
        {
          id: 'flight-1',
          mode: 'flight',
          target_count: 100,
          feed_types_json: '["top"]',
        },
        db
      );
      await syncJobsRepo.upsertJobItems(
        'flight-1',
        [
          { story_id: 1, url: 'https://a.com' },
          { story_id: 2, url: null },
        ],
        db
      );

      expect((await syncJobsRepo.getPendingPhase1Items('flight-1', db)).map((i) => i.story_id)).toEqual([1, 2]);
      expect((await syncJobsRepo.getPendingPhase2Items('flight-1', db)).map((i) => i.story_id)).toEqual([1]);

      await syncJobsRepo.markItemPhase2('flight-1', 1, 'failed', 'HTTP 403', db);
      expect(await syncJobsRepo.resetFailedPhase2('flight-1', db)).toBe(1);
      expect((await syncJobsRepo.getPendingPhase2Items('flight-1', db)).map((i) => i.story_id)).toEqual([1]);

      await syncJobsRepo.addLog(
        { job_id: 'flight-1', level: 'warn', story_id: 1, url: 'https://a.com', message: 'HTTP 403' },
        db
      );
      const logs = await syncJobsRepo.getRecentLogs(10, db);
      expect(logs[0]?.message).toBe('HTTP 403');

      await usersRepo.upsertUser(
        {
          id: 'dang',
          karma: 50000,
          created: 1_200_000_000,
          about: 'HN moderator',
          submitted: [{ id: 1, title: 'Note', type: 'story', time: 1_700_000_000, score: 50 }],
        },
        db
      );
      const user = await usersRepo.getUserById('dang', db);
      expect(user?.karma).toBe(50000);
      expect(JSON.parse(user!.submitted_json)).toHaveLength(1);

      const seen: number[] = [];
      const unsubBad = subscribeDb(['stories'], () => {
        throw new Error('listener boom');
      });
      const unsubGood = subscribeDb(['stories'], (ev) => {
        if (ev.storyId !== undefined) seen.push(ev.storyId);
      });
      emitDbChange(['stories'], 99);
      expect(seen).toEqual([99]);
      unsubBad();
      unsubGood();
    });
  });
});
