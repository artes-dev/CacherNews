import { getDb } from '../client';
import { emitDbChange } from '../eventBus';
import type {
  DbExecutor,
  SyncJobInput,
  SyncJobItemRecord,
  SyncJobMode,
  SyncJobRecord,
  SyncJobStatus,
  SyncLogLevel,
  SyncLogRecord,
} from '../types';

export const syncJobsRepo = {
  async createJob(job: SyncJobInput, db: DbExecutor = getDb()): Promise<SyncJobRecord> {
    const now = job.started_at ?? Date.now();
    const record: SyncJobRecord = {
      id: job.id,
      mode: job.mode,
      target_count: job.target_count,
      feed_types_json: job.feed_types_json,
      status: job.status ?? 'running',
      stage: job.stage ?? 'stories',
      total_stories: job.total_stories ?? 0,
      completed_stories: 0,
      total_articles: job.total_articles ?? 0,
      completed_articles: 0,
      failed_articles: 0,
      skipped_articles: 0,
      bytes_downloaded: 0,
      started_at: now,
      updated_at: now,
      finished_at: null,
    };

    await db.runAsync(
      `INSERT INTO sync_jobs (
         id, mode, target_count, feed_types_json, status, stage,
         total_stories, completed_stories, total_articles, completed_articles,
         failed_articles, skipped_articles, bytes_downloaded,
         started_at, updated_at, finished_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [
        record.id,
        record.mode,
        record.target_count,
        record.feed_types_json,
        record.status,
        record.stage,
        record.total_stories,
        record.completed_stories,
        record.total_articles,
        record.completed_articles,
        record.failed_articles,
        record.skipped_articles,
        record.bytes_downloaded,
        record.started_at,
        record.updated_at,
      ]
    );

    emitDbChange(['sync_jobs']);
    return record;
  },

  async updateJobProgress(
    jobId: string,
    patch: Partial<
      Pick<
        SyncJobRecord,
        | 'stage'
        | 'total_stories'
        | 'completed_stories'
        | 'total_articles'
        | 'completed_articles'
        | 'failed_articles'
        | 'skipped_articles'
        | 'bytes_downloaded'
      >
    >,
    db: DbExecutor = getDb()
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (patch.stage !== undefined) {
      sets.push('stage = ?');
      params.push(patch.stage);
    }
    if (patch.total_stories !== undefined) {
      sets.push('total_stories = ?');
      params.push(patch.total_stories);
    }
    if (patch.completed_stories !== undefined) {
      sets.push('completed_stories = ?');
      params.push(patch.completed_stories);
    }
    if (patch.total_articles !== undefined) {
      sets.push('total_articles = ?');
      params.push(patch.total_articles);
    }
    if (patch.completed_articles !== undefined) {
      sets.push('completed_articles = ?');
      params.push(patch.completed_articles);
    }
    if (patch.failed_articles !== undefined) {
      sets.push('failed_articles = ?');
      params.push(patch.failed_articles);
    }
    if (patch.skipped_articles !== undefined) {
      sets.push('skipped_articles = ?');
      params.push(patch.skipped_articles);
    }
    if (patch.bytes_downloaded !== undefined) {
      sets.push('bytes_downloaded = ?');
      params.push(patch.bytes_downloaded);
    }

    if (sets.length === 0) return;

    sets.push('updated_at = ?');
    params.push(Date.now());
    params.push(jobId);

    await db.runAsync(
      `UPDATE sync_jobs SET ${sets.join(', ')} WHERE id = ?`,
      params
    );
    emitDbChange(['sync_jobs']);
  },

  async setJobStatus(
    jobId: string,
    status: SyncJobStatus,
    finishedAt?: number | null,
    db: DbExecutor = getDb()
  ): Promise<void> {
    const now = Date.now();
    const resolvedFinished =
      finishedAt !== undefined
        ? finishedAt
        : status === 'completed' || status === 'cancelled' || status === 'failed'
          ? now
          : null;

    await db.runAsync(
      `UPDATE sync_jobs
       SET status = ?,
           stage = CASE WHEN ? = 'completed' THEN 'done' ELSE stage END,
           updated_at = ?,
           finished_at = ?
       WHERE id = ?`,
      [status, status, now, resolvedFinished, jobId]
    );
    emitDbChange(['sync_jobs']);
  },

  async getJobById(jobId: string, db: DbExecutor = getDb()): Promise<SyncJobRecord | null> {
    return await db.getFirstAsync<SyncJobRecord>(
      `SELECT * FROM sync_jobs WHERE id = ?`,
      [jobId]
    );
  },

  async getActiveOrLatestJob(
    mode?: SyncJobMode,
    db: DbExecutor = getDb()
  ): Promise<SyncJobRecord | null> {
    const modeClause = mode ? `WHERE mode = ?` : '';
    const params = mode ? [mode] : [];
    return await db.getFirstAsync<SyncJobRecord>(
      `SELECT * FROM sync_jobs
       ${modeClause}
       ORDER BY
         CASE WHEN status IN ('running', 'paused') THEN 0 ELSE 1 END,
         started_at DESC
       LIMIT 1`,
      params
    );
  },

  async upsertJobItems(
    jobId: string,
    items: {
      story_id: number;
      url: string | null;
      phase1_status?: 'pending' | 'done' | 'failed';
      phase2_status?: 'pending' | 'done' | 'failed' | 'skipped';
    }[],
    db: DbExecutor = getDb()
  ): Promise<void> {
    if (items.length === 0) return;
    const now = Date.now();

    await db.withTransactionAsync(async (tx) => {
      for (const item of items) {
        const p1 = item.phase1_status ?? 'pending';
        const p2 = item.phase2_status ?? (item.url ? 'pending' : 'skipped');
        await tx.runAsync(
          `INSERT INTO sync_job_items (
             job_id, story_id, url, phase1_status, phase2_status, error_message, attempts, updated_at
           )
           VALUES (?, ?, ?, ?, ?, NULL, 0, ?)
           ON CONFLICT(job_id, story_id) DO UPDATE SET
             url = excluded.url,
             updated_at = excluded.updated_at`,
          [jobId, item.story_id, item.url, p1, p2, now]
        );
      }
    });
    emitDbChange(['sync_jobs']);
  },

  async getPendingPhase1Items(
    jobId: string,
    db: DbExecutor = getDb()
  ): Promise<SyncJobItemRecord[]> {
    return await db.getAllAsync<SyncJobItemRecord>(
      `SELECT * FROM sync_job_items
       WHERE job_id = ? AND phase1_status = 'pending'
       ORDER BY story_id ASC`,
      [jobId]
    );
  },

  async getPendingPhase2Items(
    jobId: string,
    db: DbExecutor = getDb()
  ): Promise<SyncJobItemRecord[]> {
    return await db.getAllAsync<SyncJobItemRecord>(
      `SELECT * FROM sync_job_items
       WHERE job_id = ? AND phase2_status = 'pending'
       ORDER BY story_id ASC`,
      [jobId]
    );
  },

  async markItemPhase1(
    jobId: string,
    storyId: number,
    status: 'done' | 'failed',
    errorMessage: string | null = null,
    db: DbExecutor = getDb()
  ): Promise<void> {
    await db.runAsync(
      `UPDATE sync_job_items
       SET phase1_status = ?,
           error_message = ?,
           attempts = attempts + 1,
           updated_at = ?
       WHERE job_id = ? AND story_id = ?`,
      [status, errorMessage, Date.now(), jobId, storyId]
    );
  },

  async markItemPhase2(
    jobId: string,
    storyId: number,
    status: 'done' | 'failed' | 'skipped',
    errorMessage: string | null = null,
    db: DbExecutor = getDb()
  ): Promise<void> {
    await db.runAsync(
      `UPDATE sync_job_items
       SET phase2_status = ?,
           error_message = ?,
           attempts = attempts + 1,
           updated_at = ?
       WHERE job_id = ? AND story_id = ?`,
      [status, errorMessage, Date.now(), jobId, storyId]
    );
  },

  async resetFailedPhase2(jobId: string, db: DbExecutor = getDb()): Promise<number> {
    const res = await db.runAsync(
      `UPDATE sync_job_items
       SET phase2_status = 'pending',
           error_message = NULL,
           updated_at = ?
       WHERE job_id = ? AND phase2_status = 'failed'`,
      [Date.now(), jobId]
    );
    emitDbChange(['sync_jobs']);
    return res.changes;
  },

  async addLog(
    entry: {
      job_id?: string | null;
      level: SyncLogLevel;
      story_id?: number | null;
      url?: string | null;
      message: string;
    },
    db: DbExecutor = getDb()
  ): Promise<void> {
    await db.runAsync(
      `INSERT INTO sync_logs (job_id, level, story_id, url, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        entry.job_id ?? null,
        entry.level,
        entry.story_id ?? null,
        entry.url ?? null,
        entry.message,
        Date.now(),
      ]
    );
  },

  async getRecentLogs(limit = 100, db: DbExecutor = getDb()): Promise<SyncLogRecord[]> {
    return await db.getAllAsync<SyncLogRecord>(
      `SELECT * FROM sync_logs ORDER BY created_at DESC, id DESC LIMIT ?`,
      [limit]
    );
  },
};
