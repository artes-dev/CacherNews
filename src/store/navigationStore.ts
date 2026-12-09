import { create } from 'zustand';
import { getDb } from '@/db/client';
import { metaRepo } from '@/db/repositories';
import type { DbExecutor, FeedType } from '@/db/types';

export const NAVIGATION_META_KEY = 'navigation_v1';

export type NavigationFeed = FeedType | 'saved' | 'offline';
export type DetailTab = 'comments' | 'article' | 'split';

interface PersistedNavigationState {
  activeFeed: NavigationFeed;
  selectedStoryId: number | null;
  activeDetailTab: DetailTab;
  draftComments: Record<number, string>;
}

const VALID_FEEDS = new Set<NavigationFeed>([
  'top',
  'new',
  'best',
  'ask',
  'show',
  'jobs',
  'saved',
  'offline',
]);

const DEFAULT_NAV: PersistedNavigationState = {
  activeFeed: 'top',
  selectedStoryId: null,
  activeDetailTab: 'comments',
  draftComments: {},
};

export interface NavigationStoreState extends PersistedNavigationState {
  hydrated: boolean;
  masterPaneCollapsed: boolean;
  hydrateNavigation: (db?: DbExecutor) => Promise<void>;
  setActiveFeed: (feed: NavigationFeed, db?: DbExecutor) => void;
  setSelectedStoryId: (storyId: number | null, db?: DbExecutor) => void;
  setActiveDetailTab: (tab: DetailTab, db?: DbExecutor) => void;
  setMasterPaneCollapsed: (collapsed: boolean) => void;
  toggleMasterPaneCollapsed: () => void;
  setDraftComment: (parentId: number, text: string, db?: DbExecutor) => void;
  clearDraftComment: (parentId: number, db?: DbExecutor) => void;
}

function sanitizePersistedNav(
  raw: Partial<PersistedNavigationState> | null | undefined
): PersistedNavigationState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_NAV, draftComments: {} };
  }

  const activeFeed =
    raw.activeFeed && VALID_FEEDS.has(raw.activeFeed) ? raw.activeFeed : DEFAULT_NAV.activeFeed;
  const selectedStoryId =
    typeof raw.selectedStoryId === 'number' && Number.isFinite(raw.selectedStoryId)
      ? raw.selectedStoryId
      : null;
  const activeDetailTab =
    raw.activeDetailTab === 'comments' ||
    raw.activeDetailTab === 'article' ||
    raw.activeDetailTab === 'split'
      ? raw.activeDetailTab
      : DEFAULT_NAV.activeDetailTab;

  const draftComments: Record<number, string> = {};
  if (raw.draftComments && typeof raw.draftComments === 'object') {
    for (const [k, v] of Object.entries(raw.draftComments)) {
      const id = Number(k);
      if (Number.isFinite(id) && typeof v === 'string' && v.length > 0) {
        draftComments[id] = v;
      }
    }
  }

  return {
    activeFeed,
    selectedStoryId,
    activeDetailTab,
    draftComments,
  };
}

function persistNavSnapshot(state: PersistedNavigationState, db?: DbExecutor): void {
  const payload: PersistedNavigationState = {
    activeFeed: state.activeFeed,
    selectedStoryId: state.selectedStoryId,
    activeDetailTab: state.activeDetailTab,
    draftComments: state.draftComments,
  };
  metaRepo.setJson(NAVIGATION_META_KEY, payload, db ?? getDb()).catch(() => {});
}

export const useNavigationStore = create<NavigationStoreState>((set, get) => ({
  ...DEFAULT_NAV,
  hydrated: false,
  masterPaneCollapsed: false,

  async hydrateNavigation(db?: DbExecutor): Promise<void> {
    try {
      const stored = await metaRepo.getJson<Partial<PersistedNavigationState> | null>(
        NAVIGATION_META_KEY,
        null,
        db ?? getDb()
      );
      const next = sanitizePersistedNav(stored);
      set({ ...next, hydrated: true });
    } catch {
      set({ ...DEFAULT_NAV, draftComments: {}, hydrated: true });
    }
  },

  setActiveFeed(feed: NavigationFeed, db?: DbExecutor): void {
    set({ activeFeed: feed });
    persistNavSnapshot(get(), db);
  },

  setSelectedStoryId(storyId: number | null, db?: DbExecutor): void {
    set((state) => ({
      selectedStoryId: storyId,
      masterPaneCollapsed: storyId === null ? false : state.masterPaneCollapsed,
    }));
    persistNavSnapshot(get(), db);
  },

  setActiveDetailTab(tab: DetailTab, db?: DbExecutor): void {
    set({ activeDetailTab: tab });
    persistNavSnapshot(get(), db);
  },

  setMasterPaneCollapsed(collapsed: boolean): void {
    set({ masterPaneCollapsed: collapsed });
  },

  toggleMasterPaneCollapsed(): void {
    set((state) => ({ masterPaneCollapsed: !state.masterPaneCollapsed }));
  },

  setDraftComment(parentId: number, text: string, db?: DbExecutor): void {
    const nextDrafts = { ...get().draftComments };
    if (text.length === 0) {
      delete nextDrafts[parentId];
    } else {
      nextDrafts[parentId] = text;
    }
    set({ draftComments: nextDrafts });
    persistNavSnapshot(get(), db);
  },

  clearDraftComment(parentId: number, db?: DbExecutor): void {
    const current = get().draftComments;
    if (!(parentId in current)) return;
    const nextDrafts = { ...current };
    delete nextDrafts[parentId];
    set({ draftComments: nextDrafts });
    persistNavSnapshot(get(), db);
  },
}));
