export const defaultDatabaseDirectory = '/mock-sqlite';

export class SQLiteDatabase {
  databasePath = '';
  async isInTransactionAsync() {
    return false;
  }
  async closeAsync() {}
  async execAsync(_sql: string) {}
  async runAsync(_sql: string, _params?: unknown[]) {
    return { changes: 0, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(_sql: string, _params?: unknown[]): Promise<T | null> {
    return null;
  }
  async getAllAsync<T>(_sql: string, _params?: unknown[]): Promise<T[]> {
    return [];
  }
  async withTransactionAsync(fn: () => Promise<void>) {
    await fn();
  }
  async withExclusiveTransactionAsync(fn: (txn: SQLiteDatabase) => Promise<void>) {
    await fn(this);
  }
}

export async function openDatabaseAsync(name: string) {
  const db = new SQLiteDatabase();
  db.databasePath = name;
  return db;
}

export function openDatabaseSync(name: string) {
  const db = new SQLiteDatabase();
  db.databasePath = name;
  return db;
}
