import { htmlToPlainText } from '../../utils/htmlParser';
import { getDb } from '../client';
import { emitDbChange } from '../eventBus';
import type { DbExecutor, OutboxInput, OutboxItemRecord } from '../types';

const PERMANENT_RETRY_SENTINEL = 9_999_999_999_999;
const MAX_TRANSIENT_ATTEMPTS = 5;

export const outboxRepo = {
  async enqueue(
    item: OutboxInput,
    db: DbExecutor = getDb()
  ): Promise<{ id: number; deduplicated: boolean }> {
    const now = item.created_at ?? Date.now();
    let resultId = 0;
    let deduplicated = false;

    await db.withTransactionAsync(async (tx) => {
      if (item.action_type === 'VOTE') {
        const existing = await tx.getFirstAsync<{ id: number }>(
          `SELECT id FROM outbox_queue
           WHERE action_type = 'VOTE'
             AND target_id = ?
             AND status IN ('pending', 'processing')`,
          [item.target_id]
        );
        if (existing) {
          resultId = existing.id;
          deduplicated = true;
          return;
        }
      }

      const res = await tx.runAsync(
        `INSERT INTO outbox_queue (
           action_type, target_id, story_id, temp_comment_id, payload_json,
           status, attempts, last_error, next_retry_at, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, 'pending', 0, NULL, 0, ?, ?)`,
        [
          item.action_type,
          item.target_id,
          item.story_id,
          item.temp_comment_id ?? null,
          item.payload_json,
          now,
          now,
        ]
      );
      resultId = res.lastInsertRowId;
    });

    emitDbChange(['outbox_queue'], item.story_id);
    return { id: resultId, deduplicated };
  },

  async listAll(db: DbExecutor = getDb()): Promise<OutboxItemRecord[]> {
    return await db.getAllAsync<OutboxItemRecord>(
      `SELECT * FROM outbox_queue ORDER BY created_at ASC, id ASC`
    );
  },

  async listReadyToFlush(
    now: number = Date.now(),
    db: DbExecutor = getDb()
  ): Promise<OutboxItemRecord[]> {
    return await db.getAllAsync<OutboxItemRecord>(
      `SELECT * FROM outbox_queue
       WHERE status = 'pending'
          OR (status = 'failed' AND attempts < ? AND next_retry_at <= ?)
       ORDER BY created_at ASC, id ASC`,
      [MAX_TRANSIENT_ATTEMPTS, now]
    );
  },

  async getById(id: number, db: DbExecutor = getDb()): Promise<OutboxItemRecord | null> {
    return await db.getFirstAsync<OutboxItemRecord>(
      `SELECT * FROM outbox_queue WHERE id = ?`,
      [id]
    );
  },

  async markProcessing(id: number, db: DbExecutor = getDb()): Promise<void> {
    await db.runAsync(
      `UPDATE outbox_queue SET status = 'processing', updated_at = ? WHERE id = ?`,
      [Date.now(), id]
    );
    emitDbChange(['outbox_queue']);
  },

  async markSynced(id: number, db: DbExecutor = getDb()): Promise<void> {
    await db.runAsync(
      `UPDATE outbox_queue SET status = 'synced', last_error = NULL, updated_at = ? WHERE id = ?`,
      [Date.now(), id]
    );
    emitDbChange(['outbox_queue']);
  },

  async markFailed(
    id: number,
    error: string,
    nextRetryAt: number,
    permanent: boolean,
    db: DbExecutor = getDb()
  ): Promise<void> {
    const effectiveRetryAt = permanent ? PERMANENT_RETRY_SENTINEL : nextRetryAt;
    await db.runAsync(
      `UPDATE outbox_queue
       SET status = 'failed',
           attempts = CASE WHEN ? = 1 THEN ? ELSE attempts + 1 END,
           last_error = ?,
           next_retry_at = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        permanent ? 1 : 0,
        MAX_TRANSIENT_ATTEMPTS,
        error,
        effectiveRetryAt,
        Date.now(),
        id,
      ]
    );
    emitDbChange(['outbox_queue']);
  },

  async resetForRetry(id: number, db: DbExecutor = getDb()): Promise<void> {
    await db.runAsync(
      `UPDATE outbox_queue
       SET status = 'pending',
           attempts = 0,
           next_retry_at = 0,
           last_error = NULL,
           updated_at = ?
       WHERE id = ? AND status = 'failed'`,
      [Date.now(), id]
    );
    emitDbChange(['outbox_queue']);
  },

  async updateCommentText(
    id: number,
    text: string,
    db: DbExecutor = getDb()
  ): Promise<boolean> {
    let storyId: number | undefined;
    let updated = false;

    await db.withTransactionAsync(async (tx) => {
      const item = await tx.getFirstAsync<OutboxItemRecord>(
        `SELECT * FROM outbox_queue WHERE id = ?`,
        [id]
      );
      if (
        !item ||
        item.action_type !== 'COMMENT' ||
        (item.status !== 'pending' && item.status !== 'failed')
      ) {
        return;
      }

      const res = await tx.runAsync(
        `UPDATE outbox_queue
         SET payload_json = ?,
             status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
             attempts = CASE WHEN status = 'failed' THEN 0 ELSE attempts END,
             next_retry_at = 0,
             last_error = NULL,
             updated_at = ?
         WHERE id = ? AND status IN ('pending', 'failed')`,
        [JSON.stringify({ text }), Date.now(), id]
      );
      if (res.changes === 0) return;

      updated = true;
      storyId = item.story_id;

      if (item.temp_comment_id !== null) {
        const plainText = htmlToPlainText(text);
        const existing = await tx.getFirstAsync<{ author: string | null }>(
          `SELECT author FROM comments WHERE id = ? AND is_pending = 1`,
          [item.temp_comment_id]
        );
        if (existing) {
          await tx.runAsync(
            `UPDATE comments SET text = ?, plain_text = ? WHERE id = ? AND is_pending = 1`,
            [text, plainText, item.temp_comment_id]
          );
          await tx.runAsync(`DELETE FROM fts_comments WHERE rowid = ?`, [item.temp_comment_id]);
          if (plainText.trim().length > 0) {
            await tx.runAsync(
              `INSERT INTO fts_comments (rowid, story_id, author, plain_text)
               VALUES (?, ?, ?, ?)`,
              [item.temp_comment_id, item.story_id, existing.author ?? '', plainText]
            );
          }
        }
      }
    });

    if (updated) {
      emitDbChange(['outbox_queue', 'comments'], storyId);
    }
    return updated;
  },

  async deleteItem(id: number, db: DbExecutor = getDb()): Promise<boolean> {
    let storyId: number | undefined;
    let deleted = false;

    await db.withTransactionAsync(async (tx) => {
      const item = await tx.getFirstAsync<OutboxItemRecord>(
        `SELECT * FROM outbox_queue WHERE id = ?`,
        [id]
      );
      if (!item || (item.status !== 'pending' && item.status !== 'failed')) {
        return;
      }

      const res = await tx.runAsync(
        `DELETE FROM outbox_queue WHERE id = ? AND status IN ('pending', 'failed')`,
        [id]
      );
      if (res.changes === 0) return;

      deleted = true;
      storyId = item.story_id;

      if (item.temp_comment_id !== null) {
        await tx.runAsync(`DELETE FROM fts_comments WHERE rowid = ?`, [item.temp_comment_id]);
        await tx.runAsync(
          `DELETE FROM comments WHERE id = ? AND is_pending = 1`,
          [item.temp_comment_id]
        );
      }
    });

    if (deleted) {
      emitDbChange(['outbox_queue', 'comments'], storyId);
    }
    return deleted;
  },

  async clearSynced(db: DbExecutor = getDb()): Promise<number> {
    const res = await db.runAsync(`DELETE FROM outbox_queue WHERE status = 'synced'`);
    if (res.changes > 0) emitDbChange(['outbox_queue']);
    return res.changes;
  },

  async getPendingCounts(
    db: DbExecutor = getDb()
  ): Promise<{ votes: number; comments: number; failed: number }> {
    const row = await db.getFirstAsync<{
      votes: number;
      comments: number;
      failed: number;
    }>(
      `SELECT
         COALESCE(SUM(CASE WHEN action_type = 'VOTE' AND status IN ('pending', 'processing') THEN 1 ELSE 0 END), 0) AS votes,
         COALESCE(SUM(CASE WHEN action_type = 'COMMENT' AND status IN ('pending', 'processing') THEN 1 ELSE 0 END), 0) AS comments,
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
       FROM outbox_queue`
    );

    return {
      votes: row?.votes ?? 0,
      comments: row?.comments ?? 0,
      failed: row?.failed ?? 0,
    };
  },
};
