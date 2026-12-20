import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark as BookmarkIcon,
  Download,
  FlaskConical,
  Globe,
  Home,
  Loader2,
  Lock,
  Monitor,
  Plug,
  Plus,
  RotateCw,
  Settings,
  Smartphone,
  Sparkles,
  Star,
  Tablet,
  Volume2,
  X,
  Youtube,
} from 'lucide-react';
import type {
  AgentRunState,
  AgentStepEvent,
  Bookmark,
  BrowserPreferences,
  DownloadItem,
  HealthStatus,
  HistoryEntry,
  TabInfo,
  VideoPlaybackState,
  ViewportPreset,
} from '../shared/types.ts';
import { BrowserViewport } from './components/BrowserViewport.tsx';
import { NewTabPage } from './components/NewTabPage.tsx';
import { SidePanel, type SidePanelTab } from './components/SidePanel.tsx';
import { atlasApi } from './lib/api.ts';
import { YouTubePlayer } from './components/YouTubePlayer.tsx';
import { youtubeVideoId } from './lib/youtubeUrl.ts';

const DEFAULT_PREFS: BrowserPreferences = {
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

const SESSION_ID = 'default';

export default function App() {
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [addressInput, setAddressInput] = useState('atlas://newtab');
  const [addressFocused, setAddressFocused] = useState(false);

  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [preferences, setPreferences] = useState<BrowserPreferences>(DEFAULT_PREFS);
  const [health, setHealth] = useState<HealthStatus | null>(null);

  const [panelTab, setPanelTab] = useState<SidePanelTab | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [latestFrame, setLatestFrame] = useState<{
    tabId: string;
    data: string;
    metadata?: { deviceWidth?: number; deviceHeight?: number };
  } | null>(null);
  const [videoStates, setVideoStates] = useState<Record<string, VideoPlaybackState>>({});
  const [agentRun, setAgentRun] = useState<AgentRunState | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const [youtubePlayerUrl, setYoutubePlayerUrl] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || tabs[0] || null,
    [tabs, activeTabId],
  );

  // Sync Tailwind dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const dark =
        preferences.theme === 'dark' ||
        (preferences.theme === 'system' &&
          window.matchMedia('(prefers-color-scheme: dark)').matches);
      root.classList.toggle('dark', dark);
    };
    apply();
    if (preferences.theme === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [preferences.theme]);

  // Keep address bar in sync with active tab unless user is typing
  useEffect(() => {
    if (!addressFocused && activeTab) {
      setAddressInput(activeTab.url);
    }
  }, [activeTab?.url, activeTab?.id, addressFocused]);

  // Keyboard shortcuts (Ctrl/Cmd+L focus address, Ctrl/Cmd+T new tab)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        addressRef.current?.focus();
        addressRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Load independent UI data even while the hosted browser is starting.
  useEffect(() => {
    let mounted = true;
    let retry: number | undefined;
    let attempts = 0;
    const load = <T,>(promise: Promise<T>, apply: (value: T) => void) => {
      promise.then((value) => { if (mounted) apply(value); }).catch(() => {});
    };
    load(atlasApi.getBookmarks(), (r) => setBookmarks(r.bookmarks));
    load(atlasApi.getHistory(), (r) => setHistory(r.history));
    load(atlasApi.getDownloads(), (r) => setDownloads(r.downloads));
    load(atlasApi.getPreferences(), (r) => setPreferences(r.preferences));
    load(atlasApi.health(), setHealth);
    load(atlasApi.getLatestAgentRun(SESSION_ID), (r) => { if (r.run) setAgentRun(r.run); });
    async function startSession() {
      try {
        const result = await atlasApi.initSession(SESSION_ID);
        if (!result.ok || !Array.isArray(result.tabs)) throw new Error('The hosted browser is starting or unavailable.');
        if (!mounted) return;
        setTabs(result.tabs);
        setActiveTabId(result.activeTabId);
        setBootError(null);
      } catch (error) {
        if (!mounted) return;
        setBootError(error instanceof Error ? error.message : 'The hosted browser is unavailable.');
        retry = window.setTimeout(startSession, Math.min(30000, 1000 * 2 ** Math.min(attempts++, 5)));
      }
    }
    startSession();
    return () => {
      mounted = false;
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [bootAttempt]);

  // WebSocket live CDP screencast & real-time browser state stream
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | undefined;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/browser`);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        ws.send(
          JSON.stringify({
            type: 'subscribe',
            sessionId: SESSION_ID,
            tabId: activeTabId || undefined,
          }),
        );
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'tabs:updated') {
            setTabs(msg.tabs || []);
            if (msg.activeTabId) setActiveTabId(msg.activeTabId);
          } else if (msg.type === 'frame') {
            setLatestFrame({ tabId: msg.tabId, data: msg.data, metadata: msg.metadata });
          } else if (msg.type === 'media:updated' && msg.tabId && msg.state) {
            setVideoStates((prev) => ({ ...prev, [msg.tabId]: msg.state }));
          } else if (msg.type === 'download:updated' && msg.item) {
            setDownloads((prev) => {
              const idx = prev.findIndex((d) => d.id === msg.item.id);
              if (idx >= 0) {
                const copy = [...prev];
                copy[idx] = msg.item;
                return copy;
              }
              return [msg.item, ...prev];
            });
          } else if (msg.type === 'agent:state' && msg.state) {
            setAgentRun(msg.state);
          } else if (msg.type === 'agent:step' && msg.step) {
            const step = msg.step as AgentStepEvent;
            setAgentRun((prev) => {
              if (!prev || prev.runId !== step.runId) return prev;
              if (prev.steps.some((s) => s.id === step.id)) return prev;
              return { ...prev, steps: [...prev.steps, step] };
            });
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  // Re-subscribe screencast when active tab changes
  useEffect(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && activeTabId) {
      wsRef.current.send(
        JSON.stringify({
          type: 'subscribe',
          sessionId: SESSION_ID,
          tabId: activeTabId,
        }),
      );
      atlasApi.mediaState(SESSION_ID, activeTabId).then((res) => {
        if (res.ok && res.data) {
          setVideoStates((prev) => ({ ...prev, [activeTabId]: res.data! }));
        }
      }).catch(() => {});
    }
  }, [activeTabId]);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  }, []);

  const handleNavigate = useCallback(
    async (rawUrl: string) => {
      if (/^(?:https?:\/\/)?(?:www\.|m\.|music\.)?youtube\.com\/?(?:[?#].*)?$/i.test(rawUrl.trim())) {
        setYoutubePlayerUrl('');
        setAddressFocused(false);
        return;
      }
      if (/[./]/.test(rawUrl) && youtubeVideoId(rawUrl)) {
        setYoutubePlayerUrl(rawUrl);
        setAddressFocused(false);
        return;
      }
      if (!activeTab) return;
      setAddressFocused(false);
      setAddressInput(rawUrl);
      setNavigationError(null);
      try {
        const result = await atlasApi.navigate(SESSION_ID, activeTab.id, rawUrl);
        if (!result.ok) setNavigationError(result.error?.message || 'Navigation failed. Please retry.');
        else atlasApi.getHistory().then((r) => setHistory(r.history)).catch(() => {});
      } catch (error) {
        setNavigationError(error instanceof Error ? error.message : 'Navigation failed. Please retry.');
      }
    },
    [activeTab],
  );

  const handleNewTab = async () => {
    const res = await atlasApi.newTab(SESSION_ID, 'atlas://newtab');
    if (res.ok && res.data) {
      setActiveTabId(res.data.id);
    }
  };

  const handleCloseTab = async (tabId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const res = await atlasApi.closeTab(SESSION_ID, tabId);
    if (res.ok && res.data?.activeTabId) {
      setActiveTabId(res.data.activeTabId);
    }
  };

  const handleSwitchTab = async (tabId: string) => {
    setActiveTabId(tabId);
    await atlasApi.switchTab(SESSION_ID, tabId);
  };

  const handleViewportChange = async (preset: ViewportPreset) => {
    if (!activeTab) return;
    await atlasApi.setViewport(SESSION_ID, activeTab.id, preset);
  };

  const isBookmarked = useMemo(
    () => Boolean(activeTab && bookmarks.some((b) => b.url === activeTab.url)),
    [activeTab, bookmarks],
  );

  const handleToggleBookmark = async () => {
    if (!activeTab || activeTab.isInternal) return;
    if (isBookmarked) {
      const res = await atlasApi.removeBookmark(activeTab.url);
      setBookmarks(res.bookmarks);
    } else {
      const res = await atlasApi.addBookmark({
        title: activeTab.title || activeTab.url,
        url: activeTab.url,
        favicon: activeTab.favicon,
      });
      setBookmarks(res.bookmarks);
    }
  };

  const handleUpdatePreferences = async (patch: Partial<BrowserPreferences>) => {
    const res = await atlasApi.updatePreferences(patch);
    setPreferences(res.preferences);
  };

  const togglePanel = (tab: SidePanelTab) => {
    setPanelTab((prev) => (prev === tab ? null : tab));
    if (tab === 'tests' || tab === 'agent') {
      atlasApi.health().then(setHealth).catch(() => {});
    }
  };

  const currentVideoState = activeTab ? videoStates[activeTab.id] ?? null : null;
  const isSecure = activeTab ? activeTab.url.startsWith('https://') : false;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-slate-100 text-slate-900 dark:bg-[#0c0e12] dark:text-slate-100">
      {/* TOP BROWSER CHROME: TAB STRIP */}
      <div className="flex h-9 shrink-0 items-end gap-1 border-b border-slate-200 bg-slate-200/80 px-2 pt-1 dark:border-slate-800/80 dark:bg-[#090b0f]">
        <div className="no-scrollbar flex flex-1 items-end gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                tabIndex={0}
                onClick={() => handleSwitchTab(tab.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSwitchTab(tab.id);
                }}
                className={`group flex h-8 min-w-[120px] max-w-[210px] shrink-0 cursor-pointer items-center gap-2 rounded-t-lg border-x border-t px-2.5 text-xs transition-colors ${
                  active
                    ? 'border-slate-200 bg-white text-slate-900 dark:border-slate-800 dark:bg-[#14171d] dark:text-slate-100'
                    : 'border-transparent bg-transparent text-slate-600 hover:bg-slate-300/40 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/40 dark:hover:text-slate-200'
                }`}
              >
                {tab.isLoading ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
                ) : tab.favicon ? (
                  <img
                    src={tab.favicon}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="h-3.5 w-3.5 shrink-0 rounded-sm"
                  />
                ) : (
                  <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                )}
                <span className="flex-1 truncate font-medium">{tab.title || 'New Tab'}</span>
                {tab.isPlayingAudio && (
                  <Volume2 className="h-3 w-3 shrink-0 text-blue-600 dark:text-blue-400" />
                )}
                <button
                  type="button"
                  onClick={(e) => handleCloseTab(tab.id, e)}
                  aria-label={`Close tab ${tab.title}`}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-slate-200 dark:hover:bg-slate-700"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={handleNewTab}
            title="New Tab"
            className="mb-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-300/60 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* NAVIGATION TOOLBAR */}
      <div className="relative flex h-12 shrink-0 items-center gap-1.5 border-b border-slate-200 bg-white px-2 dark:border-slate-800 dark:bg-[#14171d] sm:gap-2 sm:px-3">
        {/* Back / Forward / Reload / Home */}
        <div className="hidden items-center gap-0.5 sm:flex">
          <button
            type="button"
            disabled={!activeTab || !activeTab.canGoBack}
            onClick={() => activeTab && atlasApi.back(SESSION_ID, activeTab.id)}
            title="Back"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-35 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!activeTab || !activeTab.canGoForward}
            onClick={() => activeTab && atlasApi.forward(SESSION_ID, activeTab.id)}
            title="Forward"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-35 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <ArrowRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => activeTab && atlasApi.reload(SESSION_ID, activeTab.id)}
            title="Reload"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCw className={`h-3.5 w-3.5 ${activeTab?.isLoading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => handleNavigate(preferences.homepage || 'atlas://newtab')}
            title="Home"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Home className="h-4 w-4" />
          </button>
        </div>

        {/* Address / Search Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleNavigate(addressInput);
            addressRef.current?.blur();
          }}
          className="flex h-8 flex-1 items-center gap-2 rounded-lg border border-slate-200 bg-slate-100/80 px-2.5 transition-colors focus-within:border-blue-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/20 dark:border-slate-700/80 dark:bg-[#0c0e12] dark:focus-within:border-blue-500"
        >
          {isSecure ? (
            <Lock className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          )}
          <input
            ref={addressRef}
            type="text"
            value={addressInput}
            onChange={(e) => setAddressInput(e.target.value)}
            onFocus={(e) => {
              setAddressFocused(true);
              e.target.select();
            }}
            onBlur={() => setAddressFocused(false)}
            placeholder="Search or enter URL…"
            aria-label="Address and search bar"
            className="w-full min-w-0 bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100"
          />
          {activeTab && !activeTab.isInternal && (
            <button
              type="button"
              onClick={handleToggleBookmark}
              title={isBookmarked ? 'Remove bookmark' : 'Bookmark this page'}
              className="shrink-0 text-slate-400 hover:text-amber-500"
            >
              <Star
                className={`h-3.5 w-3.5 ${isBookmarked ? 'fill-amber-400 text-amber-400' : ''}`}
              />
            </button>
          )}
        </form>

        {/* Viewport Preset Switcher (desktop only) */}
        <div className="hidden items-center rounded-lg border border-slate-200 p-0.5 dark:border-slate-700/80 lg:flex">
          {(
            [
              ['desktop', Monitor, 'Desktop (1280×720)'],
              ['tablet', Tablet, 'Tablet (820×1080)'],
              ['mobile', Smartphone, 'Mobile (390×844)'],
            ] as const
          ).map(([preset, Icon, title]) => {
            const active = activeTab?.viewport.preset === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => handleViewportChange(preset)}
                title={title}
                className={`flex h-6 w-7 items-center justify-center rounded-md transition-colors ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-blue-600'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            );
          })}
        </div>

        {/* Utility Panel Toggles */}
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setYoutubePlayerUrl(activeTab && youtubeVideoId(activeTab.url) ? activeTab.url : '')}
            title="YouTube player"
            aria-label="YouTube player"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-red-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Youtube className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => togglePanel('agent')}
            title="AI Browser Agent"
            className={`inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors whitespace-nowrap ${
              panelTab === 'agent'
                ? 'bg-blue-600 text-white'
                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Agent</span>
          </button>
          <button
            type="button"
            onClick={() => togglePanel('library')}
            title="Bookmarks & History"
            className={`hidden h-8 w-8 items-center justify-center rounded-lg sm:flex ${
              panelTab === 'library'
                ? 'bg-slate-900 text-white dark:bg-slate-700'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <BookmarkIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => togglePanel('downloads')}
            title="Downloads"
            className={`hidden h-8 w-8 items-center justify-center rounded-lg sm:flex ${
              panelTab === 'downloads'
                ? 'bg-slate-900 text-white dark:bg-slate-700'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Download className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => togglePanel('mcp')}
            title="MCP Server & Tools"
            className={`hidden h-8 w-8 items-center justify-center rounded-lg sm:flex ${
              panelTab === 'mcp'
                ? 'bg-slate-900 text-white dark:bg-slate-700'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Plug className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => togglePanel('tests')}
            title="Diagnostics & Tests"
            className={`hidden h-8 w-8 items-center justify-center rounded-lg sm:flex ${
              panelTab === 'tests'
                ? 'bg-slate-900 text-white dark:bg-slate-700'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <FlaskConical className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => togglePanel('settings')}
            title="Settings & Privacy"
            className={`flex h-8 w-8 items-center justify-center rounded-lg ${
              panelTab === 'settings'
                ? 'bg-slate-900 text-white dark:bg-slate-700'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>

        {/* Real loading progress bar */}
        {activeTab?.isLoading && (
          <div className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] bg-transparent">
            <div
              className="h-full bg-blue-600 transition-all duration-300"
              style={{ width: `${Math.max(15, activeTab.progress)}%` }}
            />
          </div>
        )}
      </div>

      {/* MAIN CONTENT AREA: REAL VIEWPORT + OPTIONAL SIDE PANEL */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <main className="relative min-w-0 flex-1 overflow-hidden">
          {(bootError || navigationError) && (
            <div role="alert" className="absolute inset-x-3 top-3 z-10 flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-50 p-3 text-sm text-amber-950 shadow dark:bg-[#302518] dark:text-amber-100">
              <span className="flex-1">{bootError ? bootError + ' Retrying automatically.' : navigationError}</span>
              {bootError && <button type="button" onClick={() => setBootAttempt((n) => n + 1)} className="font-semibold underline">Retry now</button>}
              {navigationError && <button type="button" onClick={() => setNavigationError(null)} aria-label="Dismiss navigation error"><X className="h-4 w-4" /></button>}
            </div>
          )}
          {!activeTab || activeTab.isInternal ? (
            <NewTabPage
              bookmarks={bookmarks}
              history={history}
              onNavigate={handleNavigate}
              onOpenPanel={(p) => togglePanel(p)}
            />
          ) : (
            <BrowserViewport
              tab={activeTab}
              latestFrame={latestFrame}
              videoState={currentVideoState}
              connected={wsConnected}
              onPointer={(ev) => sendWs({ type: 'pointer', event: ev })}
              onKey={(ev) => sendWs({ type: 'key', event: ev })}
              onReload={() => activeTab && atlasApi.reload(SESSION_ID, activeTab.id)}
              onMediaCommand={(cmd) => {
                if (activeTab) {
                  atlasApi.mediaControl(SESSION_ID, activeTab.id, cmd).then((res) => {
                    if (res.data?.state) {
                      setVideoStates((prev) => ({ ...prev, [activeTab.id]: res.data!.state }));
                    }
                  }).catch(() => {});
                }
              }}
            />
          )}
        </main>

        {panelTab && (
          <div className="absolute inset-0 z-20 sm:static sm:z-auto sm:flex">
            <SidePanel
              activeTab={panelTab}
              onSelectTab={setPanelTab}
              onClose={() => setPanelTab(null)}
              sessionId={SESSION_ID}
              activeBrowserTabId={activeTab?.id ?? null}
              bookmarks={bookmarks}
              history={history}
              downloads={downloads}
              preferences={preferences}
              health={health}
              agentRun={agentRun}
              onAgentRunChange={setAgentRun}
              onNavigate={(url) => {
                handleNavigate(url);
                if (window.innerWidth < 640) setPanelTab(null);
              }}
              onRemoveBookmark={async (id) => {
                const res = await atlasApi.removeBookmark(id);
                setBookmarks(res.bookmarks);
              }}
              onClearHistory={async () => {
                const res = await atlasApi.clearHistory();
                setHistory(res.history);
              }}
              onClearDownloads={async () => {
                const res = await atlasApi.clearDownloads();
                setDownloads(res.downloads);
              }}
              onUpdatePreferences={handleUpdatePreferences}
              onClearSession={async () => {
                await atlasApi.clearSession(SESSION_ID);
              }}
            />
          </div>
        )}
      </div>

      {youtubePlayerUrl !== null && (
        <YouTubePlayer initialUrl={youtubePlayerUrl} onClose={() => setYoutubePlayerUrl(null)} />
      )}

      {/* MOBILE BOTTOM NAV BAR (<= 44px height) */}
      <nav className="flex h-11 shrink-0 items-center justify-around border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-[#14171d] sm:hidden">
        <button
          type="button"
          disabled={!activeTab?.canGoBack}
          onClick={() => activeTab && atlasApi.back(SESSION_ID, activeTab.id)}
          className="flex h-10 w-10 items-center justify-center text-slate-600 disabled:opacity-30 dark:text-slate-300"
          aria-label="Back"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <button
          type="button"
          disabled={!activeTab?.canGoForward}
          onClick={() => activeTab && atlasApi.forward(SESSION_ID, activeTab.id)}
          className="flex h-10 w-10 items-center justify-center text-slate-600 disabled:opacity-30 dark:text-slate-300"
          aria-label="Forward"
        >
          <ArrowRight className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => handleNavigate(preferences.homepage || 'atlas://newtab')}
          className="flex h-10 w-10 items-center justify-center text-slate-600 dark:text-slate-300"
          aria-label="Home"
        >
          <Home className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => togglePanel('library')}
          className="flex h-10 w-10 items-center justify-center text-slate-600 dark:text-slate-300"
          aria-label="Bookmarks and history"
        >
          <BookmarkIcon className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => togglePanel('tests')}
          className="flex h-10 w-10 items-center justify-center text-slate-600 dark:text-slate-300"
          aria-label="Diagnostics and tests"
        >
          <FlaskConical className="h-4 w-4" />
        </button>
      </nav>
    </div>
  );
}
