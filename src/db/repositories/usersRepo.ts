import { getDb } from '../client';
import { emitDbChange } from '../eventBus';
import type { DbExecutor, UserInput, UserRecord } from '../types';

export const usersRepo = {
  async upsertUser(user: UserInput, db: DbExecutor = getDb()): Promise<void> {
    const submittedJson =
      user.submitted_json ?? (user.submitted ? JSON.stringify(user.submitted) : '[]');
    const fetchedAt = user.fetched_at ?? Date.now();

    await db.runAsync(
      `INSERT INTO users (id, karma, created, about, submitted_json, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         karma = excluded.karma,
         created = excluded.created,
         about = excluded.about,
         submitted_json = excluded.submitted_json,
         fetched_at = excluded.fetched_at`,
      [user.id, user.karma, user.created, user.about ?? null, submittedJson, fetchedAt]
    );
    emitDbChange(['users']);
  },

  async getUserById(id: string, db: DbExecutor = getDb()): Promise<UserRecord | null> {
    return await db.getFirstAsync<UserRecord>(`SELECT * FROM users WHERE id = ?`, [id]);
  },
};
