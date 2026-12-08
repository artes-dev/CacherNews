import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  articlesRepo,
  closeDb,
  initDbWithExecutor,
  searchRepo,
  setDbExecutor,
  storiesRepo,
} from '@/db';
import {
  extractAndStoreArticle,
  extractReadableFromHtml,
  sanitizeRawHtml,
} from '@/sync/articleExtractor';
import type { ExtractorOptions } from '@/sync/types';
import { NodeSqliteAdapter } from '@/db/nodeSqliteAdapter';
import { NodeFsStorageAdapter } from '@/utils/nodeFileStorage';
import {
  decodeHtmlEntities,
  htmlToPlainText,
  parseCommentHtml,
  sanitizeLinkHref,
} from '@/utils/htmlParser';

function createMockResponse(
  body: string | Uint8Array | ReadableStream<Uint8Array>,
  init: { status?: number; url?: string; headers?: Record<string, string> } = {}
): Response {
  const status = init.status ?? 200;
  const headers = new Headers(init.headers ?? { 'content-type': 'text/html; charset=utf-8' });
  const ok = status >= 200 && status < 300;
  const targetUrl = init.url ?? 'https://example.com/';

  if (typeof body === 'string' || body instanceof Uint8Array) {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    return {
      ok,
      status,
      url: targetUrl,
      headers,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      text: async () => new TextDecoder().decode(bytes),
      json: async () => JSON.parse(new TextDecoder().decode(bytes)),
    } as unknown as Response;
  }

  return {
    ok,
    status,
    url: targetUrl,
    headers,
    body,
  } as unknown as Response;
}

describe('HN HTML Comment Parser (htmlParser.ts)', () => {
  it('decodes named, decimal, and hex HTML entities safely', () => {
    expect(decodeHtmlEntities('Tom &amp; Jerry &#x27;quoted&#x27; &#62; &#8212; &hellip;')).toBe(
      "Tom & Jerry 'quoted' > \u2014 \u2026"
    );
    expect(decodeHtmlEntities('Plain text without entities')).toBe('Plain text without entities');
    // Invalid code point should remain untouched
    expect(decodeHtmlEntities('&#x9999999; &unknownEntity;')).toBe('&#x9999999; &unknownEntity;');
  });

  it('sanitizes link hrefs to allow only http/https/mailto protocols', () => {
    expect(sanitizeLinkHref('https://news.ycombinator.com/item?id=1&amp;p=2')).toBe(
      'https://news.ycombinator.com/item?id=1&p=2'
    );
    expect(sanitizeLinkHref('http://example.com')).toBe('http://example.com');
    expect(sanitizeLinkHref('mailto:user@example.com')).toBe('mailto:user@example.com');
    expect(sanitizeLinkHref('javascript:alert(1)')).toBeNull();
    expect(sanitizeLinkHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeLinkHref('   ')).toBeNull();
    expect(sanitizeLinkHref(undefined)).toBeNull();
  });

  it('extracts clean plain text while ignoring script/style tags', () => {
    const html =
      '<style>.x{color:red}</style><p>Hello <i>world</i>!<script>evil()</script></p><p>Second &amp; line<br>Third</p>';
    expect(htmlToPlainText(html)).toBe('Hello world!\nSecond & line\nThird');
    expect(htmlToPlainText(null)).toBe('');
  });

  it('parses HN <p>, <a>, <i>, <code>, <pre><code>, and > quote lines into structured blocks', () => {
    const html = [
      'First paragraph with <i>italics</i> and <a href="https://example.com/path?a=1&amp;b=2" rel="nofollow">example.com/path...</a>.',
      '<p>&gt; Quoted sentence with <i>emphasis</i>\nReply right after quote</p>',
      '<p>Inline <code>const x = 1;</code> snippet.</p>',
      '<pre><code>function add(a, b) {\n  return a + b;\n}</code></pre>',
      '<p>Ignored <a href="javascript:alert(1)">xss</a> link.</p>',
    ].join('');

    const blocks = parseCommentHtml(html);

    expect(blocks).toEqual([
      {
        type: 'paragraph',
        inlines: [
          { type: 'text', text: 'First paragraph with ' },
          { type: 'italic', children: [{ type: 'text', text: 'italics' }] },
          { type: 'text', text: ' and ' },
          {
            type: 'link',
            href: 'https://example.com/path?a=1&b=2',
            label: 'example.com/path...',
          },
          { type: 'text', text: '.' },
        ],
      },
      {
        type: 'quote',
        inlines: [
          { type: 'text', text: 'Quoted sentence with ' },
          { type: 'italic', children: [{ type: 'text', text: 'emphasis' }] },
        ],
      },
      {
        type: 'paragraph',
        inlines: [{ type: 'text', text: 'Reply right after quote' }],
      },
      {
        type: 'paragraph',
        inlines: [
          { type: 'text', text: 'Inline ' },
          { type: 'code', text: 'const x = 1;' },
          { type: 'text', text: ' snippet.' },
        ],
      },
      {
        type: 'codeblock',
        code: 'function add(a, b) {\n  return a + b;\n}',
      },
      {
        type: 'paragraph',
        inlines: [{ type: 'text', text: 'Ignored xss link.' }],
      },
    ]);
  });

  it('handles unclosed tags and empty/whitespace input gracefully', () => {
    expect(parseCommentHtml('')).toEqual([]);
    expect(parseCommentHtml('   \n  ')).toEqual([]);
    const unclosed = parseCommentHtml('<p>Unclosed <i>italic and <a href="https://hn.algolia.com">link');
    expect(unclosed).toEqual([
      {
        type: 'paragraph',
        inlines: [
          { type: 'text', text: 'Unclosed ' },
          {
            type: 'italic',
            children: [
              { type: 'text', text: 'italic and ' },
              { type: 'link', href: 'https://hn.algolia.com', label: 'link' },
            ],
          },
        ],
      },
    ]);
  });
});

