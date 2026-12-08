import type {
  CommentInput,
  FeedType,
  StoryInput,
  StoryType,
  UserSubmissionSummary,
} from '../db/types';
import { AbortError, runWithConcurrency } from '../utils/concurrencyPool';
import { htmlToPlainText } from '../utils/htmlParser';
import { extractDomain, normalizeUrl } from '../utils/urlNormalizer';
import { createLinkedTimeoutSignal, withRaceDeadline } from './algoliaClient';
import type { FirebaseItem, FirebaseUser } from './types';

const FIREBASE_BASE_URL = 'https://hacker-news.firebaseio.com/v0';
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_TREE_TIMEOUT_MS = 20_000;

const FEED_ENDPOINT_MAP: Record<FeedType, string> = {
  top: 'topstories.json',
  new: 'newstories.json',
  best: 'beststories.json',
  ask: 'askstories.json',
  show: 'showstories.json',
  jobs: 'jobstories.json',
};

export async function fetchFeedIds(
  feed: FeedType,
  limit?: number,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<number[]> {
  const endpoint = FEED_ENDPOINT_MAP[feed];
  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const res = await fetch(`${FIREBASE_BASE_URL}/${endpoint}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: linked.signal,
    });
    if (!res.ok) {
      throw new Error(`Firebase feed ${feed} failed with HTTP ${res.status}`);
    }
    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) {
      throw new Error(`Firebase feed ${feed} returned non-array`);
    }
    const ids = raw.filter((id): id is number => typeof id === 'number');
    return limit !== undefined && limit > 0 ? ids.slice(0, limit) : ids;
  } finally {
    linked.cleanup();
  }
}

export async function fetchFirebaseItem(
  id: number,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<FirebaseItem | null> {
  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const data = await withRaceDeadline(
      (async () => {
        const res = await fetch(`${FIREBASE_BASE_URL}/item/${id}.json`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: linked.signal,
        });
        if (!res.ok) {
          throw new Error(`Firebase item ${id} failed with HTTP ${res.status}`);
        }
        return (await res.json()) as FirebaseItem | null;
      })(),
      timeoutMs + 2000,
      `Firebase item ${id} timed out after ${timeoutMs}ms`,
      signal
    );
    if (!data || typeof data.id !== 'number') {
      return null;
    }
    return data;
  } finally {
    linked.cleanup();
  }
}

function mapFirebaseStoryType(rawType: FirebaseItem['type']): StoryType {
  if (rawType === 'job') return 'job';
  if (rawType === 'poll') return 'poll';
  return 'story';
}

export function normalizeFirebaseStory(item: FirebaseItem): StoryInput {
  return {
    id: item.id,
    title: item.title ?? '',
    url: item.url ?? null,
    normalized_url: normalizeUrl(item.url ?? null),
    domain: extractDomain(item.url ?? null),
    text: item.text ?? null,
    author: item.by ?? '[deleted]',
    score: item.score ?? 0,
    descendants: item.descendants ?? 0,
    time: item.time ?? 0,
    type: mapFirebaseStoryType(item.type),
    updated_at: Date.now(),
  };
}

export async function fetchFirebaseTree(
  storyId: number,
  signal?: AbortSignal,
  concurrency = 6,
  overallTimeoutMs: number = DEFAULT_TREE_TIMEOUT_MS
): Promise<{ story: StoryInput; comments: CommentInput[] }> {
  const treeController = new AbortController();
  const onExternalAbort = () => {
    treeController.abort(signal?.reason ?? new AbortError('Aborted'));
  };
  if (signal) {
    if (signal.aborted) {
      throw new AbortError(typeof signal.reason === 'string' ? signal.reason : 'Aborted');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

  const runTree = async (): Promise<{ story: StoryInput; comments: CommentInput[] }> => {
    const root = await fetchFirebaseItem(storyId, treeController.signal);
    if (!root) {
      throw new Error(`Firebase story ${storyId} not found`);
    }

    const itemMap = new Map<number, FirebaseItem>();
    itemMap.set(root.id, root);

    let frontier = [...(root.kids ?? [])];
    const visited = new Set<number>([root.id]);

    while (frontier.length > 0) {
      if (treeController.signal.aborted) {
        throw new AbortError('Firebase tree fetch aborted');
      }
      const batchIds = frontier.filter((id) => {
        if (visited.has(id)) return false;
        visited.add(id);
        return true;
      });
      if (batchIds.length === 0) break;

      const fetched = await runWithConcurrency(
        batchIds,
        async (id) => {
          try {
            return await fetchFirebaseItem(id, treeController.signal);
          } catch {
            return null;
          }
        },
        { concurrency, signal: treeController.signal }
      );

      const nextFrontier: number[] = [];
      for (const item of fetched) {
        if (!item) continue;
        itemMap.set(item.id, item);
        if (item.kids && item.kids.length > 0) {
          for (const kid of item.kids) {
            if (!visited.has(kid)) {
              nextFrontier.push(kid);
            }
          }
        }
      }
      frontier = nextFrontier;
    }

    const comments: CommentInput[] = [];
    let position = 0;

    const walk = (kidIds: number[] | undefined, parentId: number, depth: number) => {
      if (!kidIds || kidIds.length === 0) return;
      for (const kidId of kidIds) {
        const node = itemMap.get(kidId);
        if (!node) continue;
        if (node.type && node.type !== 'comment') continue;

        const isDeleted = node.deleted ? 1 : 0;
        const isDead = node.dead ? 1 : 0;
        const text = node.text ?? null;
        const plainText = text ? htmlToPlainText(text) : '';

        comments.push({
          id: node.id,
          story_id: root.id,
          parent_id: node.parent ?? parentId,
          author: node.deleted ? null : (node.by ?? null),
          text: node.deleted ? null : text,
          plain_text: node.deleted ? '' : plainText,
          time: node.time ?? 0,
          depth,
          position: position++,
          is_dead: isDead,
          is_deleted: isDeleted,
          is_upvoted: 0,
          is_pending: 0,
          outbox_id: null,
        });

        walk(node.kids, node.id, depth + 1);
      }
    };

    walk(root.kids, root.id, 0);

    const story = normalizeFirebaseStory(root);
    if (root.descendants === undefined) {
      story.descendants = comments.reduce((acc, c) => acc + (c.is_deleted === 1 ? 0 : 1), 0);
    }

    return { story, comments };
  };

  try {
    return await Promise.race([
      runTree(),
      new Promise<{ story: StoryInput; comments: CommentInput[] }>((_, reject) => {
        deadlineTimer = setTimeout(() => {
          treeController.abort(new Error(`Firebase tree ${storyId} timed out after ${overallTimeoutMs}ms`));
          reject(new Error(`Firebase tree ${storyId} timed out after ${overallTimeoutMs}ms`));
        }, overallTimeoutMs);
      }),
    ]);
  } finally {
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchFirebaseUser(
  username: string,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<FirebaseUser | null> {
  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const res = await fetch(
      `${FIREBASE_BASE_URL}/user/${encodeURIComponent(username)}.json`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: linked.signal,
      }
    );
    if (!res.ok) {
      throw new Error(`Firebase user ${username} failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as FirebaseUser | null;
    if (!data || typeof data.id !== 'string') {
      return null;
    }
    return data;
  } finally {
    linked.cleanup();
  }
}

export async function fetchFirebaseUserWithSummaries(
  username: string,
  limit = 15,
  signal?: AbortSignal,
  concurrency = 6
): Promise<{ user: FirebaseUser; summaries: UserSubmissionSummary[] } | null> {
  const user = await fetchFirebaseUser(username, signal);
  if (!user) return null;

  const submissionIds = (user.submitted ?? []).slice(0, Math.max(0, limit));
  if (submissionIds.length === 0) {
    return { user, summaries: [] };
  }

  const items = await runWithConcurrency(
    submissionIds,
    async (id) => {
      try {
        return await fetchFirebaseItem(id, signal);
      } catch {
        return null;
      }
    },
    { concurrency, signal }
  );

  const summaries: UserSubmissionSummary[] = [];
  for (const item of items) {
    if (!item || item.deleted || item.dead) continue;
    const type = item.type ?? 'story';
    let title = item.title ?? '';
    if (!title && item.text) {
      const plain = htmlToPlainText(item.text);
      title = plain.length > 140 ? `${plain.slice(0, 137)}...` : plain;
    }
    if (!title) {
      title = type === 'comment' ? `Comment #${item.id}` : `Submission #${item.id}`;
    }
    summaries.push({
      id: item.id,
      title,
      type,
      time: item.time ?? 0,
      score: item.score ?? 0,
    });
  }

  return { user, summaries };
}
