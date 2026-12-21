import type { DbExecutor } from './types';

export const CURRENT_SCHEMA_VERSION = 2;

const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS kv_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  normalized_url TEXT,
  domain TEXT,
  text TEXT,
  author TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  descendants INTEGER NOT NULL DEFAULT 0,
  time INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'story',
  is_read INTEGER NOT NULL DEFAULT 0,
  is_upvoted INTEGER NOT NULL DEFAULT 0,
  comments_cached INTEGER NOT NULL DEFAULT 0,
  comments_fetched_at INTEGER,
  last_synced_descendants INTEGER NOT NULL DEFAULT -1,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stories_time ON stories(time DESC);
CREATE INDEX IF NOT EXISTS idx_stories_comments_fetched ON stories(comments_fetched_at);

CREATE TABLE IF NOT EXISTS feed_items (
  feed_type TEXT NOT NULL,
  story_id INTEGER NOT NULL,
  rank INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (feed_type, story_id),
  FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_feed_items_rank ON feed_items(feed_type, rank ASC);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY NOT NULL,
  story_id INTEGER NOT NULL,
  parent_id INTEGER NOT NULL,
  author TEXT,
  text TEXT,
  plain_text TEXT NOT NULL DEFAULT '',
  time INTEGER NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  is_dead INTEGER NOT NULL DEFAULT 0,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  is_upvoted INTEGER NOT NULL DEFAULT 0,
  is_pending INTEGER NOT NULL DEFAULT 0,
  outbox_id INTEGER,
  FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_comments_story_pos ON comments(story_id, position ASC);
CREATE INDEX IF NOT EXISTS idx_comments_outbox ON comments(outbox_id);

CREATE TABLE IF NOT EXISTS articles (
  story_id INTEGER PRIMARY KEY NOT NULL,
  url TEXT NOT NULL,
  final_url TEXT,
  status TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'html',
  title TEXT,
  byline TEXT,
  excerpt TEXT,
  hero_image_path TEXT,
  extracted_html_path TEXT,
  raw_html_path TEXT,
  plain_text TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0,
  read_time_minutes INTEGER NOT NULL DEFAULT 0,
  bytes_size INTEGER NOT NULL DEFAULT 0,
  image_bytes_size INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  http_status INTEGER,
  fetched_at INTEGER NOT NULL,
  FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_articles_status ON articles(status);

CREATE TABLE IF NOT EXISTS bookmarks (
  story_id INTEGER PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS hidden_stories (
  story_id INTEGER PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  karma INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0,
  about TEXT,
  submitted_json TEXT NOT NULL DEFAULT '[]',
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_type TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  story_id INTEGER NOT NULL,
  temp_comment_id INTEGER,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_retry_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_status_created ON outbox_queue(status, created_at ASC);

CREATE TABLE IF NOT EXISTS sync_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  mode TEXT NOT NULL,
  target_count INTEGER NOT NULL,
  feed_types_json TEXT NOT NULL,
  status TEXT NOT NULL,
  stage TEXT NOT NULL,
  total_stories INTEGER NOT NULL DEFAULT 0,
  completed_stories INTEGER NOT NULL DEFAULT 0,
  total_articles INTEGER NOT NULL DEFAULT 0,
  completed_articles INTEGER NOT NULL DEFAULT 0,
  failed_articles INTEGER NOT NULL DEFAULT 0,
  skipped_articles INTEGER NOT NULL DEFAULT 0,
  bytes_downloaded INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE IF NOT EXISTS sync_job_items (
  job_id TEXT NOT NULL,
  story_id INTEGER NOT NULL,
  url TEXT,
  phase1_status TEXT NOT NULL DEFAULT 'pending',
  phase2_status TEXT NOT NULL DEFAULT 'pending',
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, story_id),
  FOREIGN KEY (job_id) REFERENCES sync_jobs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sync_job_items_status ON sync_job_items(job_id, phase1_status, phase2_status);

CREATE TABLE IF NOT EXISTS sync_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT,
  level TEXT NOT NULL,
  story_id INTEGER,
  url TEXT,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_logs_created ON sync_logs(created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS fts_stories USING fts5(
  title,
  domain,
  author,
  text,
  tokenize = 'porter unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS fts_comments USING fts5(
  story_id UNINDEXED,
  author,
  plain_text,
  tokenize = 'porter unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS fts_articles USING fts5(
  title,
  url,
  plain_text,
  tokenize = 'porter unicode61'
);
`;

export async function applyStartupPragmas(db: DbExecutor): Promise<void> {
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA temp_store = MEMORY;
    PRAGMA busy_timeout = 5000;
  `);
}

export async function runMigrations(db: DbExecutor): Promise<void> {
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS kv_meta (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM kv_meta WHERE key = 'schema_version'`
  );
  const currentVersion = row ? Number.parseInt(row.value, 10) || 0 : 0;

  if (currentVersion < 1) {
    await db.withTransactionAsync(async (tx) => {
      await tx.execAsync(SCHEMA_V1_SQL);
      const now = Date.now();
      await tx.runAsync(
        `INSERT INTO kv_meta (key, value, updated_at)
         VALUES ('schema_version', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        ['1', now]
      );
    });
  }

  if (currentVersion < 2) {
    // Older Expo exclusive transactions didn't inherit foreign_keys=ON.
    // Files were pruned, but their article rows still consumed the cache budget.
    await db.withTransactionAsync(async (tx) => {
      await tx.execAsync(`
        DELETE FROM fts_articles WHERE rowid IN (
          SELECT story_id FROM articles WHERE story_id NOT IN (SELECT id FROM stories)
        );
        DELETE FROM fts_comments WHERE rowid IN (
          SELECT id FROM comments WHERE story_id NOT IN (SELECT id FROM stories)
        );
        DELETE FROM articles WHERE story_id NOT IN (SELECT id FROM stories);
        DELETE FROM comments WHERE story_id NOT IN (SELECT id FROM stories);
        DELETE FROM feed_items WHERE story_id NOT IN (SELECT id FROM stories);
      `);
      await tx.runAsync(
        `UPDATE kv_meta SET value = '2', updated_at = ? WHERE key = 'schema_version'`,
        [Date.now()]
      );
    });
  }
}

export async function runCrashRecovery(db: DbExecutor, now: number = Date.now()): Promise<void> {
  await db.withTransactionAsync(async (tx) => {
    await tx.runAsync(
      `UPDATE sync_jobs SET status = 'paused', updated_at = ? WHERE status = 'running'`,
      [now]
    );
    await tx.runAsync(
      `UPDATE outbox_queue SET status = 'pending', updated_at = ? WHERE status = 'processing'`,
      [now]
    );
  });
}
