import { getDb } from '../client';
import { emitDbChange } from '../eventBus';
import type { DbExecutor } from '../types';

export const metaRepo = {
  async get(key: string, db: DbExecutor = getDb()): Promise<string | null> {
    const row = await db.getFirstAsync<{ value: string }>(
      `SELECT value FROM kv_meta WHERE key = ?`,
      [key]
    );
    return row?.value ?? null;
  },

  async set(key: string, value: string, db: DbExecutor = getDb()): Promise<void> {
    const now = Date.now();
    await db.runAsync(
      `INSERT INTO kv_meta (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, now]
    );
    emitDbChange(['meta']);
  },

  async delete(key: string, db: DbExecutor = getDb()): Promise<void> {
    await db.runAsync(`DELETE FROM kv_meta WHERE key = ?`, [key]);
    emitDbChange(['meta']);
  },

  async getNumber(key: string, fallback: number, db: DbExecutor = getDb()): Promise<number> {
    const raw = await metaRepo.get(key, db);
    if (raw === null) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  },

  async getJson<T>(key: string, fallback: T, db: DbExecutor = getDb()): Promise<T> {
    const raw = await metaRepo.get(key, db);
    if (raw === null) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  },

  async setJson(key: string, value: unknown, db: DbExecutor = getDb()): Promise<void> {
    await metaRepo.set(key, JSON.stringify(value), db);
  },
};
