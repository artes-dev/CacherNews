import { Parser } from 'htmlparser2';

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'italic'; children: InlineNode[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; label: string };

export type CommentBlock =
  | { type: 'paragraph'; inlines: InlineNode[] }
  | { type: 'quote'; inlines: InlineNode[] }
  | { type: 'codeblock'; code: string };

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  bull: '\u2022',
  middot: '\u00B7',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
  laquo: '\u00AB',
  raquo: '\u00BB',
  times: '\u00D7',
  divide: '\u00F7',
  minus: '\u2212',
};

export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    const mapped = NAMED_ENTITIES[entity] ?? NAMED_ENTITIES[entity.toLowerCase()];
    return mapped ?? match;
  });
}

export function sanitizeLinkHref(rawHref: string | undefined): string | null {
  if (!rawHref) return null;
  const trimmed = decodeHtmlEntities(rawHref).trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:')) {
    return trimmed;
  }
  return null;
}

export function htmlToPlainText(html: string | null | undefined): string {
  if (!html) return '';
  const chunks: string[] = [];
  let skipDepth = 0;

  const parser = new Parser(
    {
      onopentag(name) {
        const tag = name.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'noscript') {
          skipDepth++;
          return;
        }
        if (skipDepth > 0) return;
        if (tag === 'p' || tag === 'div' || tag === 'br' || tag === 'li' || tag === 'pre' || tag === 'blockquote') {
          if (chunks.length > 0 && !chunks[chunks.length - 1]?.endsWith('\n')) {
            chunks.push('\n');
          }
        }
      },
      ontext(text) {
        if (skipDepth > 0) return;
        chunks.push(decodeHtmlEntities(text));
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'noscript') {
          skipDepth = Math.max(0, skipDepth - 1);
          return;
        }
        if (skipDepth > 0) return;
        if (tag === 'p' || tag === 'div' || tag === 'pre' || tag === 'blockquote' || tag === 'li') {
          if (chunks.length > 0 && !chunks[chunks.length - 1]?.endsWith('\n')) {
            chunks.push('\n');
          }
        }
      },
    },
    { decodeEntities: false }
  );

  parser.write(html);
  parser.end();

  return chunks
    .join('')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function appendTextInline(target: InlineNode[], text: string): void {
  if (!text) return;
  const prev = target[target.length - 1];
  if (prev && prev.type === 'text') {
    prev.text += text;
  } else {
    target.push({ type: 'text', text });
  }
}

function getInlinePlainText(inlines: InlineNode[]): string {
  return inlines
    .map((node) => {
      if (node.type === 'text') return node.text;
      if (node.type === 'code') return node.text;
      if (node.type === 'link') return node.label;
      return getInlinePlainText(node.children);
    })
    .join('');
}

function trimLeadingInlines(inlines: InlineNode[]): InlineNode[] {
  const result: InlineNode[] = [];
  let trimmedStart = false;
  for (const node of inlines) {
    if (!trimmedStart && node.type === 'text') {
      const stripped = node.text.replace(/^\s+/, '');
      if (!stripped) continue;
      trimmedStart = true;
      result.push({ type: 'text', text: stripped });
    } else {
      trimmedStart = true;
      result.push(node);
    }
  }
  return result;
}

function stripLeadingQuoteMarker(inlines: InlineNode[]): { isQuote: boolean; inlines: InlineNode[] } {
  const trimmed = trimLeadingInlines(inlines);
  const first = trimmed[0];
  if (!first || first.type !== 'text') {
    return { isQuote: false, inlines: trimmed };
  }
  if (!first.text.startsWith('>')) {
    return { isQuote: false, inlines: trimmed };
  }
  const withoutMarker = first.text.replace(/^>\s?/, '');
  const rest = trimmed.slice(1);
  if (withoutMarker.length > 0) {
    return { isQuote: true, inlines: [{ type: 'text', text: withoutMarker }, ...rest] };
  }
  return { isQuote: true, inlines: rest };
}

function splitParagraphLines(inlines: InlineNode[]): InlineNode[][] {
  const lines: InlineNode[][] = [[]];
  const pushToCurrent = (node: InlineNode) => {
    const current = lines[lines.length - 1];
    if (!current) return;
    if (node.type === 'text') {
      appendTextInline(current, node.text);
    } else {
      current.push(node);
    }
  };

  for (const node of inlines) {
    if (node.type === 'text' && node.text.includes('\n')) {
      const parts = node.text.split('\n');
      parts.forEach((part, idx) => {
        if (part.length > 0) {
          pushToCurrent({ type: 'text', text: part });
        }
        if (idx < parts.length - 1) {
          lines.push([]);
        }
      });
    } else {
      pushToCurrent(node);
    }
  }
  return lines;
}

