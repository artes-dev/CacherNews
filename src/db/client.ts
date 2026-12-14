import * as SQLite from 'expo-sqlite';
import type { SQLiteBindParams, SQLiteDatabase } from 'expo-sqlite';
import { applyStartupPragmas, runCrashRecovery, runMigrations } from './migrations';
import type { DbExecutor, SqlRunResult } from './types';

export class FifoMutex {
  private tail: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.tail;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

function normalizeSqlParams(params?: unknown[]): SQLiteBindParams {
  if (!params || params.length === 0) return [];
  return params.map((v) => {
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return v as string | number | null | Uint8Array;
  });
}

function wrapExpoTxn(txn: SQLiteDatabase): DbExecutor {
  const executor: DbExecutor = {
    async execAsync(sql: string): Promise<void> {
      await txn.execAsync(sql);
    },
    async runAsync(sql: string, params?: unknown[]): Promise<SqlRunResult> {
      const res = await txn.runAsync(sql, normalizeSqlParams(params));
      return {
        changes: res.changes,
        lastInsertRowId: res.lastInsertRowId,
      };
    },
    async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
      return await txn.getFirstAsync<T>(sql, normalizeSqlParams(params));
    },
    async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
      return await txn.getAllAsync<T>(sql, normalizeSqlParams(params));
    },
    async withTransactionAsync<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      return await fn(executor);
    },
  };
  return executor;
}

export class ExpoSqliteExecutor implements DbExecutor {
  private readonly mutex = new FifoMutex();
  private readonly db: SQLiteDatabase;

  constructor(db: SQLiteDatabase) {
    this.db = db;
  }

  async execAsync(sql: string): Promise<void> {
    await this.mutex.runExclusive(async () => {
      await this.db.execAsync(sql);
    });
  }

  async runAsync(sql: string, params?: unknown[]): Promise<SqlRunResult> {
    return await this.mutex.runExclusive(async () => {
      const res = await this.db.runAsync(sql, normalizeSqlParams(params));
      return {
        changes: res.changes,
        lastInsertRowId: res.lastInsertRowId,
      };
    });
  }

  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    return await this.db.getFirstAsync<T>(sql, normalizeSqlParams(params));
  }

  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return await this.db.getAllAsync<T>(sql, normalizeSqlParams(params));
  }

  async withTransactionAsync<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return await this.mutex.runExclusive(async () => {
      let result!: T;
      await this.db.withExclusiveTransactionAsync(async (txn) => {
        result = await fn(wrapExpoTxn(txn));
      });
      return result;
    });
  }

  async closeAsync(): Promise<void> {
    await this.db.closeAsync();
  }
}

let activeExecutor: DbExecutor | null = null;
let activeRawDb: SQLiteDatabase | null = null;
let initPromise: Promise<DbExecutor> | null = null;

export function setDbExecutor(executor: DbExecutor | null): void {
  activeExecutor = executor;
  activeRawDb = null;
  initPromise = null;
}

export function isDbInitialized(): boolean {
  return activeExecutor !== null;
}

export function getDb(): DbExecutor {
  if (!activeExecutor) {
    throw new Error('Database not initialized. Call initDb() first.');
  }
  return activeExecutor;
}

export async function initDbWithExecutor(executor: DbExecutor): Promise<DbExecutor> {
  activeExecutor = executor;
  await applyStartupPragmas(executor);
  await runMigrations(executor);
  await runCrashRecovery(executor);
  return executor;
}

export async function initDb(dbName = 'cachernews.db'): Promise<DbExecutor> {
  if (initPromise) {
    return await initPromise;
  }

  initPromise = (async () => {
    if (activeExecutor) {
      return await initDbWithExecutor(activeExecutor);
    }
    const rawDb = await SQLite.openDatabaseAsync(dbName);
    activeRawDb = rawDb;
    const executor = new ExpoSqliteExecutor(rawDb);
    return await initDbWithExecutor(executor);
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

export async function closeDb(): Promise<void> {
  initPromise = null;
  if (activeRawDb) {
    try {
      await activeRawDb.closeAsync();
    } finally {
      activeRawDb = null;
      activeExecutor = null;
    }
    return;
  }
  if (activeExecutor && 'close' in activeExecutor && typeof (activeExecutor as { close?: unknown }).close === 'function') {
    (activeExecutor as { close: () => void }).close();
  }
  activeExecutor = null;
}
