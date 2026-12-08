import type { CommentInput, StoryInput, StoryType } from '../db/types';
import { htmlToPlainText } from '../utils/htmlParser';
import { extractDomain, normalizeUrl } from '../utils/urlNormalizer';
import type { AlgoliaItem, AlgoliaSearchResponse } from './types';

const ALGOLIA_BASE_URL = 'https://hn.algolia.com/api/v1';
const DEFAULT_TIMEOUT_MS = 10_000;

export function createLinkedTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('Aborted'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason ?? new Error('Aborted'));
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export async function withRaceDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  externalSignal?: AbortSignal
): Promise<T> {
  if (externalSignal?.aborted) {
    throw new Error(
      typeof externalSignal.reason === 'string' ? externalSignal.reason : 'Aborted'
    );
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(message));
        }, timeoutMs);
        if (externalSignal) {
          onAbort = () => {
            reject(
              new Error(
                typeof externalSignal.reason === 'string' ? externalSignal.reason : 'Aborted'
              )
            );
          };
          externalSignal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (externalSignal && onAbort) {
      externalSignal.removeEventListener('abort', onAbort);
    }
  }
}

export async function fetchAlgoliaItem(
  id: number,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<AlgoliaItem> {
  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const data = await withRaceDeadline(
      (async () => {
        const res = await fetch(`${ALGOLIA_BASE_URL}/items/${id}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: linked.signal,
        });
        if (!res.ok) {
          throw new Error(`Algolia item ${id} failed with HTTP ${res.status}`);
        }
        return (await res.json()) as AlgoliaItem;
      })(),
      timeoutMs + 2000,
      `Algolia item ${id} timed out after ${timeoutMs}ms`,
      signal
    );
    if (!data || typeof data.id !== 'number') {
      throw new Error(`Algolia item ${id} returned invalid payload`);
    }
    return data;
  } finally {
    linked.cleanup();
  }
}

export async function searchAlgolia(
  query: string,
  page = 0,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<AlgoliaSearchResponse> {
  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const params = new URLSearchParams({
      query,
      tags: '(story,comment)',
      page: String(Math.max(0, Math.floor(page))),
    });
    const res = await fetch(`${ALGOLIA_BASE_URL}/search?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: linked.signal,
    });
    if (!res.ok) {
      throw new Error(`Algolia search failed with HTTP ${res.status}`);
    }
    return (await res.json()) as AlgoliaSearchResponse;
  } finally {
    linked.cleanup();
  }
}

function mapStoryType(rawType: string | undefined): StoryType {
  if (rawType === 'job') return 'job';
  if (rawType === 'poll') return 'poll';
  return 'story';
}

export function flattenAlgoliaComments(rootItem: AlgoliaItem): CommentInput[] {
  const comments: CommentInput[] = [];
  let position = 0;

  const walk = (children: AlgoliaItem[] | undefined, parentId: number, depth: number) => {
    if (!children || children.length === 0) return;

    for (const child of children) {
      if (!child || typeof child.id !== 'number') continue;
      if (child.type && child.type !== 'comment') continue;

      const isDeleted = child.author === null && child.text === null ? 1 : 0;
      const text = child.text ?? null;
      const plainText = text ? htmlToPlainText(text) : '';

      comments.push({
        id: child.id,
        story_id: rootItem.id,
        parent_id: child.parent_id ?? parentId,
        author: child.author ?? null,
        text,
        plain_text: plainText,
        time: child.created_at_i ?? 0,
        depth,
        position: position++,
        is_dead: 0,
        is_deleted: isDeleted,
        is_upvoted: 0,
        is_pending: 0,
        outbox_id: null,
      });

      if (child.children && child.children.length > 0) {
        walk(child.children, child.id, depth + 1);
      }
    }
  };

  walk(rootItem.children, rootItem.id, 0);
  return comments;
}

export function normalizeAlgoliaItem(
  item: AlgoliaItem,
  descendantsOverride?: number
): { story: StoryInput; comments: CommentInput[] } {
  const comments = flattenAlgoliaComments(item);
  const nonDeletedCount = comments.reduce((acc, c) => acc + (c.is_deleted === 1 ? 0 : 1), 0);

  const story: StoryInput = {
    id: item.id,
    title: item.title ?? '',
    url: item.url ?? null,
    normalized_url: normalizeUrl(item.url ?? null),
    domain: extractDomain(item.url ?? null),
    text: item.text ?? null,
    author: item.author ?? '[deleted]',
    score: item.points ?? 0,
    descendants: descendantsOverride ?? nonDeletedCount,
    time: item.created_at_i ?? 0,
    type: mapStoryType(item.type),
    updated_at: Date.now(),
  };

  return { story, comments };
}