export function parseCommentHtml(html: string | null | undefined): CommentBlock[] {
  if (!html || !html.trim()) return [];

  const blocks: CommentBlock[] = [];
  let currentInlines: InlineNode[] = [];
  let italicStack: InlineNode[][] = [];
  let activeLink: { href: string; labelParts: string[] } | null = null;
  let inPre = false;
  let inCode = false;
  let preBuffer: string[] = [];
  let codeBuffer: string[] = [];

  const currentTarget = (): InlineNode[] => {
    const topItalic = italicStack[italicStack.length - 1];
    return topItalic ?? currentInlines;
  };

  const flushParagraph = () => {
    if (currentInlines.length === 0) return;

    // Split on explicit line breaks so `> quote\nnormal reply` inside one <p> renders accurately
    const rawLines = splitParagraphLines(currentInlines);
    let pendingParagraph: InlineNode[] = [];

    const emitPendingParagraph = () => {
      const trimmed = trimLeadingInlines(pendingParagraph);
      if (trimmed.length > 0 && getInlinePlainText(trimmed).trim().length > 0) {
        blocks.push({ type: 'paragraph', inlines: trimmed });
      }
      pendingParagraph = [];
    };

    for (const line of rawLines) {
      const { isQuote, inlines: cleanLine } = stripLeadingQuoteMarker(line);
      if (isQuote) {
        emitPendingParagraph();
        if (cleanLine.length > 0) {
          blocks.push({ type: 'quote', inlines: cleanLine });
        }
      } else if (cleanLine.length > 0) {
        if (pendingParagraph.length > 0) {
          appendTextInline(pendingParagraph, '\n');
        }
        for (const node of cleanLine) {
          if (node.type === 'text') {
            appendTextInline(pendingParagraph, node.text);
          } else {
            pendingParagraph.push(node);
          }
        }
      }
    }
    emitPendingParagraph();
    currentInlines = [];
  };

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const tag = name.toLowerCase();
        if (tag === 'p') {
          flushParagraph();
          return;
        }
        if (tag === 'br') {
          if (inPre) {
            preBuffer.push('\n');
          } else {
            appendTextInline(currentTarget(), '\n');
          }
          return;
        }
        if (tag === 'pre') {
          flushParagraph();
          inPre = true;
          preBuffer = [];
          return;
        }
        if (tag === 'code') {
          if (!inPre) {
            inCode = true;
            codeBuffer = [];
          }
          return;
        }
        if ((tag === 'i' || tag === 'em') && !inPre) {
          italicStack.push([]);
          return;
        }
        if (tag === 'a' && !inPre) {
          const href = sanitizeLinkHref(attribs.href);
          if (href) {
            activeLink = { href, labelParts: [] };
          }
        }
      },
      ontext(rawText) {
        const text = decodeHtmlEntities(rawText);
        if (inPre) {
          preBuffer.push(text);
          return;
        }
        if (inCode) {
          codeBuffer.push(text);
          return;
        }
        if (activeLink) {
          activeLink.labelParts.push(text);
          return;
        }
        appendTextInline(currentTarget(), text);
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        if (tag === 'p') {
          flushParagraph();
          return;
        }
        if (tag === 'pre') {
          if (inPre) {
            const code = preBuffer.join('').replace(/^\n+|\n+$/g, '');
            if (code.length > 0) {
              blocks.push({ type: 'codeblock', code });
            }
            inPre = false;
            preBuffer = [];
          }
          return;
        }
        if (tag === 'code') {
          if (!inPre && inCode) {
            const codeText = codeBuffer.join('');
            if (codeText.length > 0) {
              currentTarget().push({ type: 'code', text: codeText });
            }
            inCode = false;
            codeBuffer = [];
          }
          return;
        }
        if ((tag === 'i' || tag === 'em') && italicStack.length > 0) {
          const children = italicStack.pop()!;
          if (children.length > 0) {
            currentTarget().push({ type: 'italic', children });
          }
          return;
        }
        if (tag === 'a' && activeLink) {
          const label = activeLink.labelParts.join('') || activeLink.href;
          currentTarget().push({ type: 'link', href: activeLink.href, label });
          activeLink = null;
        }
      },
    },
    { decodeEntities: false }
  );

  parser.write(html);
  parser.end();

  // Close any unclosed formatting tags gracefully
  while (italicStack.length > 0) {
    const children = italicStack.pop()!;
    if (children.length > 0) {
      currentTarget().push({ type: 'italic', children });
    }
  }
  if (activeLink) {
    const link = activeLink as { href: string; labelParts: string[] };
    const label = link.labelParts.join('') || link.href;
    currentInlines.push({ type: 'link', href: link.href, label });
    activeLink = null;
  }
  if (inPre && preBuffer.length > 0) {
    const code = preBuffer.join('').replace(/^\n+|\n+$/g, '');
    if (code.length > 0) {
      blocks.push({ type: 'codeblock', code });
    }
  }
  flushParagraph();

  return blocks;
}
