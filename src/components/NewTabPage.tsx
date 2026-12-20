import React, { useState } from 'react';
import {
  ArrowRight,
  Compass,
  FlaskConical,
  Globe,
  Play,
  Search,
  Sparkles,
  BookOpen,
  Code2,
} from 'lucide-react';
import type { Bookmark, HistoryEntry } from '../../shared/types.ts';

interface NewTabPageProps {
  bookmarks: Bookmark[];
  history: HistoryEntry[];
  onNavigate: (url: string) => void;
  onOpenPanel: (panel: 'agent' | 'tests' | 'mcp') => void;
}

const QUICK_LAUNCH = [
  {
    title: 'Atlas Test Lab',
    subtitle: 'HTML5 video, forms, storage & canvas',
    url: 'atlas://test-lab',
    icon: FlaskConical,
  },
  {
    title: 'Google',
    subtitle: 'Web search rendered in Chromium',
    url: 'https://www.google.com',
    icon: Search,
  },
  {
    title: 'YouTube',
    subtitle: 'Open the device-side YouTube player',
    url: 'https://www.youtube.com',
    icon: Play,
  },
  {
    title: 'Wikipedia',
    subtitle: 'Open encyclopedia',
    url: 'https://www.wikipedia.org',
    icon: BookOpen,
  },
  {
    title: 'MDN Web Docs',
    subtitle: 'Web platform reference',
    url: 'https://developer.mozilla.org',
    icon: Code2,
  },
  {
    title: 'Example Domain',
    subtitle: 'Lightweight connectivity check',
    url: 'https://example.com',
    icon: Globe,
  },
];

export const NewTabPage: React.FC<NewTabPageProps> = ({
  bookmarks,
  history,
  onNavigate,
  onOpenPanel,
}) => {
  const [query, setQuery] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    onNavigate(query.trim());
  };

  return (
    <div className="atlas-scroll h-full w-full overflow-y-auto bg-slate-50 dark:bg-[#0c0e12]">
      <div className="mx-auto flex min-h-full max-w-4xl flex-col justify-between px-6 py-10 sm:py-14">
        <div className="space-y-10">
          {/* Header Wordmark */}
          <div className="flex flex-col items-center text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 bg-white text-blue-600 dark:border-slate-800 dark:bg-[#14171d] dark:text-blue-400">
              <Compass className="h-6 w-6" strokeWidth={1.8} />
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-4xl">
              Atlas Browser
            </h1>
            <p className="mt-2 max-w-md text-sm text-slate-500 dark:text-slate-400">
              Engineering Atlas · Founded by Gokul · Real Chromium rendering with autonomous automation and MCP tools.
            </p>
          </div>

          {/* Unified Search / Navigate Input */}
          <form onSubmit={handleSubmit} className="mx-auto max-w-2xl">
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 transition-colors focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 dark:border-slate-800 dark:bg-[#14171d] dark:focus-within:border-blue-500">
              <Search className="h-4 w-4 shrink-0 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search the web or enter a URL (e.g. youtube.com, atlas://test-lab)"
                className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
                autoFocus
              />
              <button
                type="submit"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap"
              >
                Open
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </form>

          {/* Quick Launch Grid */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold tracking-wide text-slate-500 dark:text-slate-400">
                Quick Launch
              </h2>
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => onOpenPanel('agent')}
                  className="inline-flex items-center gap-1 font-medium text-blue-600 hover:underline dark:text-blue-400 whitespace-nowrap"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Launch AI Agent
                </button>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => onOpenPanel('tests')}
                  className="font-medium text-slate-600 hover:text-slate-900 hover:underline dark:text-slate-400 dark:hover:text-slate-200 whitespace-nowrap"
                >
                  Run Test Suite
                </button>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => onOpenPanel('mcp')}
                  className="font-medium text-slate-600 hover:text-slate-900 hover:underline dark:text-slate-400 dark:hover:text-slate-200 whitespace-nowrap"
                >
                  MCP Tools
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {QUICK_LAUNCH.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.url}
                    type="button"
                    onClick={() => onNavigate(item.url)}
                    className="group flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-500/50 hover:bg-slate-50/70 dark:border-slate-800 dark:bg-[#14171d] dark:hover:border-blue-500/50 dark:hover:bg-[#191d25]"
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700 transition-colors group-hover:bg-blue-600 group-hover:text-white dark:bg-slate-800/80 dark:text-slate-300">
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {item.title}
                      </div>
                      <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                        {item.subtitle}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Pinned Bookmarks & Recent Activity */}
          {(bookmarks.length > 0 || history.length > 0) && (
            <div className="grid grid-cols-1 gap-6 border-t border-slate-200 pt-6 dark:border-slate-800/80 md:grid-cols-2">
              <div>
                <h3 className="mb-3 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Saved Bookmarks
                </h3>
                <div className="space-y-1">
                  {bookmarks.slice(0, 5).map((bm) => (
                    <button
                      key={bm.id}
                      type="button"
                      onClick={() => onNavigate(bm.url)}
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-200/60 dark:hover:bg-slate-800/60"
                    >
                      <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                        {bm.title}
                      </span>
                      <span className="shrink-0 truncate font-mono text-[11px] text-slate-400 max-w-[180px]">
                        {bm.url.replace(/^https?:\/\//, '')}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="mb-3 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Recent History
                </h3>
                {history.length === 0 ? (
                  <p className="px-2.5 py-2 text-xs text-slate-400">
                    Visited pages inside Chromium will appear here.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {history.slice(0, 5).map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => onNavigate(h.url)}
                        className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-200/60 dark:hover:bg-slate-800/60"
                      >
                        <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                          {h.title}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                          {new Date(h.visitedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <footer className="mt-10 border-t border-slate-200/80 pt-4 text-center text-xs text-slate-400 dark:border-slate-800/60 dark:text-slate-500">
          Atlas Browser · Engineering Atlas · Real Chromium Engine via Playwright &amp; CDP Screencast
        </footer>
      </div>
    </div>
  );
};
