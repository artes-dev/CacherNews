import { submitReply, submitVote } from '../api/hnWebClient';
import { HnAuthError, HnPermanentError } from '../api/types';
import { getDb } from '../db/client';
import { commentsRepo, outboxRepo, storiesRepo } from '../db/repositories';
import type { DbExecutor } from '../db/types';
import { isNetworkOnline, type FlushResult, type SyncRuntimeDeps } from './types';

export const MAX_OUTBOX_ATTEMPTS = 5;

let inFlightFlush: Promise<FlushResult> | null = null;
let needsReflush = false;
let activeFlushDeps: SyncRuntimeDeps | null = null;
let lastTempCommentId = 0;

function generateTempCommentId(): number {
  const candidate = -Date.now();
  if (candidate < lastTempCommentId) {
    lastTempCommentId = candidate;
  } else {
    lastTempCommentId -= 1;
  }
  return lastTempCommentId;
}

export function computeOutboxBackoffMs(attempts: number): number {
  const exp = Math.max(0, Math.floor(attempts));
  return Math.min(300_000, Math.pow(2, exp) * 5_000);
}

function formatSyncToast(votes: number, comments: number): string {
  const parts: string[] = [];
  if (votes > 0) {
    parts.push(`${votes} ${votes === 1 ? 'vote' : 'votes'}`);
  }
  if (comments > 0) {
    parts.push(`${comments} ${comments === 1 ? 'comment' : 'comments'}`);
  }
  return `Synced ${parts.join(' and ')}`;
}

export async function queueVote(
  storyId: number,
  targetId: number,
  deps?: SyncRuntimeDeps,
  db?: DbExecutor
): Promise<{ id: number; duplicate: boolean }> {
  const resolvedDb = db ?? deps?.db ?? getDb();
  const { id, deduplicated } = await outboxRepo.enqueue(
    {
      action_type: 'VOTE',
      target_id: targetId,
      story_id: storyId,
      payload_json: JSON.stringify({ direction: 'up' }),
    },
    resolvedDb
  );

  if (!deduplicated) {
    if (targetId === storyId) {
      await storiesRepo.setOptimisticUpvoted(storyId, true, 1, resolvedDb);
    } else {
      await commentsRepo.setOptimisticUpvoted(targetId, true, resolvedDb);
    }
  }

  if (deps) {
    const settings = deps.getSettings();
    const net = await deps.getNetworkState();
    const wifiOk = !settings.outboxWifiOnly || net.type === 'wifi';
    if (!settings.manualOfflineMode && isNetworkOnline(net) && wifiOk) {
      await flushOutbox(deps).catch(() => {});
    }
  }

  return { id, duplicate: deduplicated };
}

export async function queueComment(
  storyId: number,
  parentId: number,
  text: string,
  deps?: SyncRuntimeDeps,
  options?: { author?: string; depth?: number; db?: DbExecutor }
): Promise<number> {
  const resolvedDb = options?.db ?? deps?.db ?? getDb();
  const tempCommentId = generateTempCommentId();
  const author = options?.author ?? deps?.getUsername?.() ?? 'you';

  let depth = options?.depth;
  if (depth === undefined) {
    if (parentId === storyId) {
      depth = 0;
    } else {
      const parentRow = await resolvedDb.getFirstAsync<{ depth: number }>(
        `SELECT depth FROM comments WHERE id = ?`,
        [parentId]
      );
      depth = parentRow ? parentRow.depth + 1 : 0;
    }
  }

  const { id: outboxId } = await outboxRepo.enqueue(
    {
      action_type: 'COMMENT',
      target_id: parentId,
      story_id: storyId,
      temp_comment_id: tempCommentId,
      payload_json: JSON.stringify({ text }),
    },
    resolvedDb
  );

  await commentsRepo.insertOptimisticComment(
    {
      id: tempCommentId,
      story_id: storyId,
      parent_id: parentId,
      author,
      text,
      depth,
      outbox_id: outboxId,
    },
    resolvedDb
  );

  if (deps) {
    const settings = deps.getSettings();
    const net = await deps.getNetworkState();
    const wifiOk = !settings.outboxWifiOnly || net.type === 'wifi';
    if (!settings.manualOfflineMode && isNetworkOnline(net) && wifiOk) {
      await flushOutbox(deps).catch(() => {});
    }
  }

  return tempCommentId;
}

