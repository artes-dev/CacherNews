import { DatabaseSync } from 'node:sqlite';
import { FifoMutex } from './client';
import type { DbExecutor, SqlRunResult } from './types';

function normalizeNodeParams(params?: unknown[]): unknown[] {
  if (!params || params.length === 0) return [];
  return params.map((v) => {
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return v;
  });
}

export class NodeSqliteAdapter implements DbExecutor {
  private readonly db: DatabaseSync;
  private readonly mutex = new FifoMutex();

  constructor(pathOrDb: string | DatabaseSync = ':memory:') {
    this.db = typeof pathOrDb === 'string' ? new DatabaseSync(pathOrDb) : pathOrDb;
  }

  private createTxnHandle(): DbExecutor {
    const txExecutor: DbExecutor = {
      execAsync: (sql: string) => this.execAsync(sql),
      runAsync: (sql: string, params?: unknown[]) => this.runAsync(sql, params),
      getFirstAsync: <T>(sql: string, params?: unknown[]) => this.getFirstAsync<T>(sql, params),
      getAllAsync: <T>(sql: string, params?: unknown[]) => this.getAllAsync<T>(sql, params),
      withTransactionAsync: async <T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> => {
        return await fn(txExecutor);
      },
    };
    return txExecutor;
  }

  async execAsync(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async runAsync(sql: string, params?: unknown[]): Promise<SqlRunResult> {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...normalizeNodeParams(params));
    return {
      changes: Number(res.changes),
      lastInsertRowId: Number(res.lastInsertRowid),
    };
  }

  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...normalizeNodeParams(params));
    return (row as T | undefined) ?? null;
  }

  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...normalizeNodeParams(params));
    return rows as T[];
  }

  async withTransactionAsync<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return await this.mutex.runExclusive(async () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this.createTxnHandle());
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // Ignore rollback error if transaction already rolled back
        }
        throw err;
      }
    });
  }

  close(): void {
    this.db.close();
  }
}
