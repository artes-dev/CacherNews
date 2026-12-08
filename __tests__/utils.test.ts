import { describe, expect, it } from 'vitest';
import { AbortError, createConcurrencyPool, runWithConcurrency } from '@/utils/concurrencyPool';
import {
  estimateReadTime,
  formatAccountAge,
  formatBytes,
  formatRelativeTime,
  formatTimestamp,
} from '@/utils/timeFormat';
import { classifyUrl, extractDomain, isGitHubRepoRoot, normalizeUrl } from '@/utils/urlNormalizer';

describe('urlNormalizer', () => {
  it('canonicalizes URLs by stripping tracking params, hashes, default ports, and trailing slashes', () => {
    expect(
      normalizeUrl('HTTPS://Example.COM:443/articles/intro/?utm_source=hn&utm_campaign=x&id=42#top')
    ).toBe('https://example.com/articles/intro?id=42');

    expect(normalizeUrl('http://example.com:80/?fbclid=abc')).toBe('http://example.com/');
    expect(normalizeUrl('ftp://example.com/file')).toBeNull();
    expect(normalizeUrl('not a url')).toBeNull();
    expect(normalizeUrl(null)).toBeNull();
  });

  it('extracts domain without www prefix', () => {
    expect(extractDomain('https://www.nytimes.com/2026/article')).toBe('nytimes.com');
    expect(extractDomain('https://blog.rust-lang.org/')).toBe('blog.rust-lang.org');
    expect(extractDomain('')).toBeNull();
  });

  it('identifies GitHub repo roots strictly and excludes subpaths and reserved routes', () => {
    expect(isGitHubRepoRoot('https://github.com/facebook/react')).toBe(true);
    expect(isGitHubRepoRoot('https://www.github.com/vercel/next.js/')).toBe(true);
    expect(isGitHubRepoRoot('https://github.com/facebook/react/issues/123')).toBe(false);
    expect(isGitHubRepoRoot('https://github.com/facebook/react/blob/main/README.md')).toBe(false);
    expect(isGitHubRepoRoot('https://github.com/features/copilot')).toBe(false);
    expect(isGitHubRepoRoot('https://github.com/orgs/community')).toBe(false);
  });

  it('classifies URLs into arxiv, youtube, github, pdf, and html', () => {
    expect(classifyUrl('https://arxiv.org/abs/2401.00001')).toBe('arxiv');
    expect(classifyUrl('https://arxiv.org/pdf/2401.00001')).toBe('arxiv');
    expect(classifyUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('youtube');
    expect(classifyUrl('https://youtu.be/dQw4w9WgXcQ')).toBe('youtube');
    expect(classifyUrl('https://github.com/expo/expo')).toBe('github');
    expect(classifyUrl('https://github.com/expo/expo/pull/1')).toBe('html');
    expect(classifyUrl('https://example.com/paper.PDF')).toBe('pdf');
    expect(classifyUrl('https://example.com/post.html')).toBe('html');
  });
});

describe('concurrencyPool', () => {
  it('enforces bounded concurrency and preserves output order', async () => {
    let active = 0;
    let maxActive = 0;

    const items = [10, 20, 30, 40, 50, 60, 70, 80];
    const results = await runWithConcurrency(
      items,
      async (item) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 15));
        active--;
        return item * 2;
      },
      { concurrency: 3 }
    );

    expect(maxActive).toBeLessThanOrEqual(3);
    expect(maxActive).toBeGreaterThan(1);
    expect(results).toEqual([20, 40, 60, 80, 100, 120, 140, 160]);
    expect(await runWithConcurrency([], async () => 1)).toEqual([]);
  });

  it('supports pause/resume and abort signals cleanly', async () => {
    const controller = new AbortController();
    let paused = true;
    let releasePause!: () => void;
    const pauseGate = new Promise<void>((resolve) => {
      releasePause = () => {
        paused = false;
        resolve();
      };
    });

    const pool = createConcurrencyPool(2);
    const seen: number[] = [];

    const runPromise = pool.map(
      [1, 2, 3, 4],
      async (n) => {
        seen.push(n);
        if (n === 2) controller.abort('cancelled');
        return n;
      },
      {
        signal: controller.signal,
        waitIfPaused: async () => {
          if (paused) await pauseGate;
        },
      }
    );

    // While paused, no worker runs
    await new Promise((r) => setTimeout(r, 15));
    expect(seen).toEqual([]);

    releasePause();
    await expect(runPromise).rejects.toBeInstanceOf(AbortError);
  });

  it('caps parallel tasks via createConcurrencyPool.run()', async () => {
    const pool = createConcurrencyPool(2);
    let active = 0;
    let maxActive = 0;

    const outputs = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        pool.run(async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 10));
          active--;
          return n + 1;
        })
      )
    );

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(outputs).toEqual([2, 3, 4, 5, 6]);
  });
});

describe('timeFormat', () => {
  it('formats relative timestamps across seconds, minutes, hours, days, months, and years', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);

    expect(formatRelativeTime(nowSec - 10, nowMs)).toBe('just now');
    expect(formatRelativeTime(nowSec - 180, nowMs)).toBe('3m ago');
    expect(formatRelativeTime(nowSec - 7200, nowMs)).toBe('2h ago');
    expect(formatRelativeTime(nowSec - 86400 * 5, nowMs)).toBe('5d ago');
    expect(formatRelativeTime(nowSec - 2592000 * 3, nowMs)).toBe('3mo ago');
    expect(formatRelativeTime(nowSec - 31536000 * 2, nowMs)).toBe('2y ago');
  });

  it('formats account ages, read times, byte sizes, and timestamps', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);

    expect(formatAccountAge(nowSec - 86400, nowMs)).toBe('1 day');
    expect(formatAccountAge(nowSec - 86400 * 45, nowMs)).toBe('1 month');
    expect(formatAccountAge(nowSec - 86400 * 400, nowMs)).toBe('1 year');
    expect(formatAccountAge(nowSec - 86400 * 800, nowMs)).toBe('2 years');

    expect(estimateReadTime(0)).toBe(1);
    expect(estimateReadTime(440)).toBe(2);

    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe('3.00 GB');

    expect(formatTimestamp(0)).toBe('Never');
    expect(formatTimestamp(1_700_000_000_000)).not.toBe('Never');
  });
});
