import type { FileStorageAdapter } from '../../utils/fileStorage';
import { getDb } from '../client';
import { emitDbChange } from '../eventBus';
import type { ArticleInput, ArticleRecord, DbExecutor, StorageStats } from '../types';

export const articlesRepo = {
  async upsertArticle(article: ArticleInput, db: DbExecutor = getDb()): Promise<void> {
    const fetchedAt = article.fetched_at ?? Date.now();
    const plainText = article.plain_text ?? '';

    await db.withTransactionAsync(async (tx) => {
      // A rolling refresh can prune the parent while its download is in flight.
      const result = await tx.runAsync(
        `INSERT INTO articles (
           story_id, url, final_url, status, content_type, title, byline, excerpt,
           hero_image_path, extracted_html_path, raw_html_path, plain_text,
           word_count, read_time_minutes, bytes_size, image_bytes_size,
           error_message, http_status, fetched_at
         )
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM stories WHERE id = ?)
         ON CONFLICT(story_id) DO UPDATE SET
           url = excluded.url,
           final_url = excluded.final_url,
           status = excluded.status,
           content_type = excluded.content_type,
           title = excluded.title,
           byline = excluded.byline,
           excerpt = excluded.excerpt,
           hero_image_path = excluded.hero_image_path,
           extracted_html_path = excluded.extracted_html_path,
           raw_html_path = excluded.raw_html_path,
           plain_text = excluded.plain_text,
           word_count = excluded.word_count,
           read_time_minutes = excluded.read_time_minutes,
           bytes_size = excluded.bytes_size,
           image_bytes_size = excluded.image_bytes_size,
           error_message = excluded.error_message,
           http_status = excluded.http_status,
           fetched_at = excluded.fetched_at`,
        [
          article.story_id,
          article.url,
          article.final_url ?? null,
          article.status,
          article.content_type ?? 'html',
          article.title ?? null,
          article.byline ?? null,
          article.excerpt ?? null,
          article.hero_image_path ?? null,
          article.extracted_html_path ?? null,
          article.raw_html_path ?? null,
          plainText,
          article.word_count ?? 0,
          article.read_time_minutes ?? 0,
          article.bytes_size ?? 0,
          article.image_bytes_size ?? 0,
          article.error_message ?? null,
          article.http_status ?? null,
          fetchedAt,
          article.story_id,
        ]
      );
      if (!result.changes) throw new Error('Story removed during article download');

      await tx.runAsync(`DELETE FROM fts_articles WHERE rowid = ?`, [article.story_id]);
      if (article.status === 'cached' && plainText.trim().length > 0) {
        await tx.runAsync(
          `INSERT INTO fts_articles (rowid, title, url, plain_text)
           VALUES (?, ?, ?, ?)`,
          [article.story_id, article.title ?? '', article.final_url ?? article.url, plainText]
        );
      }
    });

    emitDbChange(['articles'], article.story_id);
  },

  async getArticleByStoryId(
    storyId: number,
    db: DbExecutor = getDb()
  ): Promise<ArticleRecord | null> {
    return await db.getFirstAsync<ArticleRecord>(
      `SELECT * FROM articles WHERE story_id = ?`,
      [storyId]
    );
  },

  async getStorageStats(db: DbExecutor = getDb()): Promise<StorageStats> {
    const storyRow = await db.getFirstAsync<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM stories`);
    const commentRow = await db.getFirstAsync<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM comments`
    );
    const articleAgg = await db.getFirstAsync<{
      cached_cnt: number;
      failed_cnt: number;
      article_bytes: number;
      image_bytes: number;
    }>(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'cached' THEN 1 ELSE 0 END), 0) AS cached_cnt,
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed_cnt,
         COALESCE(SUM(bytes_size), 0) AS article_bytes,
         COALESCE(SUM(image_bytes_size), 0) AS image_bytes
       FROM articles`
    );

    const articleBytes = articleAgg?.article_bytes ?? 0;
    const imageBytes = articleAgg?.image_bytes ?? 0;

    return {
      storyCount: storyRow?.cnt ?? 0,
      commentCount: commentRow?.cnt ?? 0,
      cachedArticleCount: articleAgg?.cached_cnt ?? 0,
      failedArticleCount: articleAgg?.failed_cnt ?? 0,
      articleBytes,
      imageBytes,
      totalBytes: articleBytes + imageBytes,
    };
  },

  async deleteArticles(
    storyIds?: number[],
    preserveBookmarks = true,
    fileStorage?: FileStorageAdapter,
    db: DbExecutor = getDb()
  ): Promise<number> {
    const allRows = await db.getAllAsync<{
      story_id: number;
      extracted_html_path: string | null;
      raw_html_path: string | null;
      hero_image_path: string | null;
      is_bookmarked: number;
    }>(
      `SELECT a.story_id, a.extracted_html_path, a.raw_html_path, a.hero_image_path,
              CASE WHEN b.story_id IS NOT NULL THEN 1 ELSE 0 END AS is_bookmarked
       FROM articles a
       LEFT JOIN bookmarks b ON b.story_id = a.story_id`
    );

    const idSet = storyIds ? new Set(storyIds) : null;
    const targets = allRows.filter((row) => {
      if (idSet && !idSet.has(row.story_id)) return false;
      if (preserveBookmarks && row.is_bookmarked === 1) return false;
      return true;
    });

    if (targets.length === 0) return 0;

    await db.withTransactionAsync(async (tx) => {
      for (const row of targets) {
        await tx.runAsync(`DELETE FROM fts_articles WHERE rowid = ?`, [row.story_id]);
        await tx.runAsync(`DELETE FROM articles WHERE story_id = ?`, [row.story_id]);
      }
    });

    if (fileStorage) {
      for (const row of targets) {
        if (row.extracted_html_path) {
          await fileStorage.deleteFile(row.extracted_html_path).catch(() => {});
        }
        if (row.raw_html_path) {
          await fileStorage.deleteFile(row.raw_html_path).catch(() => {});
        }
        if (row.hero_image_path) {
          await fileStorage.deleteFile(row.hero_image_path).catch(() => {});
        }
        await fileStorage.deleteFile(`pdfs/${row.story_id}.pdf`).catch(() => {});
        await fileStorage.deleteDir(`images/${row.story_id}`).catch(() => {});
      }
    }

    emitDbChange(['articles']);
    return targets.length;
  },

  async clearImages(
    preserveBookmarks = true,
    fileStorage?: FileStorageAdapter,
    db: DbExecutor = getDb()
  ): Promise<number> {
    const rows = await db.getAllAsync<{
      story_id: number;
      hero_image_path: string | null;
      image_bytes_size: number;
      is_bookmarked: number;
    }>(
      `SELECT a.story_id, a.hero_image_path, a.image_bytes_size,
              CASE WHEN b.story_id IS NOT NULL THEN 1 ELSE 0 END AS is_bookmarked
       FROM articles a
       LEFT JOIN bookmarks b ON b.story_id = a.story_id
       WHERE a.image_bytes_size > 0 OR a.hero_image_path IS NOT NULL`
    );

    const targets = rows.filter((r) => !(preserveBookmarks && r.is_bookmarked === 1));
    if (targets.length === 0) return 0;

    await db.withTransactionAsync(async (tx) => {
      for (const row of targets) {
        await tx.runAsync(
          `UPDATE articles SET hero_image_path = NULL, image_bytes_size = 0 WHERE story_id = ?`,
          [row.story_id]
        );
      }
    });

    if (fileStorage) {
      for (const row of targets) {
        await fileStorage.deleteDir(`images/${row.story_id}`).catch(() => {});
      }
    }

    emitDbChange(['articles']);
    return targets.length;
  },
};
