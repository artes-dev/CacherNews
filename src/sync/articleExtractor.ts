import * as DomUtils from 'domutils';
import type { ChildNode, Document, Element } from 'domhandler';
import { isTag, isText } from 'domhandler';
import { parseDocument } from 'htmlparser2';
import { createLinkedTimeoutSignal, withRaceDeadline } from '../api/algoliaClient';
import { getDb } from '../db/client';
import { articlesRepo } from '../db/repositories';
import type { ArticleContentType, ArticleInput, ArticleRecord, DbExecutor } from '../db/types';
import { AbortError } from '../utils/concurrencyPool';
import type { FileStorageAdapter } from '../utils/fileStorage';
import { decodeHtmlEntities, htmlToPlainText } from '../utils/htmlParser';
import { estimateReadTime, formatBytes } from '../utils/timeFormat';
import { classifyUrl, isGitHubRepoRoot } from '../utils/urlNormalizer';
import type { ExtractorOptions } from './types';

const DEFAULT_USER_AGENT = 'CacherNews/1.0 (+https://github.com/cachernews)';
const SAFE_URI_ALLOWLIST = /^(https?:|mailto:|file:|#|\/|data:image\/)/i;

const BOILERPLATE_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'iframe',
  'object',
  'embed',
  'form',
  'nav',
  'footer',
  'aside',
  'dialog',
  'template',
  'base',
  'meta',
  'link',
]);

const BOILERPLATE_CLASS_RE =
  /(?:^|[\s_-])(cookie|consent|gdpr|banner|sidebar|promo|advert|ad-slot|adsense|social-share|share-buttons|related-posts|newsletter|subscribe|popup|modal|comments?-section|disqus)(?:$|[\s_-])/i;

const POSITIVE_CONTAINER_RE =
  /(?:article|post|entry|content|story|markdown-body|prose|main-body|blog-post)/i;

const NEGATIVE_CONTAINER_RE =
  /(?:comment|sidebar|nav|footer|header|menu|breadcrumb|widget|social|share|related|promo|advert)/i;

const ALLOWED_IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif']);

function hashUrlHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${part1}${part2}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeUriAttr(raw: string | undefined, baseUrl?: string): string | null {
  if (!raw) return null;
  const decoded = decodeHtmlEntities(raw).trim();
  if (!decoded) return null;
  const schemeProbe = decoded.replace(/[\u0000-\u0020]+/g, '');
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(schemeProbe);

  if (hasScheme) {
    return SAFE_URI_ALLOWLIST.test(schemeProbe) ? decoded : null;
  }
  if (decoded.startsWith('#')) {
    return decoded;
  }
  if (decoded.startsWith('//')) {
    if (!baseUrl) return null;
    try {
      const resolved = new URL(decoded, baseUrl).toString();
      return SAFE_URI_ALLOWLIST.test(resolved) ? resolved : null;
    } catch {
      return null;
    }
  }
  if (baseUrl) {
    try {
      const resolved = new URL(decoded, baseUrl).toString();
      return SAFE_URI_ALLOWLIST.test(resolved) ? resolved : null;
    } catch {
      return null;
    }
  }
  return SAFE_URI_ALLOWLIST.test(decoded) || !schemeProbe.includes(':') ? decoded : null;
}

function resolveUrlSafe(raw: string | undefined, baseUrl: string): string | null {
  if (!raw) return null;
  const decoded = decodeHtmlEntities(raw).trim();
  if (!decoded || decoded.startsWith('#')) return null;
  const schemeProbe = decoded.replace(/[\u0000-\u0020]+/g, '');
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(schemeProbe)) {
    if (/^data:image\//i.test(schemeProbe)) {
      return decoded;
    }
    if (!/^https?:/i.test(schemeProbe)) {
      return null;
    }
  }
  try {
    const resolved = new URL(decoded, baseUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return resolved.toString();
    }
    return null;
  } catch {
    return null;
  }
}

class OversizeError extends Error {
  readonly bytesRead: number;
  readonly httpStatus: number;

  constructor(maxBytes: number, bytesRead: number, httpStatus: number) {
    super(`Article exceeds size limit (${formatBytes(maxBytes)})`);
    this.name = 'OversizeError';
    this.bytesRead = bytesRead;
    this.httpStatus = httpStatus;
  }
}

class HttpStatusError extends Error {
  readonly httpStatus: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpStatusError';
    this.httpStatus = status;
  }
}

function formatHttpErrorMessage(status: number): string {
  if (status === 401) return 'Unauthorized / Paywalled (HTTP 401)';
  if (status === 402) return 'Paywalled content (HTTP 402)';
  if (status === 403) return 'Access forbidden / Blocked (HTTP 403)';
  if (status === 404) return 'Page not found (HTTP 404)';
  if (status === 429) return 'Rate limited (HTTP 429)';
  return `HTTP error ${status}`;
}