describe('Readability & Article Extractor (articleExtractor.ts)', () => {
  let db: NodeSqliteAdapter;
  let tempDir: string;
  let fileStorage: NodeFsStorageAdapter;

  const defaultOpts: ExtractorOptions = {
    articleMode: 'reader_plus_raw',
    imageCaching: 'on',
    perArticleMaxBytes: 5 * 1024 * 1024,
    timeoutMs: 8000,
  };

  beforeEach(async () => {
    db = new NodeSqliteAdapter(':memory:');
    await initDbWithExecutor(db);
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cachernews-ext-test-'));
    fileStorage = new NodeFsStorageAdapter(tempDir);
    await storiesRepo.upsertStories(
      [{ id: 100, title: 'Extractor Test Story', url: 'https://blog.example.com/start', author: 'op', time: 1000 }],
      db
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await closeDb();
    setDbExecutor(null);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('extractReadableFromHtml extracts title, byline, clean HTML, plain text, read time, and resolves relative URLs', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="Deep Dive into SQLite WAL Mode" />
          <meta name="author" content="Jane Doe" />
          <meta property="og:image" content="/assets/hero.png" />
          <script>window.track = () => {};</script>
        </head>
        <body>
          <nav><a href="/home">Home</a><a href="/about">About</a></nav>
          <aside class="sidebar">Related promo links</aside>
          <div class="cookie-banner">Accept cookies</div>
          <article class="post-content">
            <h1>Deep Dive into SQLite WAL Mode</h1>
            <p onclick="alert(1)" style="color:red">SQLite write-ahead logging improves concurrency, reduces disk contention, and enables readers while writers append frames cleanly.</p>
            <p>Check the <a href="../docs/wal.html">WAL documentation</a> and diagram below.</p>
            <img src="diagrams/wal-flow.png" alt="WAL flow" />
          </article>
          <footer>Copyright 2026</footer>
        </body>
      </html>
    `;

    const extracted = extractReadableFromHtml(html, 'https://blog.example.com/2026/sqlite/');

    expect(extracted.title).toBe('Deep Dive into SQLite WAL Mode');
    expect(extracted.byline).toBe('Jane Doe');
    expect(extracted.heroImageUrl).toBe('https://blog.example.com/assets/hero.png');
    expect(extracted.inlineImageUrls).toEqual(['https://blog.example.com/2026/sqlite/diagrams/wal-flow.png']);
    expect(extracted.contentHtml).toContain('https://blog.example.com/2026/docs/wal.html');
    expect(extracted.contentHtml).toContain('https://blog.example.com/2026/sqlite/diagrams/wal-flow.png');
    expect(extracted.contentHtml).not.toContain('onclick');
    expect(extracted.contentHtml).not.toContain('style=');
    expect(extracted.contentHtml).not.toContain('window.track');
    expect(extracted.contentHtml).not.toContain('Accept cookies');
    expect(extracted.contentHtml).not.toContain('Related promo links');
    expect(extracted.plainText).toContain('SQLite write-ahead logging');
    expect(extracted.wordCount).toBeGreaterThan(15);
    expect(extracted.readTimeMinutes).toBeGreaterThanOrEqual(1);
  });

  it('sanitizeRawHtml strips dangerous tags, stylesheets, meta refresh, inline handlers, and javascript URLs', () => {
    const dirty = `
      <html>
        <head>
          <base href="https://evil.example/" />
          <meta http-equiv="refresh" content="0;url=https://evil.example" />
          <link rel="stylesheet" href="/app.css" />
          <script>alert('xss')</script>
        </head>
        <body onload="steal()">
          <iframe src="https://evil.example/frame"></iframe>
          <object data="x.swf"></object>
          <embed src="y.swf" />
          <a href="javascript:alert(1)" onclick="bad()">Bad Link</a>
          <a href="/safe/page">Safe Link</a>
          <img src="images/pic.jpg" onerror="bad()" />
        </body>
      </html>
    `;

    const sanitized = sanitizeRawHtml(dirty, 'https://site.example/post/');
    const lower = sanitized.toLowerCase();

    expect(lower).not.toContain('<script');
    expect(lower).not.toContain('<iframe');
    expect(lower).not.toContain('<object');
    expect(lower).not.toContain('<embed');
    expect(lower).not.toContain('<base');
    expect(lower).not.toContain('rel="stylesheet"');
    expect(lower).not.toContain('http-equiv="refresh"');
    expect(lower).not.toContain('onload');
    expect(lower).not.toContain('onclick');
    expect(lower).not.toContain('onerror');
    expect(lower).not.toContain('javascript:');
    expect(sanitized).toContain('https://site.example/safe/page');
    expect(sanitized).toContain('https://site.example/post/images/pic.jpg');
  });

  it('extractAndStoreArticle saves extracted + sanitized raw HTML, indexes FTS5, and handles image caching modes (on/thumbnails/off)', async () => {
    const html = `
      <html>
        <head>
          <meta property="og:title" content="Offline Caching Guide" />
          <meta property="og:image" content="/img/hero.png" />
          <script>console.log('strip me from raw')</script>
        </head>
        <body>
          <article>
            <p>Offline readers should cache semantic article HTML locally, verify storage limits, and rewrite images for zero-network viewing.</p>
            <img src="/img/hero.png" alt="Hero" />
            <img src="/img/inline.jpg" alt="Inline" />
          </article>
        </body>
      </html>
    `;

    const fakeImg = new Uint8Array(2048).fill(7);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const u = String(input);
        if (u.endsWith('/img/hero.png')) {
          return createMockResponse(fakeImg, { url: u, headers: { 'content-type': 'image/png' } });
        }
        if (u.endsWith('/img/inline.jpg')) {
          return createMockResponse(fakeImg, { url: u, headers: { 'content-type': 'image/jpeg' } });
        }
        return createMockResponse(html, { url: 'https://final.example.com/guide' });
      })
    );

    // 1. Mode 'on' + 'reader_plus_raw'
    const onRecord = await extractAndStoreArticle(
      100,
      'https://short.example.com/1',
      { ...defaultOpts, imageCaching: 'on', articleMode: 'reader_plus_raw' },
      fileStorage,
      undefined,
      db
    );
    expect(onRecord.status).toBe('cached');
    expect(onRecord.final_url).toBe('https://final.example.com/guide');
    expect(onRecord.extracted_html_path).toBe('articles/100.extracted.html');
    expect(onRecord.raw_html_path).toBe('articles/100.raw.html');
    expect(onRecord.hero_image_path).toBe('images/100/hero.png');
    expect(onRecord.image_bytes_size).toBe(4096);

    const extractedOn = await fileStorage.readText('articles/100.extracted.html');
    expect(extractedOn).toContain('file://');
    expect(extractedOn).not.toContain('https://final.example.com/img/');

    const rawSaved = await fileStorage.readText('articles/100.raw.html');
    expect(rawSaved.toLowerCase()).not.toContain('<script');

    const ftsHits = await searchRepo.searchOffline('zero-network', 10, db);
    expect(ftsHits.some((h) => h.source === 'article' && h.story_id === 100)).toBe(true);

    // 2. Mode 'thumbnails' + 'reader' (only hero kept, inline stripped, no raw HTML)
    await storiesRepo.upsertStories([{ id: 101, title: 'Thumb test', author: 'op', time: 1000 }], db);
    const thumbRecord = await extractAndStoreArticle(
      101,
      'https://short.example.com/2',
      { ...defaultOpts, imageCaching: 'thumbnails', articleMode: 'reader' },
      fileStorage,
      undefined,
      db
    );
    expect(thumbRecord.status).toBe('cached');
    expect(thumbRecord.raw_html_path).toBeNull();
    expect(thumbRecord.image_bytes_size).toBe(2048);
    const extractedThumb = await fileStorage.readText('articles/101.extracted.html');
    expect(extractedThumb).toContain('images/101/hero.png');
    expect(extractedThumb).not.toContain('inline.jpg');

    // 3. Mode 'off' (strips all <img> tags, zero image fetches)
    const fetchMock = vi.mocked(fetch);
    const callsBeforeOff = fetchMock.mock.calls.length;
    await storiesRepo.upsertStories([{ id: 102, title: 'Text only test', author: 'op', time: 1000 }], db);
    const offRecord = await extractAndStoreArticle(
      102,
      'https://short.example.com/3',
      { ...defaultOpts, imageCaching: 'off', articleMode: 'reader' },
      fileStorage,
      undefined,
      db
    );
    expect(offRecord.status).toBe('cached');
    expect(offRecord.image_bytes_size).toBe(0);
    expect(offRecord.hero_image_path).toBeNull();
    expect(fetchMock.mock.calls.length - callsBeforeOff).toBe(1);
    const extractedOff = await fileStorage.readText('articles/102.extracted.html');
    expect(extractedOff.toLowerCase()).not.toContain('<img');
  });

  it('enforces streaming perArticleMaxBytes even when Content-Length header is omitted', async () => {
    let chunksPulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled++;
        controller.enqueue(new Uint8Array(600).fill(65));
        if (chunksPulled >= 10) controller.close();
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        createMockResponse(stream, {
          status: 200,
          url: 'https://huge.example.com/stream',
          headers: { 'content-type': 'text/html' }, // intentionally omit content-length
        })
      )
    );

    const record = await extractAndStoreArticle(
      100,
      'https://huge.example.com/stream',
      { ...defaultOpts, perArticleMaxBytes: 1500 },
      fileStorage,
      undefined,
      db
    );

    expect(record.status).toBe('failed');
    expect(record.error_message).toMatch(/exceeds size limit/i);
    expect(chunksPulled).toBeLessThan(10);
  });

  it('handles PDF, strict GitHub repo root vs subpaths, ArXiv, YouTube, HTTP 403, and timeout cleanly', async () => {
    // 1. PDF
    await storiesRepo.upsertStories(
      [
        { id: 201, title: 'PDF Paper', author: 'a', time: 1000 },
        { id: 202, title: 'Oversize PDF', author: 'a', time: 1000 },
        { id: 203, title: 'GitHub Root', author: 'a', time: 1000 },
        { id: 204, title: 'GitHub Issue', author: 'a', time: 1000 },
        { id: 205, title: 'ArXiv Paper', author: 'a', time: 1000 },
        { id: 206, title: 'YouTube Talk', author: 'a', time: 1000 },
        { id: 207, title: 'Paywall 403', author: 'a', time: 1000 },
        { id: 208, title: 'Timeout Site', author: 'a', time: 1000 },
      ],
      db
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const u = String(input);
        if (u === 'https://example.com/whitepaper.pdf') {
          return createMockResponse(new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]), {
            url: u,
            headers: { 'content-type': 'application/pdf' },
          });
        }
        if (u === 'https://example.com/huge.pdf') {
          return createMockResponse(new Uint8Array(5000), {
            url: u,
            headers: { 'content-type': 'application/pdf', 'content-length': '5000' },
          });
        }
        if (u === 'https://raw.githubusercontent.com/expo/expo/HEAD/README.md') {
          return createMockResponse('# Expo Framework\n\nBuild **universal** apps with React.', {
            url: u,
            headers: { 'content-type': 'text/plain' },
          });
        }
        if (u === 'https://github.com/expo/expo/issues/99') {
          return createMockResponse(
            '<html><head><title>Issue #99</title></head><body><article><p>Bug report details for offline mode crash reproduction.</p></article></body></html>',
            { url: u }
          );
        }
        if (u === 'https://arxiv.org/abs/2401.12345') {
          return createMockResponse(
            `<html><head>
              <meta name="citation_title" content="Efficient Local Indexing" />
              <meta name="citation_author" content="Alice Smith" />
              <meta name="citation_author" content="Bob Jones" />
            </head><body>
              <div class="dateline">[Submitted on 15 Jan 2024]</div>
              <blockquote class="abstract">Abstract: We present a compact FTS5 architecture.</blockquote>
            </body></html>`,
            { url: u }
          );
        }
        if (u.startsWith('https://www.youtube.com/oembed')) {
          return createMockResponse(
            JSON.stringify({
              title: 'SQLite at Scale',
              author_name: 'DB Conf',
              thumbnail_url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
            }),
            { url: u, headers: { 'content-type': 'application/json' } }
          );
        }
        if (u === 'https://www.youtube.com/watch?v=abc') {
          return createMockResponse(
            '<html><head><meta property="og:description" content="Talk about SQLite WAL internals." /></head></html>',
            { url: u }
          );
        }
        if (u === 'https://i.ytimg.com/vi/abc/hqdefault.jpg') {
          return createMockResponse(new Uint8Array(1500).fill(3), {
            url: u,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        if (u === 'https://paywall.example.com/article') {
          return createMockResponse('Forbidden', { status: 403, url: u });
        }
        if (u === 'https://slow.example.com/hang') {
          return await new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('Aborted'));
            });
          });
        }
        return createMockResponse('Not found', { status: 404, url: u });
      })
    );

    const pdfOk = await extractAndStoreArticle(201, 'https://example.com/whitepaper.pdf', defaultOpts, fileStorage, undefined, db);
    expect(pdfOk.status).toBe('cached');
    expect(pdfOk.content_type).toBe('pdf');
    expect(await fileStorage.exists('pdfs/201.pdf')).toBe(true);

    const pdfBig = await extractAndStoreArticle(
      202,
      'https://example.com/huge.pdf',
      { ...defaultOpts, perArticleMaxBytes: 1000 },
      fileStorage,
      undefined,
      db
    );
    expect(pdfBig.status).toBe('unsupported');
    expect(pdfBig.content_type).toBe('pdf');

    const ghRoot = await extractAndStoreArticle(203, 'https://github.com/expo/expo', defaultOpts, fileStorage, undefined, db);
    expect(ghRoot.status).toBe('cached');
    expect(ghRoot.content_type).toBe('github');
    expect(ghRoot.plain_text).toContain('Build universal apps');

    const ghIssue = await extractAndStoreArticle(204, 'https://github.com/expo/expo/issues/99', defaultOpts, fileStorage, undefined, db);
    expect(ghIssue.status).toBe('cached');
    expect(ghIssue.content_type).toBe('html');
    expect(ghIssue.plain_text).toContain('Bug report details');

    const arxiv = await extractAndStoreArticle(205, 'https://arxiv.org/pdf/2401.12345.pdf', defaultOpts, fileStorage, undefined, db);
    expect(arxiv.status).toBe('cached');
    expect(arxiv.content_type).toBe('arxiv');
    expect(arxiv.title).toBe('Efficient Local Indexing');
    expect(arxiv.byline).toBe('Alice Smith, Bob Jones');
    expect(arxiv.plain_text).toContain('compact FTS5 architecture');

    const yt = await extractAndStoreArticle(206, 'https://www.youtube.com/watch?v=abc', defaultOpts, fileStorage, undefined, db);
    expect(yt.status).toBe('cached');
    expect(yt.content_type).toBe('video');
    expect(yt.title).toBe('SQLite at Scale');
    expect(yt.byline).toBe('DB Conf');
    expect(yt.hero_image_path).toBe('images/206/hero.jpg');

    const forbidden = await extractAndStoreArticle(207, 'https://paywall.example.com/article', defaultOpts, fileStorage, undefined, db);
    expect(forbidden.status).toBe('failed');
    expect(forbidden.http_status).toBe(403);
    expect(forbidden.error_message).toContain('403');
    expect(await articlesRepo.getArticleByStoryId(207, db)).toMatchObject({ status: 'failed', http_status: 403 });

    const timedOut = await extractAndStoreArticle(
      208,
      'https://slow.example.com/hang',
      { ...defaultOpts, timeoutMs: 30 },
      fileStorage,
      undefined,
      db
    );
    expect(timedOut.status).toBe('failed');
    expect(timedOut.error_message).toMatch(/timed out/i);
  });
});