async function executeFlush(initialDeps: SyncRuntimeDeps): Promise<FlushResult> {
  let processed = 0;
  let syncedVotes = 0;
  let syncedComments = 0;
  let failed = 0;
  let authFailed = 0;
  const reconciled: FlushResult['reconciled'] = [];
  let skipReason: FlushResult['skipReason'] | undefined;
  let anyPassAttempted = false;

  do {
    needsReflush = false;
    const deps = activeFlushDeps ?? initialDeps;
    const db = deps.db ?? getDb();
    const settings = deps.getSettings();

    if (settings.manualOfflineMode) {
      if (!anyPassAttempted) skipReason = 'manual_offline';
      break;
    }

    const net = await deps.getNetworkState();
    if (!isNetworkOnline(net)) {
      if (!anyPassAttempted) skipReason = 'offline';
      break;
    }

    if (settings.outboxWifiOnly && net.type !== 'wifi') {
      if (!anyPassAttempted) skipReason = 'wifi_required';
      break;
    }

    const ready = await outboxRepo.listReadyToFlush(Date.now(), db);
    if (ready.length === 0) {
      if (!anyPassAttempted) skipReason = 'empty';
      break;
    }

    anyPassAttempted = true;
    const cookie = await deps.getAuthCookie();
    if (!cookie || !cookie.trim()) {
      for (const item of ready) {
        await outboxRepo.markFailed(item.id, 'Sign in required', 0, true, db);
      }
      deps.onAuthExpired?.();
      processed += ready.length;
      failed += ready.length;
      authFailed += ready.length;
      break;
    }

    let authExpiredTriggered = false;

    for (const queued of ready) {
      const item = await outboxRepo.getById(queued.id, db);
      if (!item || item.status === 'synced') continue;

      if (authExpiredTriggered) {
        await outboxRepo.markFailed(
          item.id,
          'Session expired — sign in again to retry',
          0,
          true,
          db
        );
        processed++;
        failed++;
        authFailed++;
        continue;
      }

      await outboxRepo.markProcessing(item.id, db);
      processed++;

      try {
        if (item.action_type === 'VOTE') {
          await submitVote(item.target_id, cookie);
          await outboxRepo.markSynced(item.id, db);
          syncedVotes++;
        } else if (item.action_type === 'COMMENT') {
          const parsed = JSON.parse(item.payload_json) as { text?: string };
          const text = parsed.text ?? '';
          const replyRes = await submitReply(item.target_id, text, cookie);
          const latestBeforeSync = await outboxRepo.getById(item.id, db);
          if (latestBeforeSync && latestBeforeSync.payload_json !== item.payload_json) {
            // User edited text mid-flight; do not mark edited payload as synced
            continue;
          }
          await outboxRepo.markSynced(item.id, db);
          if (item.temp_comment_id !== null) {
            await commentsRepo.reconcileOptimisticComment(
              item.temp_comment_id,
              replyRes.serverCommentId,
              db
            );
            reconciled.push({
              tempId: item.temp_comment_id,
              serverId: replyRes.serverCommentId,
              storyId: item.story_id,
            });
          }
          syncedComments++;
        }
      } catch (err) {
        if (err instanceof HnAuthError) {
          await outboxRepo.markFailed(
            item.id,
            'Session expired — sign in again to retry',
            0,
            true,
            db
          );
          failed++;
          authFailed++;
          authExpiredTriggered = true;
          deps.onAuthExpired?.();
        } else if (err instanceof HnPermanentError) {
          await outboxRepo.markFailed(item.id, err.message, 0, true, db);
          failed++;
        } else {
          const nextAttempts = item.attempts + 1;
          const backoffMs = computeOutboxBackoffMs(nextAttempts);
          const msg = err instanceof Error ? err.message : 'Network error';
          await outboxRepo.markFailed(item.id, msg, Date.now() + backoffMs, false, db);
          failed++;
        }
      }
    }

    if (authExpiredTriggered) {
      break;
    }
  } while (needsReflush);

  if (!anyPassAttempted && skipReason) {
    return {
      skipped: true,
      skipReason,
      processed: 0,
      syncedVotes: 0,
      syncedComments: 0,
      failed: 0,
      authFailed: 0,
      reconciled: [],
    };
  }

  const toastDeps = activeFlushDeps ?? initialDeps;
  if (syncedVotes > 0 || syncedComments > 0) {
    toastDeps.onToast?.(formatSyncToast(syncedVotes, syncedComments));
  }

  return {
    skipped: false,
    processed,
    syncedVotes,
    syncedComments,
    failed,
    authFailed,
    reconciled,
  };
}

export async function flushOutbox(deps: SyncRuntimeDeps): Promise<FlushResult> {
  if (inFlightFlush) {
    needsReflush = true;
    activeFlushDeps = deps;
    return await inFlightFlush;
  }

  needsReflush = false;
  activeFlushDeps = deps;
  deps.onOutboxFlushStateChange?.(true);
  inFlightFlush = executeFlush(deps).finally(() => {
    inFlightFlush = null;
    needsReflush = false;
    activeFlushDeps = null;
    deps.onOutboxFlushStateChange?.(false);
  });

  return await inFlightFlush;
}

export function isOutboxFlushing(): boolean {
  return inFlightFlush !== null;
}
