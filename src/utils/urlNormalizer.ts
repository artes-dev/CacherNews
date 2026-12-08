const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  '_hsenc',
  '_hsmi',
  'mkt_tok',
  'ref_src',
  'ref_url',
]);

const GITHUB_RESERVED_OWNERS = new Set([
  'features',
  'explore',
  'topics',
  'trending',
  'collections',
  'events',
  'sponsors',
  'settings',
  'organizations',
  'orgs',
  'marketplace',
  'pricing',
  'enterprise',
  'login',
  'join',
  'search',
  'about',
  'security',
  'site',
  'apps',
  'codespaces',
  'copilot',
  'notifications',
  'issues',
  'pulls',
  'user',
  'stars',
  'dashboard',
  'account',
  'blog',
  'discussions',
  'new',
  'watching',
]);

export type UrlContentKind = 'pdf' | 'github' | 'arxiv' | 'youtube' | 'html';

export function normalizeUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol === 'http:' && parsed.port === '80') ||
      (parsed.protocol === 'https:' && parsed.port === '443')
    ) {
      parsed.port = '';
    }

    const keys = [...parsed.searchParams.keys()];
    for (const key of keys) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
        parsed.searchParams.delete(key);
      }
    }

    // Strip hash fragment for canonical article matching
    parsed.hash = '';

    // Normalize non-root trailing slashes
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractDomain(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (!host) return null;
    return host.startsWith('www.') ? host.slice(4) : host;
  } catch {
    return null;
  }
}

export function isGitHubRepoRoot(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return false;
    const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/?$/);
    if (!match) return false;
    const owner = (match[1] ?? '').toLowerCase();
    const repo = (match[2] ?? '').toLowerCase();
    if (!owner || !repo) return false;
    if (GITHUB_RESERVED_OWNERS.has(owner)) return false;
    return true;
  } catch {
    return false;
  }
}

export function classifyUrl(rawUrl: string): UrlContentKind {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.toLowerCase();

    if (host === 'arxiv.org' && (path.startsWith('/abs/') || path.startsWith('/pdf/'))) {
      return 'arxiv';
    }
    if (
      host === 'youtu.be' ||
      ((host === 'youtube.com' || host === 'm.youtube.com') &&
        (path === '/watch' || path.startsWith('/shorts/')))
    ) {
      return 'youtube';
    }
    if (isGitHubRepoRoot(rawUrl)) {
      return 'github';
    }
    if (path.endsWith('.pdf')) {
      return 'pdf';
    }
    return 'html';
  } catch {
    return 'html';
  }
}
