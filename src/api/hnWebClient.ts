import { decodeHtmlEntities } from '../utils/htmlParser';
import { createLinkedTimeoutSignal } from './algoliaClient';
import {
  HnAuthError,
  HnNetworkError,
  HnPermanentError,
  type HnLoginResult,
  type HnReplyFormTokens,
  type HnSubmitReplyResult,
  type HnVoteToken,
} from './types';

const HN_WEB_BASE_URL = 'https://news.ycombinator.com';
const DEFAULT_TIMEOUT_MS = 12_000;
const ALREADY_VOTED_SENTINEL = '__ALREADY_VOTED__';

function extractSetCookieValues(headers: Headers): string[] {
  const maybeGetSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof maybeGetSetCookie === 'function') {
    const values = maybeGetSetCookie.call(headers);
    if (Array.isArray(values) && values.length > 0) {
      return values;
    }
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function parseUserCookie(setCookieHeaders: string[]): string | null {
  for (const header of setCookieHeaders) {
    const match = header.match(/(?:^|[,\s;])user=([^;\s,]+)/i);
    if (match && match[1]) {
      return `user=${match[1]}`;
    }
  }
  return null;
}

function looksUnauthenticated(html: string): boolean {
  const hasLoginInput =
    /<input[^>]+name=["']acct["']/i.test(html) ||
    /You have to be logged in/i.test(html) ||
    /Please log in/i.test(html);
  const hasLogout = /logout\?auth=/i.test(html) || /id=["']logout["']/i.test(html);
  if (/You have to be logged in/i.test(html) || /Please log in/i.test(html)) {
    return true;
  }
  return hasLoginInput && !hasLogout;
}

function extractHiddenInput(html: string, name: string): string | null {
  const pattern1 = new RegExp(
    `<input[^>]*\\bname=["']${name}["'][^>]*\\bvalue=["']([^"']*)["'][^>]*>`,
    'i'
  );
  const m1 = html.match(pattern1);
  if (m1 && m1[1] !== undefined) {
    return decodeHtmlEntities(m1[1]);
  }
  const pattern2 = new RegExp(
    `<input[^>]*\\bvalue=["']([^"']*)["'][^>]*\\bname=["']${name}["'][^>]*>`,
    'i'
  );
  const m2 = html.match(pattern2);
  if (m2 && m2[1] !== undefined) {
    return decodeHtmlEntities(m2[1]);
  }
  return null;
}

function extractCommentIdFromLocation(location: string | null): number | undefined {
  if (!location) return undefined;
  const hashMatch = location.match(/#(\d+)/);
  if (hashMatch && hashMatch[1]) {
    const parsed = Number.parseInt(hashMatch[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

export async function login(
  username: string,
  password: string,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<HnLoginResult> {
  const trimmedUser = username.trim();
  if (!trimmedUser || !password) {
    return { ok: false, error: 'Username and password are required' };
  }

  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const body = new URLSearchParams({
      acct: trimmedUser,
      pw: password,
      goto: 'news',
    }).toString();

    const res = await fetch(`${HN_WEB_BASE_URL}/login`, {
      method: 'POST',
      redirect: 'manual',
      credentials: 'omit',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: linked.signal,
    });

    const cookie = parseUserCookie(extractSetCookieValues(res.headers));

    if (res.status >= 500) {
      return { ok: false, error: `Hacker News returned HTTP ${res.status}` };
    }

    if (cookie && (res.status === 302 || res.status === 303 || res.status === 200 || res.status === 0)) {
      return { ok: true, cookie, username: trimmedUser };
    }

    const html = await res.text().catch(() => '');
    if (/Bad login/i.test(html)) {
      return { ok: false, error: 'Invalid username or password' };
    }
    if (res.status === 302 && !cookie) {
      return { ok: false, error: 'Login succeeded but no session cookie was returned' };
    }
    return { ok: false, error: `Login failed (HTTP ${res.status})` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error during login';
    return { ok: false, error: msg };
  } finally {
    linked.cleanup();
  }
}

export async function fetchVoteToken(
  itemId: number,
  cookie: string,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<HnVoteToken> {
  if (!cookie || !cookie.trim()) {
    throw new HnAuthError('Sign in required');
  }

  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const res = await fetch(`${HN_WEB_BASE_URL}/item?id=${itemId}`, {
      method: 'GET',
      credentials: 'omit',
      headers: {
        Cookie: cookie,
      },
      signal: linked.signal,
    });

    if (res.status === 401 || res.status === 403) {
      throw new HnAuthError('Session expired — sign in again', res.status);
    }
    if (res.status === 404) {
      throw new HnPermanentError(`Item ${itemId} not found`, 404);
    }
    if (res.status >= 500) {
      throw new HnNetworkError(`HN server error HTTP ${res.status}`, res.status);
    }

    const html = await res.text();
    if (looksUnauthenticated(html)) {
      throw new HnAuthError('Session expired — sign in again to vote');
    }

    const upPattern = new RegExp(
      `vote\\?[^"']*\\bid=${itemId}\\b[^"']*\\bhow=up\\b[^"']*\\bauth=([^&"']+)`,
      'i'
    );
    const upAltPattern = new RegExp(
      `vote\\?[^"']*\\bauth=([^&"']+)[^"']*\\bid=${itemId}\\b[^"']*\\bhow=up\\b`,
      'i'
    );

    const decodedHtml = decodeHtmlEntities(html);
    const match = decodedHtml.match(upPattern) ?? decodedHtml.match(upAltPattern);
    if (match && match[1]) {
      const gotoMatch = decodedHtml.match(
        new RegExp(`vote\\?[^"']*\\bid=${itemId}\\b[^"']*\\bgoto=([^&"']+)`, 'i')
      );
      return {
        auth: match[1],
        goto: gotoMatch?.[1] ? decodeURIComponent(gotoMatch[1]) : `item?id=${itemId}`,
      };
    }

    const unPattern = new RegExp(
      `vote\\?[^"']*\\bid=${itemId}\\b[^"']*\\bhow=un\\b`,
      'i'
    );
    if (unPattern.test(decodedHtml)) {
      return {
        auth: ALREADY_VOTED_SENTINEL,
        goto: `item?id=${itemId}`,
      };
    }

    throw new HnPermanentError('Voting closed for this item');
  } catch (err) {
    if (err instanceof HnAuthError || err instanceof HnPermanentError || err instanceof HnNetworkError) {
      throw err;
    }
    throw new HnNetworkError(err instanceof Error ? err.message : 'Failed to fetch vote token');
  } finally {
    linked.cleanup();
  }
}

export async function submitVote(
  itemId: number,
  cookie: string,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<void> {
  const { auth, goto } = await fetchVoteToken(itemId, cookie, signal, timeoutMs);
  if (auth === ALREADY_VOTED_SENTINEL) {
    return;
  }

  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const params = new URLSearchParams({
      id: String(itemId),
      how: 'up',
      auth,
      goto,
    });

    const res = await fetch(`${HN_WEB_BASE_URL}/vote?${params.toString()}`, {
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      headers: {
        Cookie: cookie,
      },
      signal: linked.signal,
    });

    if (res.status === 401 || res.status === 403) {
      throw new HnAuthError('Session expired — sign in again to vote', res.status);
    }
    if (res.status >= 500 || res.status === 429) {
      throw new HnNetworkError(`Vote request failed with HTTP ${res.status}`, res.status);
    }

    if (res.status === 302 || res.status === 303) {
      const loc = res.headers.get('location') ?? '';
      if (/\/login\b/i.test(loc)) {
        throw new HnAuthError('Session expired — sign in again to vote');
      }
      return;
    }

    if (res.status === 200) {
      const body = await res.text();
      if (/Already voted/i.test(body)) {
        return;
      }
      if (looksUnauthenticated(body) || /Bad auth/i.test(body)) {
        throw new HnAuthError('Session expired — sign in again to vote');
      }
      if (/Can't make that vote/i.test(body) || /No such item/i.test(body) || /Voting closed/i.test(body)) {
        throw new HnPermanentError('Voting closed or item unavailable');
      }
      return;
    }

    if (res.status >= 400) {
      throw new HnPermanentError(`Vote rejected with HTTP ${res.status}`, res.status);
    }
  } catch (err) {
    if (err instanceof HnAuthError || err instanceof HnPermanentError || err instanceof HnNetworkError) {
      throw err;
    }
    throw new HnNetworkError(err instanceof Error ? err.message : 'Network error submitting vote');
  } finally {
    linked.cleanup();
  }
}

async function fetchReplyPageHtml(
  path: string,
  cookie: string,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<{ status: number; html: string }> {
  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const res = await fetch(`${HN_WEB_BASE_URL}/${path}`, {
      method: 'GET',
      credentials: 'omit',
      headers: {
        Cookie: cookie,
      },
      signal: linked.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw new HnAuthError('Session expired — sign in again to reply', res.status);
    }
    if (res.status === 404) {
      throw new HnPermanentError('Target thread not found', 404);
    }
    if (res.status >= 500) {
      throw new HnNetworkError(`HN server error HTTP ${res.status}`, res.status);
    }
    const html = await res.text();
    return { status: res.status, html };
  } catch (err) {
    if (err instanceof HnAuthError || err instanceof HnPermanentError || err instanceof HnNetworkError) {
      throw err;
    }
    throw new HnNetworkError(err instanceof Error ? err.message : 'Network error fetching reply form');
  } finally {
    linked.cleanup();
  }
}

export async function fetchReplyFormTokens(
  parentId: number,
  cookie: string,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<HnReplyFormTokens> {
  if (!cookie || !cookie.trim()) {
    throw new HnAuthError('Sign in required');
  }

  let { html } = await fetchReplyPageHtml(`item?id=${parentId}`, cookie, signal, timeoutMs);
  if (looksUnauthenticated(html)) {
    throw new HnAuthError('Session expired — sign in again to reply');
  }

  let hmac = extractHiddenInput(html, 'hmac');
  if (!hmac) {
    const replyPage = await fetchReplyPageHtml(`reply?id=${parentId}`, cookie, signal, timeoutMs);
    html = replyPage.html;
    if (looksUnauthenticated(html)) {
      throw new HnAuthError('Session expired — sign in again to reply');
    }
    hmac = extractHiddenInput(html, 'hmac');
  }

  if (!hmac) {
    if (/No such item/i.test(html)) {
      throw new HnPermanentError('Target item no longer exists');
    }
    throw new HnPermanentError('Thread closed or replies disabled');
  }

  const parent = extractHiddenInput(html, 'parent') ?? String(parentId);
  const goto = extractHiddenInput(html, 'goto') ?? `item?id=${parentId}`;
  return { hmac, parent, goto };
}

export async function submitReply(
  parentId: number,
  text: string,
  cookie: string,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<HnSubmitReplyResult> {
  if (!text || !text.trim()) {
    throw new HnPermanentError('Reply text cannot be empty');
  }

  const { hmac, parent, goto } = await fetchReplyFormTokens(parentId, cookie, signal, timeoutMs);

  const linked = createLinkedTimeoutSignal(timeoutMs, signal);
  try {
    const body = new URLSearchParams({
      parent,
      goto,
      hmac,
      text,
    }).toString();

    const res = await fetch(`${HN_WEB_BASE_URL}/comment`, {
      method: 'POST',
      redirect: 'manual',
      credentials: 'omit',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: linked.signal,
    });

    if (res.status === 401 || res.status === 403) {
      throw new HnAuthError('Session expired — sign in again to reply', res.status);
    }
    if (res.status >= 500 || res.status === 429) {
      throw new HnNetworkError(`HN comment POST failed with HTTP ${res.status}`, res.status);
    }

    if (res.status === 302 || res.status === 303) {
      const location = res.headers.get('location');
      if (location && /\/login\b/i.test(location)) {
        throw new HnAuthError('Session expired — sign in again to reply');
      }
      return { serverCommentId: extractCommentIdFromLocation(location) };
    }

    const html = await res.text();
    if (looksUnauthenticated(html)) {
      throw new HnAuthError('Session expired — sign in again to reply');
    }
    if (/posting too fast/i.test(html) || /slow down/i.test(html)) {
      throw new HnPermanentError('HN rate limit: posting too fast');
    }
    if (
      /No such item/i.test(html) ||
      /closed/i.test(html) ||
      /archived/i.test(html) ||
      /Can't post/i.test(html) ||
      /Please confirm/i.test(html)
    ) {
      throw new HnPermanentError('Thread closed or reply rejected by HN');
    }

    if (res.status >= 400) {
      throw new HnPermanentError(`Reply rejected with HTTP ${res.status}`, res.status);
    }

    return {};
  } catch (err) {
    if (err instanceof HnAuthError || err instanceof HnPermanentError || err instanceof HnNetworkError) {
      throw err;
    }
    throw new HnNetworkError(err instanceof Error ? err.message : 'Network error submitting reply');
  } finally {
    linked.cleanup();
  }
}