async function fetchBytesWithCap(
  url: string,
  options: { timeoutMs: number; maxBytes: number; userAgent?: string; accept?: string },
  externalSignal?: AbortSignal
): Promise<{ bytes: Uint8Array; finalUrl: string; contentType: string; status: number }> {
  const startedAt = Date.now();
  const linked = createLinkedTimeoutSignal(options.timeoutMs, externalSignal);
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const remainingMs = () => Math.max(1, options.timeoutMs - (Date.now() - startedAt));

  try {
    const res = await withRaceDeadline(
      fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': options.userAgent ?? DEFAULT_USER_AGENT,
          Accept: options.accept ?? 'text/html,application/xhtml+xml,application/pdf,*/*;q=0.8',
        },
        signal: linked.signal,
      }),
      remainingMs(),
      `Request timed out after ${Math.round(options.timeoutMs / 1000)}s`,
      externalSignal
    );

    const finalUrl = res.url || url;
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();

    if (!res.ok) {
      throw new HttpStatusError(res.status, formatHttpErrorMessage(res.status));
    }

    const contentLengthRaw = res.headers.get('content-length');
    if (contentLengthRaw) {
      const parsedLen = Number.parseInt(contentLengthRaw, 10);
      if (Number.isFinite(parsedLen) && parsedLen > options.maxBytes) {
        await res.body?.cancel?.().catch(() => {});
        throw new OversizeError(options.maxBytes, parsedLen, res.status);
      }
    }

    const body = res.body;
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader();
      activeReader = reader;
      const chunks: Uint8Array[] = [];
      let total = 0;

      while (true) {
        if (externalSignal?.aborted) {
          await reader.cancel().catch(() => {});
          throw new AbortError('Article download aborted');
        }
        const { done, value } = await withRaceDeadline(
          reader.read(),
          remainingMs(),
          `Request timed out after ${Math.round(options.timeoutMs / 1000)}s`,
          externalSignal
        );
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > options.maxBytes) {
            await reader.cancel().catch(() => {});
            throw new OversizeError(options.maxBytes, total, res.status);
          }
          chunks.push(value);
        }
      }
      activeReader = null;

      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { bytes: merged, finalUrl, contentType, status: res.status };
    }

    if (typeof res.arrayBuffer === 'function') {
      const buf = await withRaceDeadline(
        res.arrayBuffer(),
        remainingMs(),
        `Request timed out after ${Math.round(options.timeoutMs / 1000)}s`,
        externalSignal
      );
      const arr = new Uint8Array(buf);
      if (arr.byteLength > options.maxBytes) {
        throw new OversizeError(options.maxBytes, arr.byteLength, res.status);
      }
      return { bytes: arr, finalUrl, contentType, status: res.status };
    }

    const text = await withRaceDeadline(
      res.text(),
      remainingMs(),
      `Request timed out after ${Math.round(options.timeoutMs / 1000)}s`,
      externalSignal
    );
    const encoded = new TextEncoder().encode(text);
    if (encoded.byteLength > options.maxBytes) {
      throw new OversizeError(options.maxBytes, encoded.byteLength, res.status);
    }
    return { bytes: encoded, finalUrl, contentType, status: res.status };
  } catch (err) {
    if (activeReader) {
      await activeReader.cancel().catch(() => {});
      activeReader = null;
    }
    if (externalSignal?.aborted) {
      throw new AbortError('Article download aborted');
    }
    if (err instanceof OversizeError || err instanceof HttpStatusError || err instanceof AbortError) {
      throw err;
    }
    if (linked.didTimeout()) {
      throw new Error(`Request timed out after ${Math.round(options.timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    linked.cleanup();
  }
}

export function sanitizeRawHtml(rawHtml: string, baseUrl?: string): string {
  const doc = parseDocument(rawHtml);

  const stripDangerous = (nodes: ChildNode[]) => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i]!;
      if (!isTag(node)) continue;
      const tag = node.name.toLowerCase();

      if (
        tag === 'script' ||
        tag === 'iframe' ||
        tag === 'object' ||
        tag === 'embed' ||
        tag === 'base'
      ) {
        DomUtils.removeElement(node);
        continue;
      }

      if (tag === 'link') {
        const rel = (node.attribs.rel ?? '').toLowerCase();
        if (rel.includes('stylesheet') || rel.includes('preload') || rel.includes('modulepreload')) {
          DomUtils.removeElement(node);
          continue;
        }
      }

      if (tag === 'meta') {
        const httpEquiv = (node.attribs['http-equiv'] ?? '').toLowerCase();
        if (httpEquiv === 'refresh') {
          DomUtils.removeElement(node);
          continue;
        }
      }

      for (const attrName of Object.keys(node.attribs)) {
        const lowerAttr = attrName.toLowerCase();
        if (lowerAttr.startsWith('on') || lowerAttr === 'formaction' || lowerAttr === 'srcdoc') {
          delete node.attribs[attrName];
          continue;
        }
        const val = node.attribs[attrName] ?? '';
        if (
          lowerAttr === 'href' ||
          lowerAttr === 'src' ||
          lowerAttr === 'action' ||
          lowerAttr === 'poster' ||
          lowerAttr === 'data'
        ) {
          const safe = sanitizeUriAttr(val, baseUrl);
          if (safe) {
            node.attribs[attrName] = safe;
          } else {
            delete node.attribs[attrName];
          }
        }
      }

      if (node.children.length > 0) {
        stripDangerous(node.children);
      }
    }
  };

  stripDangerous(doc.children);
  return DomUtils.getOuterHTML(doc);
}

function getAttr(el: Element, name: string): string | undefined {
  for (const [k, v] of Object.entries(el.attribs)) {
    if (k.toLowerCase() === name.toLowerCase()) return v;
  }
  return undefined;
}

function findMetaContent(doc: Document, names: string[]): string | null {
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  const metas = DomUtils.findAll((el) => el.name.toLowerCase() === 'meta', doc.children);
  for (const meta of metas) {
    const key = (getAttr(meta, 'property') ?? getAttr(meta, 'name') ?? '').toLowerCase();
    if (wanted.has(key)) {
      const content = getAttr(meta, 'content')?.trim();
      if (content) return decodeHtmlEntities(content);
    }
  }
  return null;
}

function cleanTextWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function getElementTextLength(el: Element): number {
  return cleanTextWhitespace(DomUtils.textContent(el)).length;
}

function getLinkDensity(el: Element): number {
  const totalLen = getElementTextLength(el);
  if (totalLen === 0) return 0;
  const links = DomUtils.findAll((child) => child.name.toLowerCase() === 'a', el.children);
  let linkLen = 0;
  for (const a of links) {
    linkLen += getElementTextLength(a);
  }
  return linkLen / totalLen;
}

function removeBoilerplateNodes(doc: Document): void {
  const walk = (nodes: ChildNode[]) => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i]!;
      if (!isTag(node)) continue;
      const tag = node.name.toLowerCase();

      if (BOILERPLATE_TAGS.has(tag)) {
        DomUtils.removeElement(node);
        continue;
      }

      if (tag !== 'body' && tag !== 'html' && tag !== 'article' && tag !== 'main') {
        const classAndId = `${node.attribs.class ?? ''} ${node.attribs.id ?? ''}`;
        if (BOILERPLATE_CLASS_RE.test(classAndId)) {
          const hasMainInside = DomUtils.findOne(
            (c) => {
              const t = c.name.toLowerCase();
              return t === 'article' || t === 'main';
            },
            node.children,
            true
          );
          if (!hasMainInside) {
            DomUtils.removeElement(node);
            continue;
          }
        }
      }

      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(doc.children);
}

function scoreCandidate(el: Element): number {
  const tag = el.name.toLowerCase();
  let score = 0;
  if (tag === 'article') score += 30;
  else if (tag === 'main' || el.attribs.role?.toLowerCase() === 'main') score += 25;
  else if (tag === 'section') score += 8;
  else if (tag === 'div') score += 5;

  const classAndId = `${el.attribs.class ?? ''} ${el.attribs.id ?? ''}`;
  if (POSITIVE_CONTAINER_RE.test(classAndId)) score += 25;
  if (NEGATIVE_CONTAINER_RE.test(classAndId)) score -= 25;

  const paragraphs = DomUtils.findAll(
    (child) => {
      const t = child.name.toLowerCase();
      return t === 'p' || t === 'pre' || t === 'blockquote';
    },
    el.children
  );

  let paragraphScore = 0;
  for (const p of paragraphs) {
    const len = getElementTextLength(p);
    if (len < 25) continue;
    const commas = (DomUtils.textContent(p).match(/,/g) ?? []).length;
    paragraphScore += Math.min(len / 40, 12) + Math.min(commas, 4);
  }

  if (paragraphs.length === 0) {
    const rawLen = getElementTextLength(el);
    paragraphScore += Math.min(rawLen / 120, 15);
  }

  const density = getLinkDensity(el);
  if (density > 0.6) {
    paragraphScore *= 0.25;
  } else {
    paragraphScore *= 1 - density * 0.7;
  }

  return score + paragraphScore;
}

export interface ExtractedArticleContent {
  title: string | null;
  byline: string | null;
  excerpt: string | null;
  heroImageUrl: string | null;
  inlineImageUrls: string[];
  contentHtml: string;
  plainText: string;
  wordCount: number;
  readTimeMinutes: number;
}

export function extractReadableFromHtml(html: string, baseUrl: string): ExtractedArticleContent {
  const doc = parseDocument(html);

  const ogTitle = findMetaContent(doc, ['og:title', 'twitter:title']);
  const titleEl = DomUtils.findOne((el) => el.name.toLowerCase() === 'title', doc.children, true);
  const h1El = DomUtils.findOne((el) => el.name.toLowerCase() === 'h1', doc.children, true);
  const title =
    ogTitle ??
    (h1El ? cleanTextWhitespace(DomUtils.textContent(h1El)) : null) ??
    (titleEl ? cleanTextWhitespace(DomUtils.textContent(titleEl)) : null) ??
    null;

  const metaAuthor = findMetaContent(doc, ['author', 'article:author', 'twitter:creator']);
  const bylineEl = DomUtils.findOne(
    (el) => {
      const cls = (el.attribs.class ?? '').toLowerCase();
      const rel = (el.attribs.rel ?? '').toLowerCase();
      return rel === 'author' || /\bbyline\b|\bauthor\b/.test(cls);
    },
    doc.children,
    true
  );
  const byline =
    metaAuthor ??
    (bylineEl ? cleanTextWhitespace(DomUtils.textContent(bylineEl)).slice(0, 140) || null : null);

  const metaDesc = findMetaContent(doc, ['og:description', 'twitter:description', 'description']);
  const heroRaw = findMetaContent(doc, ['og:image', 'twitter:image', 'twitter:image:src']);
  const heroImageUrl = resolveUrlSafe(heroRaw ?? undefined, baseUrl);

  removeBoilerplateNodes(doc);

  const candidates = DomUtils.findAll((el) => {
    const tag = el.name.toLowerCase();
    return (
      tag === 'article' ||
      tag === 'main' ||
      tag === 'section' ||
      tag === 'div' ||
      el.attribs.role?.toLowerCase() === 'main'
    );
  }, doc.children);

  let bestEl: Element | null = null;
  let bestScore = -Infinity;
  for (const el of candidates) {
    const s = scoreCandidate(el);
    if (s > bestScore) {
      bestScore = s;
      bestEl = el;
    }
  }

  if (!bestEl) {
    bestEl =
      DomUtils.findOne((el) => el.name.toLowerCase() === 'body', doc.children, true) ??
      candidates[0] ??
      null;
  }

  const inlineImageUrls: string[] = [];
  const seenImages = new Set<string>();

  if (bestEl) {
    const allElements = DomUtils.findAll(() => true, bestEl.children);
    for (const el of allElements) {
      const tag = el.name.toLowerCase();
      for (const attr of Object.keys(el.attribs)) {
        const lower = attr.toLowerCase();
        if (
          lower.startsWith('on') ||
          lower === 'style' ||
          lower === 'srcset' ||
          lower === 'formaction' ||
          lower === 'srcdoc'
        ) {
          delete el.attribs[attr];
        } else if (lower === 'action' || lower === 'poster' || lower === 'data') {
          const safe = sanitizeUriAttr(el.attribs[attr], baseUrl);
          if (safe) {
            el.attribs[attr] = safe;
          } else {
            delete el.attribs[attr];
          }
        }
      }

      if (tag === 'a') {
        const resolved = sanitizeUriAttr(el.attribs.href, baseUrl);
        if (resolved) {
          el.attribs.href = resolved;
        } else {
          delete el.attribs.href;
        }
      } else if (tag === 'img') {
        const rawSrc = el.attribs.src ?? el.attribs['data-src'] ?? el.attribs['data-original'];
        const resolved = resolveUrlSafe(rawSrc, baseUrl);
        if (resolved) {
          el.attribs.src = resolved;
          if (!seenImages.has(resolved)) {
            seenImages.add(resolved);
            inlineImageUrls.push(resolved);
          }
        } else {
          DomUtils.removeElement(el);
        }
      } else if (el.attribs.src !== undefined) {
        const safeSrc = sanitizeUriAttr(el.attribs.src, baseUrl);
        if (safeSrc) {
          el.attribs.src = safeSrc;
        } else {
          delete el.attribs.src;
        }
      }
    }
  }

  const contentHtml = bestEl ? DomUtils.getInnerHTML(bestEl).trim() : '';
  const plainText = htmlToPlainText(contentHtml);
  const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
  const readTimeMinutes = estimateReadTime(wordCount);

  let excerpt = metaDesc;
  if (!excerpt && plainText) {
    excerpt = plainText.length > 220 ? `${plainText.slice(0, 217).trim()}...` : plainText;
  }

  return {
    title,
    byline,
    excerpt,
    heroImageUrl: heroImageUrl ?? inlineImageUrls[0] ?? null,
    inlineImageUrls,
    contentHtml,
    plainText,
    wordCount,
    readTimeMinutes,
  };
}

function guessImageExt(url: string, contentType: string): string {
  if (contentType.includes('image/png')) return 'png';
  if (contentType.includes('image/webp')) return 'webp';
  if (contentType.includes('image/gif')) return 'gif';
  if (contentType.includes('image/avif')) return 'avif';
  if (contentType.includes('image/jpeg') || contentType.includes('image/jpg')) return 'jpg';
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const dotIdx = pathname.lastIndexOf('.');
    if (dotIdx >= 0) {
      const ext = pathname.slice(dotIdx + 1);
      if (ALLOWED_IMAGE_EXT.has(ext)) return ext === 'jpeg' ? 'jpg' : ext;
    }
  } catch {
    // ignore
  }
  return 'jpg';
}

async function downloadAndCacheImage(
  storyId: number,
  imageUrl: string,
  fileNameBase: string,
  remainingBudget: number,
  timeoutMs: number,
  fileStorage: FileStorageAdapter,
  signal?: AbortSignal
): Promise<{ relativePath: string; fileUri: string; bytes: number } | null> {
  if (remainingBudget <= 1024 || imageUrl.startsWith('data:')) {
    return null;
  }
  try {
    const cap = Math.min(remainingBudget, 2 * 1024 * 1024);
    const res = await fetchBytesWithCap(
      imageUrl,
      {
        timeoutMs: Math.min(timeoutMs, 8000),
        maxBytes: cap,
        accept: 'image/*,*/*;q=0.5',
      },
      signal
    );
    if (res.bytes.byteLength === 0) return null;
    const ext = guessImageExt(imageUrl, res.contentType);
    const relativePath = `images/${storyId}/${fileNameBase}.${ext}`;
    const written = await fileStorage.writeBytes(relativePath, res.bytes);
    return {
      relativePath,
      fileUri: fileStorage.resolveUri(relativePath),
      bytes: written,
    };
  } catch (err) {
    if (err instanceof AbortError) throw err;
    return null;
  }
}

async function applyImageCachingPolicy(
  storyId: number,
  contentHtml: string,
  heroImageUrl: string | null,
  options: ExtractorOptions,
  usedTextBytes: number,
  fileStorage: FileStorageAdapter,
  signal?: AbortSignal
): Promise<{ html: string; heroImagePath: string | null; imageBytesSize: number }> {
  const doc = parseDocument(contentHtml);
  const imgs = DomUtils.findAll((el) => el.name.toLowerCase() === 'img', doc.children);

  if (options.imageCaching === 'off') {
    for (const img of imgs) {
      DomUtils.removeElement(img);
    }
    return {
      html: DomUtils.getOuterHTML(doc),
      heroImagePath: null,
      imageBytesSize: 0,
    };
  }

  let budget = Math.max(0, options.perArticleMaxBytes - usedTextBytes);
  let totalImageBytes = 0;
  let heroImagePath: string | null = null;
  const cachedMap = new Map<string, string>();

  if (heroImageUrl && budget > 1024) {
    const cachedHero = await downloadAndCacheImage(
      storyId,
      heroImageUrl,
      'hero',
      budget,
      options.timeoutMs,
      fileStorage,
      signal
    );
    if (cachedHero) {
      heroImagePath = cachedHero.relativePath;
      totalImageBytes += cachedHero.bytes;
      budget -= cachedHero.bytes;
      cachedMap.set(heroImageUrl, cachedHero.fileUri);
    }
  }

  if (options.imageCaching === 'thumbnails') {
    for (const img of imgs) {
      const src = img.attribs.src;
      const localUri = src ? cachedMap.get(src) : undefined;
      if (localUri) {
        img.attribs.src = localUri;
      } else {
        DomUtils.removeElement(img);
      }
    }
    return {
      html: DomUtils.getOuterHTML(doc),
      heroImagePath,
      imageBytesSize: totalImageBytes,
    };
  }

  // 'on' mode: cache up to 24 inline images within budget
  const MAX_INLINE_IMAGES = 24;
  const totalInlineBudgeted = Math.min(imgs.length, MAX_INLINE_IMAGES);
  let cachedCount = 0;
  let processedImages = 0;
  for (const img of imgs) {
    const src = img.attribs.src;
    if (!src) {
      DomUtils.removeElement(img);
      continue;
    }
    if (src.startsWith('data:image/')) {
      continue;
    }
    const existingUri = cachedMap.get(src);
    if (existingUri) {
      img.attribs.src = existingUri;
      continue;
    }
    if (cachedCount >= MAX_INLINE_IMAGES || budget <= 1024) {
      DomUtils.removeElement(img);
      continue;
    }
    const cached = await downloadAndCacheImage(
      storyId,
      src,
      hashUrlHex(src),
      budget,
      options.timeoutMs,
      fileStorage,
      signal
    );
    processedImages++;
    if (totalInlineBudgeted > 0) {
      options.onProgress?.(0.6 + (Math.min(processedImages, totalInlineBudgeted) / totalInlineBudgeted) * 0.28);
    }
    if (cached) {
      cachedCount++;
      totalImageBytes += cached.bytes;
      budget -= cached.bytes;
      cachedMap.set(src, cached.fileUri);
      img.attribs.src = cached.fileUri;
      if (!heroImagePath) {
        heroImagePath = cached.relativePath;
      }
    } else {
      DomUtils.removeElement(img);
    }
  }

  return {
    html: DomUtils.getOuterHTML(doc),
    heroImagePath,
    imageBytesSize: totalImageBytes,
  };
}

function renderMarkdownLiteToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inCode = false;
  let codeLang = '';
  let codeLines: string[] = [];
  let listOpen = false;

  const flushList = () => {
    if (listOpen) {
      out.push('</ul>');
      listOpen = false;
    }
  };

  const formatInline = (line: string): string => {
    let escaped = escapeHtml(line);
    escaped = escaped.replace(
      /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,
      '<a href="$2">$1</a>'
    );
    escaped = escaped.replace(/`([^`]+)`/g, '<code>$1</code>');
    escaped = escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return escaped;
  };

  for (const line of lines) {
    const fence = line.match(/^```(\S*)/);
    if (fence) {
      flushList();
      if (!inCode) {
        inCode = true;
        codeLang = fence[1] ?? '';
        codeLines = [];
      } else {
        out.push(
          `<pre><code${codeLang ? ` class="language-${escapeHtml(codeLang)}"` : ''}>${escapeHtml(
            codeLines.join('\n')
          )}</code></pre>`
        );
        inCode = false;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushList();
      const level = heading[1]!.length;
      out.push(`<h${level}>${formatInline(heading[2]!)}</h${level}>`);
      continue;
    }

    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      if (!listOpen) {
        out.push('<ul>');
        listOpen = true;
      }
      out.push(`<li>${formatInline(bullet[1]!)}</li>`);
      continue;
    }

    if (line.trim().startsWith('>')) {
      flushList();
      out.push(`<blockquote><p>${formatInline(line.replace(/^\s*>\s?/, ''))}</p></blockquote>`);
      continue;
    }

    if (line.trim() === '') {
      flushList();
      continue;
    }

    flushList();
    out.push(`<p>${formatInline(line)}</p>`);
  }

  flushList();
  if (inCode && codeLines.length > 0) {
    out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }
  return out.join('\n');
}

function wrapArticleHtml(
  title: string | null,
  byline: string | null,
  contentHtml: string,
  heroImagePath?: string | null,
  fileStorage?: FileStorageAdapter
): string {
  const parts: string[] = ['<article>'];
  if (title) {
    parts.push(`<h1>${escapeHtml(title)}</h1>`);
  }
  if (byline) {
    parts.push(`<p class="byline">${escapeHtml(byline)}</p>`);
  }
  if (heroImagePath && fileStorage && !contentHtml.includes(heroImagePath)) {
    parts.push(`<figure><img src="${escapeHtml(fileStorage.resolveUri(heroImagePath))}" alt="" /></figure>`);
  }
  parts.push(contentHtml);
  parts.push('</article>');
  return parts.join('\n');
}

async function persistArticleInput(input: ArticleInput, db: DbExecutor): Promise<ArticleRecord> {
  await articlesRepo.upsertArticle(input, db);
  const saved = await articlesRepo.getArticleByStoryId(input.story_id, db);
  if (saved) return saved;
  return {
    story_id: input.story_id,
    url: input.url,
    final_url: input.final_url ?? null,
    status: input.status,
    content_type: input.content_type ?? 'html',
    title: input.title ?? null,
    byline: input.byline ?? null,
    excerpt: input.excerpt ?? null,
    hero_image_path: input.hero_image_path ?? null,
    extracted_html_path: input.extracted_html_path ?? null,
    raw_html_path: input.raw_html_path ?? null,
    plain_text: input.plain_text ?? '',
    word_count: input.word_count ?? 0,
    read_time_minutes: input.read_time_minutes ?? 0,
    bytes_size: input.bytes_size ?? 0,
    image_bytes_size: input.image_bytes_size ?? 0,
    error_message: input.error_message ?? null,
    http_status: input.http_status ?? null,
    fetched_at: input.fetched_at ?? Date.now(),
  };
}

async function handlePdfArticle(
  storyId: number,
  url: string,
  preFetched: { bytes: Uint8Array; finalUrl: string; contentType: string; status: number } | null,
  options: ExtractorOptions,
  fileStorage: FileStorageAdapter,
  db: DbExecutor,
  signal?: AbortSignal
): Promise<ArticleRecord> {
  try {
    const res =
      preFetched ??
      (await fetchBytesWithCap(
        url,
        {
          timeoutMs: options.timeoutMs,
          maxBytes: options.perArticleMaxBytes,
          userAgent: options.userAgent,
          accept: 'application/pdf,*/*',
        },
        signal
      ));

    const pdfPath = `pdfs/${storyId}.pdf`;
    const pdfBytes = await fileStorage.writeBytes(pdfPath, res.bytes);
    const filename = (() => {
      try {
        const parts = new URL(res.finalUrl).pathname.split('/').filter(Boolean);
        return parts[parts.length - 1] ?? `document-${storyId}.pdf`;
      } catch {
        return `document-${storyId}.pdf`;
      }
    })();

    const title = filename.replace(/\.pdf$/i, '');
    const summaryHtml = [
      '<article>',
      `<h1>${escapeHtml(title)}</h1>`,
      `<p><strong>PDF Document Cached Offline</strong> (${escapeHtml(formatBytes(pdfBytes))})</p>`,
      `<p>Source URL: <a href="${escapeHtml(res.finalUrl)}">${escapeHtml(res.finalUrl)}</a></p>`,
      `<p>Saved locally at: <code>${escapeHtml(pdfPath)}</code></p>`,
      '</article>',
    ].join('\n');

    const extractedPath = `articles/${storyId}.extracted.html`;
    const htmlBytes = await fileStorage.writeText(extractedPath, summaryHtml);
    const plainText = `${title} PDF Document Cached Offline ${formatBytes(pdfBytes)} ${res.finalUrl}`;

    return await persistArticleInput(
      {
        story_id: storyId,
        url,
        final_url: res.finalUrl,
        status: 'cached',
        content_type: 'pdf',
        title,
        excerpt: `PDF cached (${formatBytes(pdfBytes)})`,
        extracted_html_path: extractedPath,
        plain_text: plainText,
        word_count: plainText.split(/\s+/).length,
        read_time_minutes: 1,
        bytes_size: pdfBytes + htmlBytes,
        image_bytes_size: 0,
        http_status: res.status,
      },
      db
    );
  } catch (err) {
    if (err instanceof AbortError) throw err;
    if (err instanceof OversizeError) {
      return await persistArticleInput(
        {
          story_id: storyId,
          url,
          status: 'unsupported',
          content_type: 'pdf',
          error_message: err.message,
          http_status: err.httpStatus,
        },
        db
      );
    }
    const httpStatus = err instanceof HttpStatusError ? err.httpStatus : null;
    return await persistArticleInput(
      {
        story_id: storyId,
        url,
        status: 'failed',
        content_type: 'pdf',
        error_message: err instanceof Error ? err.message : 'PDF download failed',
        http_status: httpStatus,
      },
      db
    );
  }
}

async function handleGitHubRepoArticle(
  storyId: number,
  url: string,
  options: ExtractorOptions,
  fileStorage: FileStorageAdapter,
  db: DbExecutor,
  signal?: AbortSignal
): Promise<ArticleRecord> {
  const parsed = new URL(url);
  const parts = parsed.pathname.split('/').filter(Boolean);
  const owner = parts[0] ?? '';
  const repo = parts[1] ?? '';

  const rawCandidates = [
    `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md`,
    `https://raw.githubusercontent.com/${owner}/${repo}/main/README.md`,
    `https://raw.githubusercontent.com/${owner}/${repo}/master/README.md`,
  ];

  for (const rawUrl of rawCandidates) {
    try {
      const res = await fetchBytesWithCap(
        rawUrl,
        {
          timeoutMs: options.timeoutMs,
          maxBytes: options.perArticleMaxBytes,
          userAgent: options.userAgent,
          accept: 'text/plain,text/markdown,*/*',
        },
        signal
      );
      const md = new TextDecoder('utf-8', { fatal: false }).decode(res.bytes);
      if (md.trim().length > 0) {
        const bodyHtml = renderMarkdownLiteToHtml(md);
        const title = `${owner}/${repo}`;
        const wrapped = wrapArticleHtml(title, `GitHub Repository`, bodyHtml);
        const extractedPath = `articles/${storyId}.extracted.html`;
        const bytesSize = await fileStorage.writeText(extractedPath, wrapped);
        const plainText = htmlToPlainText(wrapped);
        const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;

        return await persistArticleInput(
          {
            story_id: storyId,
            url,
            final_url: res.finalUrl,
            status: 'cached',
            content_type: 'github',
            title,
            byline: owner,
            excerpt: plainText.slice(0, 220),
            extracted_html_path: extractedPath,
            plain_text: plainText,
            word_count: wordCount,
            read_time_minutes: estimateReadTime(wordCount),
            bytes_size: bytesSize,
            image_bytes_size: 0,
            http_status: res.status,
          },
          db
        );
      }
    } catch (err) {
      if (err instanceof AbortError) throw err;
      // Try next candidate or fall back to GitHub HTML page
    }
  }

  // Fallback: fetch GitHub HTML page and extract #readme / markdown-body
  return await handleGenericHtmlArticle(storyId, url, options, fileStorage, db, 'github', signal);
}

async function handleArxivArticle(
  storyId: number,
  url: string,
  options: ExtractorOptions,
  fileStorage: FileStorageAdapter,
  db: DbExecutor,
  signal?: AbortSignal
): Promise<ArticleRecord> {
  const parsed = new URL(url);
  let targetUrl = url;
  if (parsed.pathname.startsWith('/pdf/')) {
    const paperId = parsed.pathname.replace(/^\/pdf\//, '').replace(/\.pdf$/i, '');
    targetUrl = `https://arxiv.org/abs/${paperId}`;
  }

  try {
    const res = await fetchBytesWithCap(
      targetUrl,
      {
        timeoutMs: options.timeoutMs,
        maxBytes: options.perArticleMaxBytes,
        userAgent: options.userAgent,
      },
      signal
    );
    const html = new TextDecoder('utf-8', { fatal: false }).decode(res.bytes);
    const doc = parseDocument(html);

    const titleMeta = findMetaContent(doc, ['citation_title', 'og:title']);
    const titleEl = DomUtils.findOne(
      (el) => el.name.toLowerCase() === 'h1' && (el.attribs.class ?? '').includes('title'),
      doc.children,
      true
    );
    const title =
      titleMeta ??
      (titleEl
        ? cleanTextWhitespace(DomUtils.textContent(titleEl)).replace(/^Title:\s*/i, '')
        : null);

    const authorNodes = DomUtils.findAll(
      (el) => el.name.toLowerCase() === 'meta' && getAttr(el, 'name') === 'citation_author',
      doc.children
    );
    const authors = authorNodes
      .map((m) => getAttr(m, 'content')?.trim() ?? '')
      .filter(Boolean);
    const byline = authors.length > 0 ? authors.join(', ') : null;

    const absEl = DomUtils.findOne(
      (el) => (el.attribs.class ?? '').includes('abstract'),
      doc.children,
      true
    );
    const abstractText = absEl
      ? cleanTextWhitespace(DomUtils.textContent(absEl)).replace(/^Abstract:\s*/i, '')
      : findMetaContent(doc, ['citation_abstract', 'og:description']) ?? '';

    const datelineEl = DomUtils.findOne(
      (el) => (el.attribs.class ?? '').includes('dateline'),
      doc.children,
      true
    );
    const dateline = datelineEl ? cleanTextWhitespace(DomUtils.textContent(datelineEl)) : '';

    const contentHtml = [
      dateline ? `<p><em>${escapeHtml(dateline)}</em></p>` : '',
      `<h2>Abstract</h2>`,
      `<p>${escapeHtml(abstractText)}</p>`,
      `<p><a href="${escapeHtml(res.finalUrl)}">arXiv Abstract Page</a></p>`,
    ]
      .filter(Boolean)
      .join('\n');

    const wrapped = wrapArticleHtml(title, byline, contentHtml);
    const extractedPath = `articles/${storyId}.extracted.html`;
    const bytesSize = await fileStorage.writeText(extractedPath, wrapped);
    let rawHtmlPath: string | null = null;
    let rawBytes = 0;
    if (options.articleMode === 'reader_plus_raw') {
      rawHtmlPath = `articles/${storyId}.raw.html`;
      rawBytes = await fileStorage.writeText(rawHtmlPath, sanitizeRawHtml(html, res.finalUrl));
    }

    const plainText = htmlToPlainText(wrapped);
    const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;

    return await persistArticleInput(
      {
        story_id: storyId,
        url,
        final_url: res.finalUrl,
        status: 'cached',
        content_type: 'arxiv',
        title,
        byline,
        excerpt: abstractText.slice(0, 220),
        extracted_html_path: extractedPath,
        raw_html_path: rawHtmlPath,
        plain_text: plainText,
        word_count: wordCount,
        read_time_minutes: estimateReadTime(wordCount),
        bytes_size: bytesSize + rawBytes,
        image_bytes_size: 0,
        http_status: res.status,
      },
      db
    );
  } catch (err) {
    if (err instanceof AbortError) throw err;
    return await persistArticleInput(
      {
        story_id: storyId,
        url,
        status: 'failed',
        content_type: 'arxiv',
        error_message: err instanceof Error ? err.message : 'ArXiv extraction failed',
        http_status: err instanceof HttpStatusError ? err.httpStatus : null,
      },
      db
    );
  }
}

async function handleYouTubeArticle(
  storyId: number,
  url: string,
  options: ExtractorOptions,
  fileStorage: FileStorageAdapter,
  db: DbExecutor,
  signal?: AbortSignal
): Promise<ArticleRecord> {
  let title: string | null = null;
  let byline: string | null = null;
  let description = '';
  let thumbnailUrl: string | null = null;
  let finalUrl = url;
  let httpStatus: number | null = null;

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`;
    const oembedRes = await fetchBytesWithCap(
      oembedUrl,
      {
        timeoutMs: Math.min(options.timeoutMs, 8000),
        maxBytes: 256 * 1024,
        userAgent: options.userAgent,
        accept: 'application/json',
      },
      signal
    );
    const json = JSON.parse(new TextDecoder().decode(oembedRes.bytes)) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };
    title = json.title ?? null;
    byline = json.author_name ?? null;
    thumbnailUrl = json.thumbnail_url ?? null;
    httpStatus = oembedRes.status;
  } catch (err) {
    if (err instanceof AbortError) throw err;
  }

  try {
    const pageRes = await fetchBytesWithCap(
      url,
      {
        timeoutMs: options.timeoutMs,
        maxBytes: options.perArticleMaxBytes,
        userAgent: options.userAgent,
      },
      signal
    );
    finalUrl = pageRes.finalUrl;
    httpStatus = pageRes.status;
    const html = new TextDecoder('utf-8', { fatal: false }).decode(pageRes.bytes);
    const doc = parseDocument(html);
    title = title ?? findMetaContent(doc, ['og:title', 'twitter:title', 'title']);
    description = findMetaContent(doc, ['og:description', 'description']) ?? '';
    thumbnailUrl = thumbnailUrl ?? findMetaContent(doc, ['og:image', 'twitter:image']);
    if (!byline) {
      const linkAuthor = DomUtils.findOne(
        (el) => el.name.toLowerCase() === 'link' && getAttr(el, 'itemprop') === 'name',
        doc.children,
        true
      );
      byline = linkAuthor ? getAttr(linkAuthor, 'content') ?? null : null;
    }
  } catch (err) {
    if (err instanceof AbortError) throw err;
    if (!title) {
      return await persistArticleInput(
        {
          story_id: storyId,
          url,
          status: 'failed',
          content_type: 'video',
          error_message: err instanceof Error ? err.message : 'Video metadata fetch failed',
          http_status: err instanceof HttpStatusError ? err.httpStatus : httpStatus,
        },
        db
      );
    }
  }

  let heroImagePath: string | null = null;
  let imageBytesSize = 0;
  if (thumbnailUrl && options.imageCaching !== 'off') {
    const cachedThumb = await downloadAndCacheImage(
      storyId,
      thumbnailUrl,
      'hero',
      Math.min(options.perArticleMaxBytes, 1024 * 1024),
      options.timeoutMs,
      fileStorage,
      signal
    );
    if (cachedThumb) {
      heroImagePath = cachedThumb.relativePath;
      imageBytesSize = cachedThumb.bytes;
    }
  }

  const contentHtml = [
    description ? `<p>${escapeHtml(description)}</p>` : '<p>Video metadata cached for offline viewing.</p>',
    `<p><a href="${escapeHtml(finalUrl)}">Watch on YouTube</a></p>`,
  ].join('\n');

  const wrapped = wrapArticleHtml(title ?? 'YouTube Video', byline, contentHtml, heroImagePath, fileStorage);
  const extractedPath = `articles/${storyId}.extracted.html`;
  const bytesSize = await fileStorage.writeText(extractedPath, wrapped);
  const plainText = htmlToPlainText(wrapped);
  const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;

  return await persistArticleInput(
    {
      story_id: storyId,
      url,
      final_url: finalUrl,
      status: 'cached',
      content_type: 'video',
      title: title ?? 'YouTube Video',
      byline,
      excerpt: description.slice(0, 220) || null,
      hero_image_path: heroImagePath,
      extracted_html_path: extractedPath,
      plain_text: plainText,
      word_count: wordCount,
      read_time_minutes: estimateReadTime(wordCount),
      bytes_size: bytesSize,
      image_bytes_size: imageBytesSize,
      http_status: httpStatus,
    },
    db
  );
}

async function handleGenericHtmlArticle(
  storyId: number,
  url: string,
  options: ExtractorOptions,
  fileStorage: FileStorageAdapter,
  db: DbExecutor,
  contentTypeOverride?: ArticleContentType,
  signal?: AbortSignal
): Promise<ArticleRecord> {
  try {
    options.onProgress?.(0.12);
    const res = await fetchBytesWithCap(
      url,
      {
        timeoutMs: options.timeoutMs,
        maxBytes: options.perArticleMaxBytes,
        userAgent: options.userAgent,
      },
      signal
    );

    if (res.contentType.includes('application/pdf')) {
      return await handlePdfArticle(storyId, url, res, options, fileStorage, db, signal);
    }

    options.onProgress?.(0.45);
    const html = new TextDecoder('utf-8', { fatal: false }).decode(res.bytes);
    const extracted = extractReadableFromHtml(html, res.finalUrl);

    const preWrapped = wrapArticleHtml(
      extracted.title,
      extracted.byline,
      extracted.contentHtml || `<p>${escapeHtml(extracted.excerpt ?? res.finalUrl)}</p>`
    );
    const textBytes = new TextEncoder().encode(preWrapped).byteLength;

    options.onProgress?.(0.6);
    const imageResult = await applyImageCachingPolicy(
      storyId,
      preWrapped,
      extracted.heroImageUrl,
      options,
      textBytes,
      fileStorage,
      signal
    );

    let finalExtractedHtml = imageResult.html;
    if (
      imageResult.heroImagePath &&
      options.imageCaching !== 'off' &&
      !finalExtractedHtml.includes(imageResult.heroImagePath)
    ) {
      const figureHtml = `<figure><img src="${escapeHtml(
        fileStorage.resolveUri(imageResult.heroImagePath)
      )}" alt="" /></figure>`;
      if (finalExtractedHtml.includes('<article>')) {
        finalExtractedHtml = finalExtractedHtml.replace('<article>', `<article>\n${figureHtml}`);
      } else {
        finalExtractedHtml = `${figureHtml}\n${finalExtractedHtml}`;
      }
    }

    options.onProgress?.(0.92);
    const extractedPath = `articles/${storyId}.extracted.html`;
    const extractedBytes = await fileStorage.writeText(extractedPath, finalExtractedHtml);

    let rawHtmlPath: string | null = null;
    let rawBytes = 0;
    if (options.articleMode === 'reader_plus_raw') {
      rawHtmlPath = `articles/${storyId}.raw.html`;
      const sanitizedRaw = sanitizeRawHtml(html, res.finalUrl);
      rawBytes = await fileStorage.writeText(rawHtmlPath, sanitizedRaw);
    }

    const stored = await persistArticleInput(
      {
        story_id: storyId,
        url,
        final_url: res.finalUrl,
        status: 'cached',
        content_type: contentTypeOverride ?? 'html',
        title: extracted.title,
        byline: extracted.byline,
        excerpt: extracted.excerpt,
        hero_image_path: imageResult.heroImagePath,
        extracted_html_path: extractedPath,
        raw_html_path: rawHtmlPath,
        plain_text: extracted.plainText,
        word_count: extracted.wordCount,
        read_time_minutes: extracted.readTimeMinutes,
        bytes_size: extractedBytes + rawBytes,
        image_bytes_size: imageResult.imageBytesSize,
        http_status: res.status,
      },
      db
    );
    options.onProgress?.(1);
    return stored;
  } catch (err) {
    if (err instanceof AbortError) throw err;
    const httpStatus =
      err instanceof HttpStatusError
        ? err.httpStatus
        : err instanceof OversizeError
          ? err.httpStatus
          : null;
    return await persistArticleInput(
      {
        story_id: storyId,
        url,
        status: 'failed',
        content_type: contentTypeOverride ?? 'html',
        error_message: err instanceof Error ? err.message : 'Article extraction failed',
        http_status: httpStatus,
      },
      db
    );
  }
}

