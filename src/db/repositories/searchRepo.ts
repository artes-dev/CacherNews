import { getDb } from '../client';
import type { DbExecutor, OfflineSearchResult } from '../types';

const FTS_KEYWORDS = new Set(['AND', 'OR', 'NOT', 'NEAR']);

export function sanitizeFtsQuery(raw: string): string {
  if (!raw) return '';
  // Strip NUL/control characters, backticks, FTS5 operators, and punctuation that could cause syntax errors
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f`"'*:^(){}[\]+\-~.,/\\;!?@#$%&=|<>]/g, ' ')
    .trim();
  if (!cleaned) return '';

  const tokens = cleaned
    .split(/\s+/)
    .filter((token) => token.length > 0 && !FTS_KEYWORDS.has(token));

  if (tokens.length === 0) return '';
  return tokens.map((token) => `"${token}"*`).join(' ');
}

export const searchRepo = {
  sanitizeFtsQuery,

  async searchOffline(
    query: string,
    limit = 50,
    db: DbExecutor = getDb()
  ): Promise<OfflineSearchResult[]> {
    const ftsQuery = sanitizeFtsQuery(query);
    if (!ftsQuery) return [];

    const perSourceLimit = Math.max(limit, 20);

    const [storyRows, commentRows, articleRows] = await Promise.all([
      db.getAllAsync<OfflineSearchResult>(
        `SELECT
           'story' AS source,
           s.id AS id,
           s.id AS story_id,
           s.title AS title,
           s.author AS author,
           s.domain AS domain,
           snippet(fts_stories, -1, '', '', '...', 16) AS snippet,
           bm25(fts_stories, 4.0, 2.0, 1.5, 1.0) AS rank,
           s.time AS time
         FROM fts_stories
         INNER JOIN stories s ON s.id = fts_stories.rowid
         WHERE fts_stories MATCH ?
           AND NOT EXISTS (SELECT 1 FROM hidden_stories h WHERE h.story_id = s.id)
         ORDER BY rank ASC
         LIMIT ?`,
        [ftsQuery, perSourceLimit]
      ),
      db.getAllAsync<OfflineSearchResult>(
        `SELECT
           'comment' AS source,
           c.id AS id,
           c.story_id AS story_id,
           s.title AS title,
           COALESCE(c.author, '') AS author,
           s.domain AS domain,
           snippet(fts_comments, 2, '', '', '...', 18) AS snippet,
           bm25(fts_comments, 0.0, 1.0, 2.0) AS rank,
           c.time AS time
         FROM fts_comments
         INNER JOIN comments c ON c.id = fts_comments.rowid
         INNER JOIN stories s ON s.id = c.story_id
         WHERE fts_comments MATCH ?
           AND NOT EXISTS (SELECT 1 FROM hidden_stories h WHERE h.story_id = s.id)
         ORDER BY rank ASC
         LIMIT ?`,
        [ftsQuery, perSourceLimit]
      ),
      db.getAllAsync<OfflineSearchResult>(
        `SELECT
           'article' AS source,
           a.story_id AS id,
           a.story_id AS story_id,
           COALESCE(a.title, s.title) AS title,
           s.author AS author,
           s.domain AS domain,
           snippet(fts_articles, 2, '', '', '...', 20) AS snippet,
           bm25(fts_articles, 3.0, 1.0, 1.5) AS rank,
           s.time AS time
         FROM fts_articles
         INNER JOIN articles a ON a.story_id = fts_articles.rowid
         INNER JOIN stories s ON s.id = a.story_id
         WHERE fts_articles MATCH ?
           AND a.status = 'cached'
           AND NOT EXISTS (SELECT 1 FROM hidden_stories h WHERE h.story_id = s.id)
         ORDER BY rank ASC
         LIMIT ?`,
        [ftsQuery, perSourceLimit]
      ),
    ]);

    return [...storyRows, ...articleRows, ...commentRows]
      .sort((a, b) => a.rank - b.rank)
      .slice(0, limit);
  },
};
