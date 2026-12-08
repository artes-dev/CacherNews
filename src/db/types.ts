export interface SqlRunResult {
  changes: number;
  lastInsertRowId: number;
}

export interface DbExecutor {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params?: unknown[]): Promise<SqlRunResult>;
  getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null>;
  getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]>;
  withTransactionAsync<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
}

export type FeedType = 'top' | 'new' | 'best' | 'ask' | 'show' | 'jobs';
export type StoryType = 'story' | 'job' | 'poll';

export interface StoryRecord {
  id: number;
  title: string;
  url: string | null;
  normalized_url: string | null;
  domain: string | null;
  text: string | null;
  author: string;
  score: number;
  descendants: number;
  time: number;
  type: StoryType;
  is_read: number;
  is_upvoted: number;
  comments_cached: number;
  comments_fetched_at: number | null;
  last_synced_descendants: number;
  updated_at: number;
}

export interface StoryWithStatus extends StoryRecord {
  rank?: number | null;
  is_bookmarked: number;
  article_status: ArticleStatus | null;
  article_error: string | null;
  article_content_type: ArticleContentType | null;
  article_read_time: number | null;
}

export interface StoryInput {
  id: number;
  title: string;
  url?: string | null;
  normalized_url?: string | null;
  domain?: string | null;
  text?: string | null;
  author: string;
  score?: number;
  descendants?: number;
  time: number;
  type?: StoryType;
  updated_at?: number;
}

export interface CommentRecord {
  id: number;
  story_id: number;
  parent_id: number;
  author: string | null;
  text: string | null;
  plain_text: string;
  time: number;
  depth: number;
  position: number;
  is_dead: number;
  is_deleted: number;
  is_upvoted: number;
  is_pending: number;
  outbox_id: number | null;
}

export interface CommentInput {
  id: number;
  story_id: number;
  parent_id: number;
  author: string | null;
  text: string | null;
  plain_text?: string;
  time: number;
  depth: number;
  position: number;
  is_dead?: number;
  is_deleted?: number;
  is_upvoted?: number;
  is_pending?: number;
  outbox_id?: number | null;
}

export type ArticleStatus = 'pending' | 'cached' | 'failed' | 'unsupported';
export type ArticleContentType = 'html' | 'pdf' | 'github' | 'arxiv' | 'video' | 'other';

export interface ArticleRecord {
  story_id: number;
  url: string;
  final_url: string | null;
  status: ArticleStatus;
  content_type: ArticleContentType;
  title: string | null;
  byline: string | null;
  excerpt: string | null;
  hero_image_path: string | null;
  extracted_html_path: string | null;
  raw_html_path: string | null;
  plain_text: string;
  word_count: number;
  read_time_minutes: number;
  bytes_size: number;
  image_bytes_size: number;
  error_message: string | null;
  http_status: number | null;
  fetched_at: number;
}

export interface ArticleInput {
  story_id: number;
  url: string;
  final_url?: string | null;
  status: ArticleStatus;
  content_type?: ArticleContentType;
  title?: string | null;
  byline?: string | null;
  excerpt?: string | null;
  hero_image_path?: string | null;
  extracted_html_path?: string | null;
  raw_html_path?: string | null;
  plain_text?: string;
  word_count?: number;
  read_time_minutes?: number;
  bytes_size?: number;
  image_bytes_size?: number;
  error_message?: string | null;
  http_status?: number | null;
  fetched_at?: number;
}

export type OutboxActionType = 'VOTE' | 'COMMENT';
export type OutboxStatus = 'pending' | 'processing' | 'failed' | 'synced';

export interface OutboxItemRecord {
  id: number;
  action_type: OutboxActionType;
  target_id: number;
  story_id: number;
  temp_comment_id: number | null;
  payload_json: string;
  status: OutboxStatus;
  attempts: number;
  last_error: string | null;
  next_retry_at: number;
  created_at: number;
  updated_at: number;
}

export interface OutboxInput {
  action_type: OutboxActionType;
  target_id: number;
  story_id: number;
  temp_comment_id?: number | null;
  payload_json: string;
  created_at?: number;
}

export type SyncJobMode = 'rolling' | 'flight';
export type SyncJobStatus = 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';
export type SyncJobStage = 'stories' | 'comments' | 'websites' | 'done';

export interface SyncJobRecord {
  id: string;
  mode: SyncJobMode;
  target_count: number;
  feed_types_json: string;
  status: SyncJobStatus;
  stage: SyncJobStage;
  total_stories: number;
  completed_stories: number;
  total_articles: number;
  completed_articles: number;
  failed_articles: number;
  skipped_articles: number;
  bytes_downloaded: number;
  started_at: number;
  updated_at: number;
  finished_at: number | null;
}

export interface SyncJobInput {
  id: string;
  mode: SyncJobMode;
  target_count: number;
  feed_types_json: string;
  status?: SyncJobStatus;
  stage?: SyncJobStage;
  total_stories?: number;
  total_articles?: number;
  started_at?: number;
}

export interface SyncJobItemRecord {
  job_id: string;
  story_id: number;
  url: string | null;
  phase1_status: 'pending' | 'done' | 'failed';
  phase2_status: 'pending' | 'done' | 'failed' | 'skipped';
  error_message: string | null;
  attempts: number;
  updated_at: number;
}

export type SyncLogLevel = 'info' | 'warn' | 'error';

export interface SyncLogRecord {
  id: number;
  job_id: string | null;
  level: SyncLogLevel;
  story_id: number | null;
  url: string | null;
  message: string;
  created_at: number;
}

export interface UserSubmissionSummary {
  id: number;
  title: string;
  type: string;
  time: number;
  score: number;
}

export interface UserRecord {
  id: string;
  karma: number;
  created: number;
  about: string | null;
  submitted_json: string;
  fetched_at: number;
}

export interface UserInput {
  id: string;
  karma: number;
  created: number;
  about?: string | null;
  submitted?: UserSubmissionSummary[];
  submitted_json?: string;
  fetched_at?: number;
}

export interface OfflineSearchResult {
  source: 'story' | 'comment' | 'article';
  id: number;
  story_id: number;
  title: string;
  author: string;
  domain: string | null;
  snippet: string;
  rank: number;
  time: number;
}

export interface StorageStats {
  storyCount: number;
  commentCount: number;
  cachedArticleCount: number;
  failedArticleCount: number;
  articleBytes: number;
  imageBytes: number;
  totalBytes: number;
}