export async function extractAndStoreArticle(
  storyId: number,
  url: string,
  options: ExtractorOptions,
  fileStorage: FileStorageAdapter,
  signal?: AbortSignal,
  db: DbExecutor = getDb()
): Promise<ArticleRecord> {
  if (!url || !url.trim()) {
    return await persistArticleInput(
      {
        story_id: storyId,
        url: url ?? '',
        status: 'unsupported',
        content_type: 'other',
        error_message: 'No URL provided',
      },
      db
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return await persistArticleInput(
        {
          story_id: storyId,
          url,
          status: 'unsupported',
          content_type: 'other',
          error_message: `Unsupported protocol: ${parsed.protocol}`,
        },
        db
      );
    }
  } catch {
    return await persistArticleInput(
      {
        story_id: storyId,
        url,
        status: 'failed',
        content_type: 'other',
        error_message: 'Invalid article URL',
      },
      db
    );
  }

  const overallDeadlineMs = Math.max(1, options.timeoutMs + 5000);
  const articleController = new AbortController();
  const onExternalAbort = () => {
    articleController.abort(signal?.reason ?? new AbortError('Article download aborted'));
  };

  if (signal) {
    if (signal.aborted) {
      throw new AbortError(typeof signal.reason === 'string' ? signal.reason : 'Article download aborted');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const runHandler = async (): Promise<ArticleRecord> => {
    options.onProgress?.(0.08);
    const kind = classifyUrl(url);
    if (kind === 'pdf') {
      const res = await handlePdfArticle(storyId, url, null, options, fileStorage, db, articleController.signal);
      options.onProgress?.(1);
      return res;
    }
    if (kind === 'github' && isGitHubRepoRoot(url)) {
      const res = await handleGitHubRepoArticle(storyId, url, options, fileStorage, db, articleController.signal);
      options.onProgress?.(1);
      return res;
    }
    if (kind === 'arxiv') {
      const res = await handleArxivArticle(storyId, url, options, fileStorage, db, articleController.signal);
      options.onProgress?.(1);
      return res;
    }
    if (kind === 'youtube') {
      const res = await handleYouTubeArticle(storyId, url, options, fileStorage, db, articleController.signal);
      options.onProgress?.(1);
      return res;
    }

    return await handleGenericHtmlArticle(
      storyId,
      url,
      options,
      fileStorage,
      db,
      'html',
      articleController.signal
    );
  };

  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  try {
    return await Promise.race([
      runHandler(),
      new Promise<ArticleRecord>((_, reject) => {
        deadlineTimer = setTimeout(() => {
          timedOut = true;
          articleController.abort(new Error(`Request timed out after ${Math.round(overallDeadlineMs / 1000)}s`));
          reject(new Error(`Request timed out after ${Math.round(overallDeadlineMs / 1000)}s`));
        }, overallDeadlineMs);
      }),
    ]);
  } catch (err) {
    if (signal?.aborted) {
      throw err instanceof AbortError ? err : new AbortError('Article download aborted');
    }
    if (timedOut || err instanceof Error) {
      const kind = classifyUrl(url);
      const contentType: ArticleContentType =
        kind === 'pdf'
          ? 'pdf'
          : kind === 'github'
            ? 'github'
            : kind === 'arxiv'
              ? 'arxiv'
              : kind === 'youtube'
                ? 'video'
                : 'html';
      return await persistArticleInput(
        {
          story_id: storyId,
          url,
          status: 'failed',
          content_type: contentType,
          error_message: err instanceof Error ? err.message : 'Request timed out',
          http_status: null,
        },
        db
      );
    }
    throw err;
  } finally {
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

// Keep unused DOM type helpers referenced cleanly
export function isElementNode(node: ChildNode): node is Element {
  return isTag(node);
}

export function isTextNode(node: ChildNode): boolean {
  return isText(node);
}
