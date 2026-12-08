export interface AlgoliaItem {
  id: number;
  created_at?: string;
  created_at_i: number;
  type: 'story' | 'comment' | 'job' | 'poll' | 'pollopt' | string;
  author: string | null;
  title: string | null;
  url: string | null;
  text: string | null;
  points: number | null;
  parent_id: number | null;
  story_id: number | null;
  children?: AlgoliaItem[];
  options?: unknown[];
}

export interface AlgoliaSearchHit {
  objectID: string;
  title?: string | null;
  story_title?: string | null;
  url?: string | null;
  story_url?: string | null;
  author?: string | null;
  points?: number | null;
  num_comments?: number | null;
  created_at_i: number;
  story_id?: number | null;
  parent_id?: number | null;
  comment_text?: string | null;
  story_text?: string | null;
  _tags?: string[];
}

export interface AlgoliaSearchResponse {
  hits: AlgoliaSearchHit[];
  nbHits: number;
  page: number;
  nbPages: number;
  hitsPerPage: number;
  query: string;
}

export interface FirebaseItem {
  id: number;
  deleted?: boolean;
  type?: 'job' | 'story' | 'comment' | 'poll' | 'pollopt';
  by?: string;
  time?: number;
  text?: string;
  dead?: boolean;
  parent?: number;
  poll?: number;
  kids?: number[];
  url?: string;
  score?: number;
  title?: string;
  parts?: number[];
  descendants?: number;
}

export interface FirebaseUser {
  id: string;
  created: number;
  karma: number;
  about?: string;
  submitted?: number[];
}

export interface HnLoginResult {
  ok: boolean;
  cookie?: string;
  username?: string;
  error?: string;
}

export interface HnVoteToken {
  auth: string;
  goto: string;
}

export interface HnReplyFormTokens {
  hmac: string;
  parent: string;
  goto: string;
}

export interface HnSubmitReplyResult {
  serverCommentId?: number;
}

export class HnAuthError extends Error {
  readonly status?: number;

  constructor(message = 'Authentication required or session expired', status?: number) {
    super(message);
    this.name = 'HnAuthError';
    this.status = status;
  }
}

export class HnPermanentError extends Error {
  readonly status?: number;

  constructor(message = 'Permanent HN error', status?: number) {
    super(message);
    this.name = 'HnPermanentError';
    this.status = status;
  }
}

export class HnNetworkError extends Error {
  readonly status?: number;

  constructor(message = 'Network request failed', status?: number) {
    super(message);
    this.name = 'HnNetworkError';
    this.status = status;
  }
}
