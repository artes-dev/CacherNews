export type DbTable =
  | 'stories'
  | 'feed_items'
  | 'comments'
  | 'articles'
  | 'outbox_queue'
  | 'sync_jobs'
  | 'bookmarks'
  | 'users'
  | 'meta';

export interface DbChangeEvent {
  tables: DbTable[];
  storyId?: number;
}

export type DbChangeListener = (event: DbChangeEvent) => void;

const listeners = new Set<{
  tables: Set<DbTable>;
  listener: DbChangeListener;
}>();

export function emitDbChange(tables: DbTable[], storyId?: number): void {
  const event: DbChangeEvent = storyId !== undefined ? { tables, storyId } : { tables };
  for (const entry of listeners) {
    if (tables.some((t) => entry.tables.has(t))) {
      try {
        entry.listener(event);
      } catch {
        // Isolate listener errors so one subscriber never breaks DB writes
      }
    }
  }
}

export function subscribeDb(tables: DbTable[], listener: DbChangeListener): () => void {
  const entry = {
    tables: new Set<DbTable>(tables),
    listener,
  };
  listeners.add(entry);
  return () => {
    listeners.delete(entry);
  };
}
