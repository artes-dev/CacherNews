import type { FileStorageAdapter } from '../../utils/fileStorage';
import { htmlToPlainText } from '../../utils/htmlParser';
import { extractDomain, normalizeUrl } from '../../utils/urlNormalizer';
import { getDb } from '../client';
import { emitDbChange } from '../eventBus';
import type { DbExecutor, FeedType, StoryInput, StoryWithStatus } from '../types';

const STORY_WITH_STATUS_SELECT = `
  s.*,
  CASE WHEN b.story_id IS NOT NULL THEN 1 ELSE 0 END AS is_bookmarked,
  a.status AS article_status,
  a.error_message AS article_error,
  a.content_type AS article_content_type,
  a.read_time_minutes AS article_read_time
`;

export const storiesRepo = {
  async upsertStories(stories: StoryInput[], db: DbExecutor = getDb()): Promise<void> {
    if (stories.length === 0) return;
    const now = Date.now();

    await db.withTransactionAsync(async (tx) => {
      for (const story of stories) {
        const normalized = story.normalized_url ?? normalizeUrl(story.url ?? null);
        const domain = story.domain ?? extractDomain(story.url ?? null);
        const updatedAt = story.updated_at ?? now;
        const type = story.type ?? 'story';
        const score = story.score ?? 0;
        const descendants = story.descendants ?? 0;

        await tx.runAsync(
          `INSERT INTO stories (
             id, title, url, normalized_url, domain, text, author,
             score, descendants, time, type, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             url = excluded.url,
             normalized_url = excluded.normalized_url,
             domain = excluded.domain,
             text = excluded.text,
             author = excluded.author,
             score = excluded.score,
             descendants = excluded.descendants,
             time = excluded.time,
             type = excluded.type,
             updated_at = excluded.updated_at`,
          [
            story.id,
            story.title,
            story.url ?? null,
            normalized,
            domain,
            story.text ?? null,
            story.author,
            score,
            descendants,
            story.time,
            type,
            updatedAt,
          ]
        );

        const plainText = htmlToPlainText(story.text ?? '');
        await tx.runAsync(`DELETE FROM fts_stories WHERE rowid = ?`, [story.id]);
        await tx.runAsync(
          `INSERT INTO fts_stories (rowid, title, domain, author, text)
           VALUES (?, ?, ?, ?, ?)`,
          [story.id, story.title, domain ?? '', story.author, plainText]
        );
      }
    });

    emitDbChange(['stories']);
  },

  async markCommentsSynced(
    storyId: number,
    descendants: number,
    fetchedAt: number = Date.now(),
    db: DbExecutor = getDb()
  ): Promise<void> {
    await db.runAsync(
      `UPDATE stories
       SET comments_cached = 1,
           comments_fetched_at = ?,
           last_synced_descendants = ?,
           updated_at = ?
       WHERE id = ?`,
      [fetchedAt, descendants, fetchedAt, storyId]
    );
    emitDbChange(['stories'], storyId);
  },

  async replaceFeedItems(
    feedType: FeedType,
    storyIds: number[],
    fetchedAt: number = Date.now(),
    db: DbExecutor = getDb()
  ): Promise<void> {
    await db.withTransactionAsync(async (tx) => {
      await tx.runAsync(`DELETE FROM feed_items WHERE feed_type = ?`, [feedType]);
      for (let offset = 0; offset < storyIds.length; offset += 200) {
        const batch = storyIds.slice(offset, offset + 200);
        await tx.runAsync(
          `INSERT OR REPLACE INTO feed_items (feed_type, story_id, rank, fetched_at)
           VALUES ${batch.map(() => '(?, ?, ?, ?)').join(',')}`,
          batch.flatMap((id, i) => [feedType, id, offset + i + 1, fetchedAt])
        );
      }
    });
    emitDbChange(['feed_items']);
  },

  async getFeedStories(
    feedType: FeedType,
    options: { includeHidden?: boolean; limit?: number; offset?: number } = {},
    db: DbExecutor = getDb()
  ): Promise<StoryWithStatus[]> {
    const includeHidden = options.includeHidden ?? false;
    const limit = options.limit ?? 500;
    const offset = options.offset ?? 0;

    const hiddenClause = includeHidden
      ? ''
      : `AND NOT EXISTS (SELECT 1 FROM hidden_stories h WHERE h.story_id = s.id)`;

    return await db.getAllAsync<StoryWithStatus>(
      `SELECT ${STORY_WITH_STATUS_SELECT}, fi.rank AS rank
       FROM feed_items fi
       INNER JOIN stories s ON s.id = fi.story_id
       LEFT JOIN bookmarks b ON b.story_id = s.id
       LEFT JOIN articles a ON a.story_id = s.id
       WHERE fi.feed_type = ?
       ${hiddenClause}
       ORDER BY fi.rank ASC
       LIMIT ? OFFSET ?`,
      [feedType, limit, offset]
    );
  },

  async getBookmarkedStories(
    options: { includeHidden?: boolean; limit?: number; offset?: number } = {},
    db: DbExecutor = getDb()
  ): Promise<StoryWithStatus[]> {
    const includeHidden = options.includeHidden ?? false;
    const limit = options.limit ?? 500;
    const offset = options.offset ?? 0;
    const hiddenClause = includeHidden
      ? ''
      : `WHERE NOT EXISTS (SELECT 1 FROM hidden_stories h WHERE h.story_id = s.id)`;

    return await db.getAllAsync<StoryWithStatus>(
      `SELECT ${STORY_WITH_STATUS_SELECT}, NULL AS rank
       FROM bookmarks b
       INNER JOIN stories s ON s.id = b.story_id
       LEFT JOIN articles a ON a.story_id = s.id
       ${hiddenClause}
       ORDER BY b.created_at DESC
       LIMIT ? OFFSET ?`,
      [limit, offset]
    );
  },

  async getOfflineArticleStories(
    options: { includeHidden?: boolean; limit?: number; offset?: number } = {},
    db: DbExecutor = getDb()
  ): Promise<StoryWithStatus[]> {
    const includeHidden = options.includeHidden ?? false;
    const limit = options.limit ?? 500;
    const offset = options.offset ?? 0;
    const hiddenClause = includeHidden
      ? ''
      : `AND NOT EXISTS (SELECT 1 FROM hidden_stories h WHERE h.story_id = s.id)`;

    return await db.getAllAsync<StoryWithStatus>(
      `SELECT ${STORY_WITH_STATUS_SELECT}, NULL AS rank
       FROM articles a
       INNER JOIN stories s ON s.id = a.story_id
       LEFT JOIN bookmarks b ON b.story_id = s.id
       WHERE a.status = 'cached'
       ${hiddenClause}
       ORDER BY a.fetched_at DESC
       LIMIT ? OFFSET ?`,
      [limit, offset]
    );
  },

  async getStoryById(id: number, db: DbExecutor = getDb()): Promise<StoryWithStatus | null> {
    return await db.getFirstAsync<StoryWithStatus>(
      `SELECT ${STORY_WITH_STATUS_SELECT}, NULL AS rank
       FROM stories s
       LEFT JOIN bookmarks b ON b.story_id = s.id
       LEFT JOIN articles a ON a.story_id = s.id
       WHERE s.id = ?`,
      [id]
    );
  },

  async findStoryByUrl(url: string, db: DbExecutor = getDb()): Promise<StoryWithStatus | null> {
    const normalized = normalizeUrl(url);
    return await db.getFirstAsync<StoryWithStatus>(
      `SELECT ${STORY_WITH_STATUS_SELECT}, NULL AS rank
       FROM stories s
       LEFT JOIN bookmarks b ON b.story_id = s.id
       LEFT JOIN articles a ON a.story_id = s.id
       WHERE s.url = ? OR (? IS NOT NULL AND s.normalized_url = ?)
       ORDER BY CASE WHEN a.status = 'cached' THEN 0 ELSE 1 END, s.time DESC
       LIMIT 1`,
      [url, normalized, normalized]
    );
  },

  async markRead(id: number, read = true, db: DbExecutor = getDb()): Promise<void> {
    await db.runAsync(
      `UPDATE stories SET is_read = ?, updated_at = ? WHERE id = ?`,
      [read ? 1 : 0, Date.now(), id]
    );
    emitDbChange(['stories'], id);
  },

  async toggleBookmark(id: number, db: DbExecutor = getDb()): Promise<boolean> {
    let bookmarked = false;
    await db.withTransactionAsync(async (tx) => {
      const existing = await tx.getFirstAsync<{ story_id: number }>(
        `SELECT story_id FROM bookmarks WHERE story_id = ?`,
        [id]
      );
      if (existing) {
        await tx.runAsync(`DELETE FROM bookmarks WHERE story_id = ?`, [id]);
        bookmarked = false;
      } else {
        await tx.runAsync(
          `INSERT INTO bookmarks (story_id, created_at) VALUES (?, ?)`,
          [id, Date.now()]
        );
        bookmarked = true;
      }
    });
    emitDbChange(['bookmarks', 'stories'], id);
    return bookmarked;
  },

  async setBookmarked(id: number, bookmarked: boolean, db: DbExecutor = getDb()): Promise<void> {
    if (bookmarked) {
      await db.runAsync(
        `INSERT OR IGNORE INTO bookmarks (story_id, created_at) VALUES (?, ?)`,
        [id, Date.now()]
      );
    } else {
      await db.runAsync(`DELETE FROM bookmarks WHERE story_id = ?`, [id]);
    }
    emitDbChange(['bookmarks', 'stories'], id);
  },

  async isBookmarked(id: number, db: DbExecutor = getDb()): Promise<boolean> {
    const row = await db.getFirstAsync<{ story_id: number }>(
      `SELECT story_id FROM bookmarks WHERE story_id = ?`,
      [id]
    );
    return row !== null;
  },

  async setHidden(id: number, hidden = true, db: DbExecutor = getDb()): Promise<void> {
    if (hidden) {
      await db.runAsync(
        `INSERT OR IGNORE INTO hidden_stories (story_id, created_at) VALUES (?, ?)`,
        [id, Date.now()]
      );
    } else {
      await db.runAsync(`DELETE FROM hidden_stories WHERE story_id = ?`, [id]);
    }
    emitDbChange(['stories', 'feed_items'], id);
  },

  async isHidden(id: number, db: DbExecutor = getDb()): Promise<boolean> {
    const row = await db.getFirstAsync<{ story_id: number }>(
      `SELECT story_id FROM hidden_stories WHERE story_id = ?`,
      [id]
    );
    return row !== null;
  },

  async listHiddenStoryIds(db: DbExecutor = getDb()): Promise<number[]> {
    const rows = await db.getAllAsync<{ story_id: number }>(
      `SELECT story_id FROM hidden_stories ORDER BY created_at DESC`
    );
    return rows.map((r) => r.story_id);
  },

  async setOptimisticUpvoted(
    id: number,
    upvoted: boolean,
    deltaScore = upvoted ? 1 : -1,
    db: DbExecutor = getDb()
  ): Promise<void> {
    await db.runAsync(
      `UPDATE stories
       SET is_upvoted = ?,
           score = MAX(0, score + ?),
           updated_at = ?
       WHERE id = ?`,
      [upvoted ? 1 : 0, deltaScore, Date.now(), id]
    );
    emitDbChange(['stories'], id);
  },

  async pruneUnbookmarked(
    keepIds: Set<number>,
    fileStorage?: FileStorageAdapter,
    db: DbExecutor = getDb()
  ): Promise<number> {
    let pruneIds: number[] = [];
    const filesToRemove: string[] = [];

    await db.withTransactionAsync(async (tx) => {
      const candidates = await tx.getAllAsync<{ id: number }>(
        `SELECT s.id
         FROM stories s
         WHERE NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.story_id = s.id)
           AND NOT EXISTS (
             SELECT 1 FROM outbox_queue o
             WHERE o.story_id = s.id
               AND o.status IN ('pending', 'processing', 'failed')
           )`
      );

      pruneIds = candidates
        .map((c) => c.id)
        .filter((id) => !keepIds.has(id));

      if (pruneIds.length === 0) return;

      for (const id of pruneIds) {
        await tx.runAsync(
          `DELETE FROM fts_comments WHERE rowid IN (SELECT id FROM comments WHERE story_id = ?)`,
          [id]
        );

        const article = await tx.getFirstAsync<{
          extracted_html_path: string | null;
          raw_html_path: string | null;
          hero_image_path: string | null;
        }>(
          `SELECT extracted_html_path, raw_html_path, hero_image_path
           FROM articles WHERE story_id = ?`,
          [id]
        );

        if (article) {
          if (article.extracted_html_path) filesToRemove.push(article.extracted_html_path);
          if (article.raw_html_path) filesToRemove.push(article.raw_html_path);
          if (article.hero_image_path) filesToRemove.push(article.hero_image_path);
        }

        await tx.runAsync(`DELETE FROM fts_stories WHERE rowid = ?`, [id]);
        await tx.runAsync(`DELETE FROM fts_articles WHERE rowid = ?`, [id]);
        // Expo uses a separate connection for exclusive transactions. Its
        // foreign key setting can differ from the startup connection.
        await tx.runAsync(`DELETE FROM feed_items WHERE story_id = ?`, [id]);
        await tx.runAsync(`DELETE FROM comments WHERE story_id = ?`, [id]);
        await tx.runAsync(`DELETE FROM articles WHERE story_id = ?`, [id]);
        await tx.runAsync(`DELETE FROM stories WHERE id = ?`, [id]);
      }
    });

    if (pruneIds.length === 0) return 0;

    if (fileStorage) {
      for (const path of filesToRemove) {
        await fileStorage.deleteFile(path).catch(() => {});
      }
      for (const id of pruneIds) {
        await fileStorage.deleteFile(`articles/${id}.extracted.html`).catch(() => {});
        await fileStorage.deleteFile(`articles/${id}.raw.html`).catch(() => {});
        await fileStorage.deleteFile(`pdfs/${id}.pdf`).catch(() => {});
        await fileStorage.deleteDir(`images/${id}`).catch(() => {});
      }
    }

    emitDbChange(['stories', 'feed_items', 'comments', 'articles']);
    return pruneIds.length;
  },
};
