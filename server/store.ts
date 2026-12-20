import fs from 'node:fs';
import path from 'node:path';
import type {
  Bookmark,
  BrowserPreferences,
  DownloadItem,
  HistoryEntry,
} from '../shared/types.ts';
import { log } from './logger.ts';

export const DATA_DIR = path.resolve(process.env.ATLAS_DATA_DIR || '.atlas-data');
export const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');
export const DOWNLOADS_DIR = path.join(DATA_DIR, 'downloads');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

interface PersistedState {
  bookmarks: Bookmark[];
  history: HistoryEntry[];
  downloads: DownloadItem[];
  preferences: BrowserPreferences;
}

const DEFAULT_PREFERENCES: BrowserPreferences = {
  theme: 'dark',
  searchEngine: 'google',
  homepage: 'atlas://newtab',
  blockTrackers: true,
  blockPopups: false,
  requireConfirmationForSensitive: true,
  persistSessions: true,
  defaultViewport: 'desktop',
  maxAgentSteps: 8,
  maxAgentSeconds: 90,
};

const DEFAULT_BOOKMARKS: Bookmark[] = [
  {
    id: 'bm_lab',
    title: 'Atlas Test Lab',
    url: 'atlas://test-lab',
    folder: 'Engineering Atlas',
    createdAt: Date.now() - 86400000 * 3,
  },
  {
    id: 'bm_google',
    title: 'Google',
    url: 'https://www.google.com',
    folder: 'Quick Launch',
    createdAt: Date.now() - 86400000 * 2,
  },
  {
    id: 'bm_youtube',
    title: 'YouTube',
    url: 'https://www.youtube.com',
    folder: 'Media',
    createdAt: Date.now() - 86400000 * 2,
  },
  {
    id: 'bm_wiki',
    title: 'Wikipedia',
    url: 'https://www.wikipedia.org',
    folder: 'Reference',
    createdAt: Date.now() - 86400000,
  },
  {
    id: 'bm_mdn',
    title: 'MDN Web Docs',
    url: 'https://developer.mozilla.org',
    folder: 'Reference',
    createdAt: Date.now() - 86400000,
  },
];

function ensureDirs(): void {
  for (const dir of [DATA_DIR, SESSIONS_DIR, DOWNLOADS_DIR, MEDIA_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

class AtlasStore {
  private state: PersistedState;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor() {
    ensureDirs();
    this.state = this.load();
  }

  private load(): PersistedState {
    try {
      if (fs.existsSync(STATE_FILE)) {
        const raw = fs.readFileSync(STATE_FILE, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<PersistedState>;
        return {
          bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : DEFAULT_BOOKMARKS,
          history: Array.isArray(parsed.history) ? parsed.history : [],
          downloads: Array.isArray(parsed.downloads) ? parsed.downloads : [],
          preferences: { ...DEFAULT_PREFERENCES, ...(parsed.preferences || {}) },
        };
      }
    } catch (err) {
      log('warn', 'store.load_failed', { error: err instanceof Error ? err.message : String(err) });
    }
    return {
      bookmarks: DEFAULT_BOOKMARKS,
      history: [],
      downloads: [],
      preferences: DEFAULT_PREFERENCES,
    };
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSync();
    }, 250);
  }

  flushSync(): void {
    try {
      ensureDirs();
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf-8');
      fs.renameSync(tmp, STATE_FILE);
    } catch (err) {
      log('error', 'store.save_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  }

  getPreferences(): BrowserPreferences {
    return { ...this.state.preferences };
  }

  updatePreferences(patch: Partial<BrowserPreferences>): BrowserPreferences {
    this.state.preferences = { ...this.state.preferences, ...patch };
    this.scheduleSave();
    return this.getPreferences();
  }

  getBookmarks(): Bookmark[] {
    return [...this.state.bookmarks];
  }

  addBookmark(input: { title: string; url: string; folder?: string; favicon?: string }): Bookmark {
    const existing = this.state.bookmarks.find((b) => b.url === input.url);
    if (existing) {
      existing.title = input.title || existing.title;
      existing.folder = input.folder || existing.folder;
      this.scheduleSave();
      return existing;
    }
    const bookmark: Bookmark = {
      id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title: input.title || input.url,
      url: input.url,
      folder: input.folder || 'Bookmarks',
      favicon: input.favicon,
      createdAt: Date.now(),
    };
    this.state.bookmarks.unshift(bookmark);
    this.scheduleSave();
    return bookmark;
  }

  removeBookmark(idOrUrl: string): boolean {
    const before = this.state.bookmarks.length;
    this.state.bookmarks = this.state.bookmarks.filter((b) => b.id !== idOrUrl && b.url !== idOrUrl);
    if (this.state.bookmarks.length !== before) {
      this.scheduleSave();
      return true;
    }
    return false;
  }

  getHistory(limit = 150): HistoryEntry[] {
    return this.state.history.slice(0, limit);
  }

  addHistory(entry: { title: string; url: string; favicon?: string }): void {
    if (!entry.url || entry.url === 'atlas://newtab' || entry.url.startsWith('about:')) return;
    // Deduplicate immediate consecutive visits
    const top = this.state.history[0];
    if (top && top.url === entry.url && Date.now() - top.visitedAt < 15000) {
      if (entry.title && entry.title !== entry.url) top.title = entry.title;
      return;
    }
    this.state.history.unshift({
      id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: entry.title || entry.url,
      url: entry.url,
      favicon: entry.favicon,
      visitedAt: Date.now(),
    });
    if (this.state.history.length > 500) {
      this.state.history = this.state.history.slice(0, 500);
    }
    this.scheduleSave();
  }

  clearHistory(): void {
    this.state.history = [];
    this.scheduleSave();
  }

  getDownloads(): DownloadItem[] {
    return [...this.state.downloads];
  }

  getDownload(id: string): DownloadItem | undefined {
    return this.state.downloads.find((d) => d.id === id);
  }

  upsertDownload(item: DownloadItem): void {
    const idx = this.state.downloads.findIndex((d) => d.id === item.id);
    if (idx >= 0) {
      this.state.downloads[idx] = item;
    } else {
      this.state.downloads.unshift(item);
      if (this.state.downloads.length > 100) {
        this.state.downloads = this.state.downloads.slice(0, 100);
      }
    }
    this.scheduleSave();
  }

  clearDownloads(): void {
    this.state.downloads = [];
    this.scheduleSave();
  }
}

export const store = new AtlasStore();
