import { htmlToPlainText } from '../../utils/htmlParser';
import { getDb } from '../client';
import { emitDbChange } from '../eventBus';
import type { CommentInput, CommentRecord, DbExecutor } from '../types';

export const commentsRepo = {
  async replaceStoryComments(
    storyId: number,
    comments: CommentInput[],
    db: DbExecutor = getDb()
  ): Promise<void> {
    await db.withTransactionAsync(async (tx) => {
      const existing = await tx.getAllAsync<{ id: number; is_upvoted: number }>(
        `SELECT id, is_upvoted FROM comments WHERE story_id = ? AND is_pending = 0`,
        [storyId]
      );
      const upvotedIds = new Set<number>();
      for (const row of existing) {
        if (row.is_upvoted === 1) upvotedIds.add(row.id);
        await tx.runAsync(`DELETE FROM fts_comments WHERE rowid = ?`, [row.id]);
      }

      await tx.runAsync(`DELETE FROM comments WHERE story_id = ? AND is_pending = 0`, [storyId]);

      for (const comment of comments) {
        const plainText = comment.plain_text ?? htmlToPlainText(comment.text ?? '');
        const isUpvoted = comment.is_upvoted ?? (upvotedIds.has(comment.id) ? 1 : 0);

        await tx.runAsync(
          `INSERT INTO comments (
             id, story_id, parent_id, author, text, plain_text,
             time, depth, position, is_dead, is_deleted, is_upvoted, is_pending, outbox_id
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
          [
            comment.id,
            storyId,
            comment.parent_id,
            comment.author ?? null,
            comment.text ?? null,
            plainText,
            comment.time,
            comment.depth,
            comment.position,
            comment.is_dead ?? 0,
            comment.is_deleted ?? 0,
            isUpvoted,
          ]
        );

        if (plainText.trim().length > 0 && comment.is_deleted !== 1) {
          await tx.runAsync(`DELETE FROM fts_comments WHERE rowid = ?`, [comment.id]);
          await tx.runAsync(
            `INSERT INTO fts_comments (rowid, story_id, author, plain_text)
             VALUES (?, ?, ?, ?)`,
            [comment.id, storyId, comment.author ?? '', plainText]
          );
        }
      }
    });

    emitDbChange(['comments'], storyId);
  },

  async getCommentsForStory(storyId: number, db: DbExecutor = getDb()): Promise<CommentRecord[]> {
    return await db.getAllAsync<CommentRecord>(
      `SELECT *
       FROM comments
       WHERE story_id = ?
       ORDER BY is_pending ASC, position ASC, time ASC, id ASC`,
      [storyId]
    );
  },

  async insertOptimisticComment(
    input: {
      id: number;
      story_id: number;
      parent_id: number;
      author: string;
      text: string;
      depth: number;
      outbox_id: number;
      time?: number;
    },
    db: DbExecutor = getDb()
  ): Promise<CommentRecord> {
    const time = input.time ?? Math.floor(Date.now() / 1000);
    const plainText = htmlToPlainText(input.text);

    await db.withTransactionAsync(async (tx) => {
      await tx.runAsync(
        `INSERT INTO comments (
           id, story_id, parent_id, author, text, plain_text,
           time, depth, position, is_dead, is_deleted, is_upvoted, is_pending, outbox_id
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 1, ?)`,
        [
          input.id,
          input.story_id,
          input.parent_id,
          input.author,
          input.text,
          plainText,
          time,
          input.depth,
          input.outbox_id,
        ]
      );

      if (plainText.trim().length > 0) {
        await tx.runAsync(`DELETE FROM fts_comments WHERE rowid = ?`, [input.id]);
        await tx.runAsync(
          `INSERT INTO fts_comments (rowid, story_id, author, plain_text)
           VALUES (?, ?, ?, ?)`,
          [input.id, input.story_id, input.author, plainText]
        );
      }
    });

    emitDbChange(['comments'], input.story_id);

    return {
      id: input.id,
      story_id: input.story_id,
      parent_id: input.parent_id,
      author: input.author,
      text: input.text,
      plain_text: plainText,
      time,
      depth: input.depth,
      position: 0,
      is_dead: 0,
      is_deleted: 0,
      is_upvoted: 0,
      is_pending: 1,
      outbox_id: input.outbox_id,
    };
  },

  async updateOptimisticComment(
    tempId: number,
    text: string,
    db: DbExecutor = getDb()
  ): Promise<void> {
    const plainText = htmlToPlainText(text);
    let storyId: number | undefined;

    await db.withTransactionAsync(async (tx) => {
      const existing = await tx.getFirstAsync<{ story_id: number; author: string | null }>(
        `SELECT story_id, author FROM comments WHERE id = ? AND is_pending = 1`,
        [tempId]
      );
      if (!existing) return;
      storyId = existing.story_id;

      await tx.runAsync(
        `UPDATE comments SET text = ?, plain_text = ? WHERE id = ? AND is_pending = 1`,
        [text, plainText, tempId]
      );

      await tx.runAsync(`DELETE FROM fts_comments WHERE rowid = ?`, [tempId]);
      if (plainText.trim().length > 0) {
        await tx.runAsync(
          `INSERT INTO fts_comments (rowid, story_id, author, plain_text)
           VALUES (?, ?, ?, ?)`,
          [tempId, existing.story_id, existing.author ?? '', plainText]
        );
      }
    });

    emitDbChange(['comments'], storyId);
  },

  async deleteOptimisticComment(tempId: number, db: DbExecutor = getDb()): Promise<void> {
    let storyId: number | undefined;

    await db.withTransactionAsync(async (tx) => {
      const existing = await tx.getFirstAsync<{ story_id: number }>(
        `SELECT story_id FROM comments WHERE id = ? AND is_pending = 1`,
        [tempId]
      );
      if (!existing) return;
      storyId = existing.story_id;

      await tx.runAsync(`DELETE FROM fts_comments WHERE rowid = ?`, [tempId]);
      await tx.runAsync(`DELETE FROM comments WHERE id = ? AND is_pending = 1`, [tempId]);
    });

    emitDbChange(['comments'], storyId);
  },

  async reconcileOptimisticComment(
    tempId: number,
    serverId?: number,
    db: DbExecutor = getDb()
  ): Promise<void> {
    let storyId: number | undefined;

    await db.withTransactionAsync(async (tx) => {
      const tempRow = await tx.getFirstAsync<CommentRecord>(
        `SELECT * FROM comments WHERE id = ?`,
        [tempId]
      );
      if (!tempRow) return;
      storyId = tempRow.story_id;

      if (serverId !== undefined && serverId !== tempId) {
        const collision = await tx.getFirstAsync<{ id: number }>(
          `SELECT id FROM comments WHERE id = ?`,
          [serverId]
        );

        await tx.runAsync(`DELETE FROM fts_comments WHERE rowid = ?`, [tempId]);

        if (collision) {
          // Server comment was already synced (e.g., via rollingSync); drop the temp duplicate
          await tx.runAsync(`DELETE FROM comments WHERE id = ?`, [tempId]);
        } else {
          await tx.runAsync(
            `UPDATE comments
             SET id = ?, is_pending = 0, outbox_id = NULL
             WHERE id = ?`,
            [serverId, tempId]
          );
          if (tempRow.plain_text.trim().length > 0) {
            await tx.runAsync(`DELETE FROM fts_comments WHERE rowid = ?`, [serverId]);
            await tx.runAsync(
              `INSERT INTO fts_comments (rowid, story_id, author, plain_text)
               VALUES (?, ?, ?, ?)`,
              [serverId, tempRow.story_id, tempRow.author ?? '', tempRow.plain_text]
            );
          }
        }
      } else {
        await tx.runAsync(
          `UPDATE comments SET is_pending = 0, outbox_id = NULL WHERE id = ?`,
          [tempId]
        );
      }
    });

    emitDbChange(['comments'], storyId);
  },

  async setOptimisticUpvoted(
    commentId: number,
    upvoted: boolean,
    db: DbExecutor = getDb()
  ): Promise<void> {
    const row = await db.getFirstAsync<{ story_id: number }>(
      `SELECT story_id FROM comments WHERE id = ?`,
      [commentId]
    );
    await db.runAsync(`UPDATE comments SET is_upvoted = ? WHERE id = ?`, [
      upvoted ? 1 : 0,
      commentId,
    ]);
    emitDbChange(['comments'], row?.story_id);
  },
};
