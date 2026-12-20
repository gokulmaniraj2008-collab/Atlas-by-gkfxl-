import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bookmark as BookmarkIcon,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FlaskConical,
  Loader2,
  Play,
  Plug,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AgentRunState,
  BrowserProviderMode,
  BrowserProviderResponse,
  Bookmark,
  BrowserPreferences,
  DownloadItem,
  HealthStatus,
  HistoryEntry,
  McpToolDefinition,
  SearchEngine,
  TestSuiteReport,
  ThemeMode,
  ViewportPreset,
} from '../../shared/types.ts';
import { atlasApi } from '../lib/api.ts';

export type SidePanelTab = 'agent' | 'library' | 'downloads' | 'mcp' | 'tests' | 'settings';

interface SidePanelProps {
  activeTab: SidePanelTab;
  onSelectTab: (tab: SidePanelTab) => void;
  onClose: () => void;
  sessionId: string;
  activeBrowserTabId: string | null;
  bookmarks: Bookmark[];
  history: HistoryEntry[];
  downloads: DownloadItem[];
  preferences: BrowserPreferences;
  health: HealthStatus | null;
  agentRun: AgentRunState | null;
  onAgentRunChange: (run: AgentRunState | null) => void;
  onNavigate: (url: string) => void;
  onRemoveBookmark: (id: string) => void;
  onClearHistory: () => void;
  onClearDownloads: () => void;
  onUpdatePreferences: (patch: Partial<BrowserPreferences>) => void;
  onClearSession: () => void;
}

const AGENT_EXAMPLES = [
  'Open atlas://test-lab, fill Full Name with Gokul, select AI Agent Researcher, and submit the form',
  'Navigate to atlas://test-lab and start the HTML5 video player',
  'Go to wikipedia.org and extract the main page summary',
];

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SidePanel: React.FC<SidePanelProps> = ({
  activeTab,
  onSelectTab,
  onClose,
  sessionId,
  activeBrowserTabId,
  bookmarks,
  history,
  downloads,
  preferences,
  health,
  agentRun,
  onAgentRunChange,
  onNavigate,
  onRemoveBookmark,
  onClearHistory,
  onClearDownloads,
  onUpdatePreferences,
  onClearSession,
}) => {
  const [goal, setGoal] = useState('');
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentStarting, setAgentStarting] = useState(false);

  const [libSection, setLibSection] = useState<'bookmarks' | 'history'>('bookmarks');
  const [libSearch, setLibSearch] = useState('');

  const [mcpTools, setMcpTools] = useState<McpToolDefinition[]>([]);
  const [selectedTool, setSelectedTool] = useState('browser_get_state');
  const [mcpArgsText, setMcpArgsText] = useState('{\n  "sessionId": "default"\n}');
  const [mcpOutput, setMcpOutput] = useState<string | null>(null);
  const [mcpRunning, setMcpRunning] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);

  const [includeSmoke, setIncludeSmoke] = useState(false);
  const [testRunning, setTestRunning] = useState(false);
  const [testReport, setTestReport] = useState<TestSuiteReport | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const [sessionClearedNote, setSessionClearedNote] = useState(false);
  const [providerStatus, setProviderStatus] = useState<BrowserProviderResponse | null>(null);
  const [providerBusy, setProviderBusy] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab === 'mcp') {
      atlasApi.getMcpTools().then((res) => setMcpTools(res.tools || [])).catch(() => {});
    }
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== 'settings') return;
    let active = true;
    const refresh = () => atlasApi.getBrowserProvider()
      .then((res) => {
        if (active) {
          setProviderStatus(res);
          setProviderError(null);
        }
      })
      .catch((err) => {
        if (active) setProviderError(err instanceof Error ? err.message : String(err));
      });
    void refresh();
    const interval = window.setInterval(refresh, 5000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [activeTab]);

  const handleSelectBrowserProvider = async (provider: BrowserProviderMode, reconnect = false) => {
    setProviderBusy(true);
    setProviderError(null);
    setProviderStatus((current) => current
      ? { ...current, provider: { ...current.provider, selectedProvider: provider, state: 'connecting', lastError: null } }
      : current);
    try {
      const result = reconnect
        ? await atlasApi.reconnectBrowserProvider()
        : await atlasApi.selectBrowserProvider(provider);
      setProviderStatus(result);
      if (!result.ok) setProviderError(result.error || result.provider.lastError || 'Could not connect to the selected provider.');
      if (activeTab === 'mcp') {
        const tools = await atlasApi.getMcpTools();
        setMcpTools(tools.tools || []);
      }
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : String(err));
    } finally {
      setProviderBusy(false);
    }
  };

  const handleRunAgent = async (e?: React.FormEvent, customGoal?: string) => {
    e?.preventDefault();
    const g = (customGoal ?? goal).trim();
    if (!g || !activeBrowserTabId) return;
    setAgentError(null);
    setAgentStarting(true);
    try {
      const res = await atlasApi.runAgent(sessionId, activeBrowserTabId, g);
      if (!res.ok || !res.run) {
        setAgentError(res.error || 'Could not start agent.');
      } else {
        onAgentRunChange(res.run);
        setGoal('');
      }
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : String(err));
    } finally {
      setAgentStarting(false);
    }
  };

  const handleCancelAgent = async () => {
    if (!agentRun) return;
    await atlasApi.cancelAgent(agentRun.runId).catch(() => {});
  };

  const handleConfirm = async (approved: boolean) => {
    if (!agentRun?.pendingConfirmation) return;
    await atlasApi
      .confirmAgentAction(agentRun.runId, agentRun.pendingConfirmation.id, approved)
      .catch(() => {});
  };

  const handleSelectMcpTool = (name: string) => {
    setSelectedTool(name);
    setMcpOutput(null);
    const defaults: Record<string, Record<string, unknown>> = {
      browser_navigate: { sessionId, url: 'atlas://test-lab' },
      browser_click: { sessionId, selector: '#btn-play' },
      browser_fill: { sessionId, selector: '#lab-name', value: 'Gokul' },
      browser_type: { sessionId, selector: '#lab-name', text: 'Engineering Atlas' },
      browser_select: { sessionId, selector: '#lab-role', value: 'researcher' },
      browser_hover: { sessionId, selector: '#btn-hover' },
      browser_scroll: { sessionId, deltaX: 0, deltaY: 420 },
      browser_press_key: { sessionId, key: 'Enter' },
      browser_wait: { sessionId, ms: 500 },
      browser_new_tab: { sessionId, url: 'atlas://newtab' },
      browser_close_tab: { sessionId, tabId: activeBrowserTabId || '' },
      browser_switch_tab: { sessionId, tabId: activeBrowserTabId || '' },
    };
    setMcpArgsText(JSON.stringify(defaults[name] || { sessionId }, null, 2));
  };

  const handleCallMcp = async () => {
    setMcpRunning(true);
    setMcpOutput(null);
    try {
      const parsed = JSON.parse(mcpArgsText || '{}') as Record<string, unknown>;
      const res = await atlasApi.callMcpTool(selectedTool, parsed);
      // Truncate huge base64 screenshot payload in visual preview
      if (selectedTool === 'browser_screenshot' && res.ok && res.data && typeof res.data === 'object') {
        const d = res.data as { base64?: string; width?: number; height?: number; mimeType?: string };
        setMcpOutput(
          JSON.stringify(
            {
              ...res,
              data: {
                mimeType: d.mimeType,
                width: d.width,
                height: d.height,
                base64Preview: `${(d.base64 || '').slice(0, 64)}… (${Math.round(((d.base64 || '').length * 0.75) / 1024)} KB)`,
              },
            },
            null,
            2,
          ),
        );
      } else {
        setMcpOutput(JSON.stringify(res, null, 2));
      }
    } catch (err) {
      setMcpOutput(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
    } finally {
      setMcpRunning(false);
    }
  };

  const handleCopyMcpConfig = () => {
    const endpoint = `${window.location.origin}/api/mcp`;
    const cfg = JSON.stringify(
      {
        mcpServers: {
          'atlas-browser': {
            url: endpoint,
            transport: 'http-jsonrpc',
          },
        },
      },
      null,
      2,
    );
    navigator.clipboard.writeText(cfg).catch(() => {});
    setCopiedConfig(true);
    setTimeout(() => setCopiedConfig(false), 1800);
  };

  const handleRunTests = async () => {
    setTestRunning(true);
    setTestError(null);
    try {
      const res = await atlasApi.runTests(includeSmoke);
      setTestReport(res.report);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestRunning(false);
    }
  };

  const panelTabs: Array<{ id: SidePanelTab; label: string; icon: React.ElementType }> = [
    { id: 'agent', label: 'Agent', icon: Sparkles },
    { id: 'library', label: 'Library', icon: BookmarkIcon },
    { id: 'downloads', label: 'Files', icon: Download },
    { id: 'mcp', label: 'MCP', icon: Plug },
    { id: 'tests', label: 'Tests', icon: FlaskConical },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const isRunningAgent = agentRun?.status === 'running' || agentRun?.status === 'awaiting_confirmation';

  const filteredBookmarks = bookmarks.filter(
    (b) =>
      b.title.toLowerCase().includes(libSearch.toLowerCase()) ||
      b.url.toLowerCase().includes(libSearch.toLowerCase()),
  );
  const filteredHistory = history.filter(
    (h) =>
      h.title.toLowerCase().includes(libSearch.toLowerCase()) ||
      h.url.toLowerCase().includes(libSearch.toLowerCase()),
  );

  return (
    <aside className="flex h-full w-full flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-[#11141a] sm:w-[390px] sm:shrink-0">
      {/* Drawer Header */}
      <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 dark:border-slate-800">
        <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar">
          {panelTabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelectTab(t.id)}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          title="Close side panel"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Drawer Content */}
      <div className="atlas-scroll flex-1 overflow-y-auto p-4">
        {/* AI AGENT TAB */}
        {activeTab === 'agent' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Autonomous Browser Agent
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Observe, plan, act, verify, and recover inside the active Chromium tab. Credentials, cookies, and tokens are never sent to the model.
              </p>
            </div>

            {!health?.geminiConfigured && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Configure <code className="font-mono">GEMINI_API_KEY</code> in Settings &gt; Secrets to enable AI agent execution.
                </span>
              </div>
            )}

            <form onSubmit={(e) => handleRunAgent(e)} className="space-y-2">
              <textarea
                rows={3}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Tell Atlas Browser what to accomplish on this tab…"
                className="w-full resize-none rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-[#0c0e12] dark:text-slate-100 dark:focus:border-blue-500"
              />
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={agentStarting || isRunningAgent || !goal.trim()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                >
                  {agentStarting || isRunningAgent ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Running Loop…
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5" />
                      Run Agent
                    </>
                  )}
                </button>
                {isRunningAgent && (
                  <button
                    type="button"
                    onClick={handleCancelAgent}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Square className="h-3 w-3" />
                    Stop
                  </button>
                )}
              </div>
            </form>

            {agentError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-700 dark:text-rose-300">
                {agentError}
              </div>
            )}

            {/* Confirmation Guardrail Card */}
            {agentRun?.pendingConfirmation && (
              <div className="space-y-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  Safety Approval Required
                </div>
                <p className="text-xs text-amber-900/90 dark:text-amber-100/90">
                  {agentRun.pendingConfirmation.reason}
                </p>
                <div className="rounded bg-black/5 px-2 py-1 font-mono text-[11px] text-slate-800 dark:bg-black/30 dark:text-slate-200">
                  {agentRun.pendingConfirmation.action} · {JSON.stringify(agentRun.pendingConfirmation.args)}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleConfirm(true)}
                    className="flex-1 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                  >
                    Approve Action
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirm(false)}
                    className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    Decline
                  </button>
                </div>
              </div>
            )}

            {/* Execution Trace */}
            {agentRun && (
              <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">Execution Trace</span>
                  <span className="font-mono text-[11px] text-slate-500 capitalize">
                    {agentRun.status.replace('_', ' ')}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Goal: {agentRun.goal}
                </p>
                <div className="space-y-1.5">
                  {agentRun.steps.map((s) => (
                    <div
                      key={s.id}
                      className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-[#0c0e12]/70"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">
                          {s.step > 0 ? `#${s.step} ` : ''}
                          {s.phase}
                        </span>
                        <span className="font-mono text-slate-400 tabular-nums">
                          {new Date(s.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                        </span>
                      </div>
                      <div className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                        {s.title}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 break-words">
                        {s.detail}
                      </div>
                    </div>
                  ))}
                </div>
                {agentRun.summary && agentRun.status !== 'running' && (
                  <div className="rounded-lg border border-slate-200 bg-slate-100/70 p-2.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-200">
                    {agentRun.summary}
                  </div>
                )}
              </div>
            )}

            {/* Quick Example Prompts */}
            {!agentRun && (
              <div className="space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-800">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Try an example
                </div>
                {AGENT_EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setGoal(ex)}
                    className="block w-full rounded-lg border border-slate-200 px-3 py-2 text-left text-xs text-slate-700 transition-colors hover:border-blue-500/40 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800/50"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* LIBRARY (BOOKMARKS & HISTORY) */}
        {activeTab === 'library' && (
          <div className="space-y-3">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80">
              <button
                type="button"
                onClick={() => setLibSection('bookmarks')}
                className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
                  libSection === 'bookmarks'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#11141a] dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Bookmarks ({bookmarks.length})
              </button>
              <button
                type="button"
                onClick={() => setLibSection('history')}
                className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
                  libSection === 'history'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#11141a] dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                History ({history.length})
              </button>
            </div>

            <input
              type="text"
              value={libSearch}
              onChange={(e) => setLibSearch(e.target.value)}
              placeholder={`Search ${libSection}…`}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-[#0c0e12] dark:text-slate-100"
            />

            {libSection === 'bookmarks' ? (
              <div className="space-y-1">
                {filteredBookmarks.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-400">No bookmarks found.</p>
                ) : (
                  filteredBookmarks.map((b) => (
                    <div
                      key={b.id}
                      className="group flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 hover:bg-slate-100 dark:hover:bg-slate-800/60"
                    >
                      <button
                        type="button"
                        onClick={() => onNavigate(b.url)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">
                          {b.title}
                        </div>
                        <div className="truncate font-mono text-[11px] text-slate-400">
                          {b.url}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveBookmark(b.id)}
                        className="rounded p-1 text-slate-400 opacity-0 transition-opacity hover:bg-slate-200 hover:text-rose-600 group-hover:opacity-100 dark:hover:bg-slate-700"
                        title="Remove bookmark"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {history.length > 0 && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={onClearHistory}
                      className="text-[11px] font-medium text-rose-600 hover:underline dark:text-rose-400"
                    >
                      Clear browsing history
                    </button>
                  </div>
                )}
                <div className="space-y-1">
                  {filteredHistory.length === 0 ? (
                    <p className="py-6 text-center text-xs text-slate-400">No browsing history yet.</p>
                  ) : (
                    filteredHistory.map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => onNavigate(h.url)}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800/60"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">
                            {h.title}
                          </div>
                          <div className="truncate font-mono text-[11px] text-slate-400">
                            {h.url}
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-slate-400 tabular-nums">
                          <Clock className="h-3 w-3" />
                          {new Date(h.visitedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* DOWNLOADS */}
        {activeTab === 'downloads' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Downloads
              </h2>
              {downloads.length > 0 && (
                <button
                  type="button"
                  onClick={onClearDownloads}
                  className="text-[11px] font-medium text-slate-500 hover:text-slate-900 hover:underline dark:hover:text-slate-200"
                >
                  Clear list
                </button>
              )}
            </div>
            {downloads.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-400 dark:border-slate-800">
                Files downloaded through Chromium appear here. Try the download link inside <button type="button" onClick={() => onNavigate('atlas://test-lab')} className="text-blue-600 hover:underline dark:text-blue-400">Atlas Test Lab</button>.
              </div>
            ) : (
              <div className="space-y-2">
                {downloads.map((d) => (
                  <div
                    key={d.id}
                    className="rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {d.filename}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                          {d.state} · {formatBytes(d.totalBytes)}
                        </div>
                      </div>
                      {d.state === 'completed' && (
                        <a
                          href={`/api/downloads/${encodeURIComponent(d.id)}/file`}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                        >
                          <Download className="h-3 w-3" />
                          Save
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* MCP TOOLS */}
        {activeTab === 'mcp' && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  MCP Server &amp; Tools
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {mcpTools.length > 0
                    ? `${mcpTools.length} discovered tools at `
                    : 'Discovering tools at '}
                  <code className="font-mono">/api/mcp</code>
                </p>
              </div>
              <button
                type="button"
                onClick={handleCopyMcpConfig}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {copiedConfig ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedConfig ? 'Copied' : 'Copy Config'}
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Select Tool
              </label>
              <select
                value={selectedTool}
                onChange={(e) => handleSelectMcpTool(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-[#0c0e12] dark:text-slate-100"
              >
                {mcpTools.map((t) => (
                  <option key={t.name} value={t.name} className="bg-white dark:bg-slate-900">
                    {t.name}
                  </option>
                ))}
              </select>
              {mcpTools.find((t) => t.name === selectedTool)?.description && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {mcpTools.find((t) => t.name === selectedTool)?.description}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Arguments (JSON)
              </label>
              <textarea
                rows={4}
                value={mcpArgsText}
                onChange={(e) => setMcpArgsText(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-[#0c0e12] dark:text-slate-100"
              />
              <button
                type="button"
                onClick={handleCallMcp}
                disabled={mcpRunning}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {mcpRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                Execute Tool
              </button>
            </div>

            {mcpOutput && (
              <pre className="atlas-scroll max-h-64 overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-[10px] leading-relaxed text-slate-200 dark:border-slate-800">
                {mcpOutput}
              </pre>
            )}
          </div>
        )}

        {/* DIAGNOSTICS & AUTOMATED TESTS */}
        {activeTab === 'tests' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Verification &amp; Diagnostics
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Runs real isolated Playwright tests against Chromium.
              </p>
            </div>

            {health && (
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-[#0c0e12]">
                <div>
                  <div className="text-[11px] text-slate-400">Chromium</div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">
                    {health.chromiumAvailable ? 'Available' : 'Missing'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Sessions / Tabs</div>
                  <div className="font-mono font-medium text-slate-900 tabular-nums dark:text-slate-100">
                    {health.activeSessions} / {health.activeTabs}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">MCP Tools</div>
                  <div className="font-mono font-medium text-slate-900 tabular-nums dark:text-slate-100">
                    {health.mcpToolsCount} registered
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Memory</div>
                  <div className="font-mono font-medium text-slate-900 tabular-nums dark:text-slate-100">
                    {health.memoryMb} MB
                  </div>
                </div>
              </div>
            )}

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={includeSmoke}
                onChange={(e) => setIncludeSmoke(e.target.checked)}
                className="h-3.5 w-3.5 accent-blue-600"
              />
              Include live Google &amp; YouTube smoke tests
            </label>

            <button
              type="button"
              onClick={handleRunTests}
              disabled={testRunning}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {testRunning ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Running 15 Real Chromium Tests…
                </>
              ) : (
                <>
                  <FlaskConical className="h-3.5 w-3.5" />
                  Run Automated Suite
                </>
              )}
            </button>

            {testError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-700 dark:text-rose-300">
                {testError}
              </div>
            )}

            {testReport && (
              <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">Results</span>
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    {testReport.passed} pass · {testReport.failed} fail · {testReport.skipped} skip
                  </span>
                </div>
                <div className="space-y-1.5">
                  {testReport.results.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-start gap-2 rounded-lg border border-slate-200/80 p-2 text-xs dark:border-slate-800"
                    >
                      {r.status === 'pass' ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                      ) : r.status === 'fail' ? (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
                      ) : (
                        <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            {String(r.number).padStart(2, '0')}. {r.name}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                            {r.durationMs}ms
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 break-words">
                          {r.error || r.detail}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* SETTINGS & PRIVACY */}
        {activeTab === 'settings' && (
          <div className="space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Settings &amp; Privacy
            </h2>

            <section className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <div>
                <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">Browser provider</h3>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                  This provider selects the Gemini agent's browser backend and exposes discovered Chrome tools. Attach mode requires a dedicated Chrome profile already listening on localhost port 9222.
                </p>
              </div>
              <select
                value={providerStatus?.provider.selectedProvider || 'atlas-managed'}
                onChange={(event) => void handleSelectBrowserProvider(event.target.value as BrowserProviderMode)}
                disabled={providerBusy}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-[#0c0e12] dark:text-slate-100"
              >
                <option value="atlas-managed">Atlas-managed Playwright Chromium</option>
                <option value="chrome-mcp-launch">Official Chrome DevTools MCP (launch)</option>
                <option value="chrome-mcp-cdp">Official Chrome DevTools MCP (localhost CDP)</option>
              </select>
              {providerBusy && (
                <p className="inline-flex items-center gap-1.5 text-[11px] text-blue-600 dark:text-blue-400">
                  <Loader2 className="h-3 w-3 animate-spin" /> Connecting to selected MCP provider…
                </p>
              )}
              {providerStatus && (
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-[11px]">
                  <dt className="text-slate-500 dark:text-slate-400">Provider</dt>
                  <dd className="text-right font-medium text-slate-800 dark:text-slate-200">
                    {providerStatus.provider.selectedProvider === 'atlas-managed'
                      ? 'Atlas Playwright'
                      : providerStatus.provider.selectedProvider === 'chrome-mcp-launch'
                        ? 'Official Chrome MCP'
                        : 'Chrome MCP · localhost CDP'}
                  </dd>
                  <dt className="text-slate-500 dark:text-slate-400">Connection</dt>
                  <dd className="text-right font-medium text-slate-800 dark:text-slate-200">
                    {providerStatus.provider.selectedProvider === 'atlas-managed'
                      ? providerStatus.atlasManaged?.browserProcessRunning ? 'Connected' : 'Disconnected'
                      : providerStatus.provider.state}
                  </dd>
                  <dt className="text-slate-500 dark:text-slate-400">Browser process</dt>
                  <dd className="text-right text-slate-700 dark:text-slate-300">
                    {providerStatus.provider.selectedProvider === 'atlas-managed'
                      ? providerStatus.atlasManaged?.browserProcessRunning ? 'Running' : 'Stopped'
                      : 'Unknown (not reported by MCP)'}
                  </dd>
                  <dt className="text-slate-500 dark:text-slate-400">Browser version</dt>
                  <dd className="text-right text-slate-700 dark:text-slate-300">
                    {providerStatus.provider.selectedProvider === 'atlas-managed'
                      ? providerStatus.atlasManaged?.chromeVersion || 'Not running'
                      : 'Unknown (not reported by MCP)'}
                  </dd>
                  <dt className="text-slate-500 dark:text-slate-400">Active tabs</dt>
                  <dd className="text-right text-slate-700 dark:text-slate-300">
                    {providerStatus.provider.selectedProvider === 'atlas-managed'
                      ? providerStatus.atlasManaged?.activeTabCount ?? 0
                      : 'Unknown (not reported by MCP)'}
                  </dd>
                  <dt className="text-slate-500 dark:text-slate-400">Available Chrome tools</dt>
                  <dd className="text-right text-slate-700 dark:text-slate-300">{providerStatus.provider.toolCount}</dd>
                </dl>
              )}
              {(providerError || providerStatus?.provider.lastError) && (
                <p role="alert" className="break-words rounded-lg bg-rose-500/10 p-2 text-[11px] text-rose-700 dark:text-rose-300">
                  {providerError || providerStatus?.provider.lastError}
                </p>
              )}
              {providerStatus && providerStatus.provider.selectedProvider !== 'atlas-managed' && (
                <button
                  type="button"
                  disabled={providerBusy}
                  onClick={() => void handleSelectBrowserProvider(providerStatus.provider.selectedProvider, true)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Plug className="h-3.5 w-3.5" /> Reconnect Chrome MCP
                </button>
              )}
              <p className="text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
                Atlas's visible tabs, address bar, viewport, history, bookmarks, downloads, and media controls remain on Atlas-managed Playwright. Chrome MCP is a separate session controlled through discovered tools; its tabs do not appear in the Atlas workspace. Select Atlas-managed to run the agent on the visible Atlas tab.
              </p>
            </section>

            <div className="space-y-3 border-b border-slate-200 pb-4 dark:border-slate-800">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Appearance</label>
                <div className="flex gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
                  {(['dark', 'light', 'system'] as ThemeMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onUpdatePreferences({ theme: mode })}
                      className={`flex-1 rounded-md py-1.5 text-xs font-medium capitalize transition-colors ${
                        preferences.theme === mode
                          ? 'bg-white text-slate-900 shadow-sm dark:bg-[#11141a] dark:text-white'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Search Engine</label>
                <select
                  value={preferences.searchEngine}
                  onChange={(e) => onUpdatePreferences({ searchEngine: e.target.value as SearchEngine })}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-[#0c0e12] dark:text-slate-100"
                >
                  <option value="google" className="bg-white dark:bg-slate-900">Google</option>
                  <option value="duckduckgo" className="bg-white dark:bg-slate-900">DuckDuckGo</option>
                  <option value="bing" className="bg-white dark:bg-slate-900">Bing</option>
                  <option value="brave" className="bg-white dark:bg-slate-900">Brave Search</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Default Viewport</label>
                <select
                  value={preferences.defaultViewport}
                  onChange={(e) => onUpdatePreferences({ defaultViewport: e.target.value as ViewportPreset })}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-[#0c0e12] dark:text-slate-100"
                >
                  <option value="desktop" className="bg-white dark:bg-slate-900">Desktop (1280×720)</option>
                  <option value="laptop" className="bg-white dark:bg-slate-900">Laptop (1440×900)</option>
                  <option value="tablet" className="bg-white dark:bg-slate-900">Tablet (820×1080)</option>
                  <option value="mobile" className="bg-white dark:bg-slate-900">Mobile (390×844)</option>
                </select>
              </div>
            </div>

            <div className="space-y-2.5 border-b border-slate-200 pb-4 dark:border-slate-800">
              {(
                [
                  ['blockTrackers', 'Block common ad & analytics trackers'],
                  ['blockPopups', 'Block automatic popup windows'],
                  ['persistSessions', 'Persist cookies & localStorage across restarts'],
                  ['requireConfirmationForSensitive', 'Require approval for sensitive AI actions'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex cursor-pointer items-center justify-between gap-3 text-xs">
                  <span className="text-slate-700 dark:text-slate-300">{label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(preferences[key])}
                    onChange={(e) => onUpdatePreferences({ [key]: e.target.checked })}
                    className="h-4 w-4 shrink-0 accent-blue-600"
                  />
                </label>
              ))}
            </div>

            <div className="space-y-2 border-b border-slate-200 pb-4 dark:border-slate-800">
              <div className="flex items-center justify-between text-xs">
                <label className="text-slate-700 dark:text-slate-300">Agent Max Steps</label>
                <span className="font-mono tabular-nums text-slate-500">{preferences.maxAgentSteps}</span>
              </div>
              <input
                type="range"
                min={3}
                max={15}
                value={preferences.maxAgentSteps}
                onChange={(e) => onUpdatePreferences({ maxAgentSteps: Number(e.target.value) })}
                className="w-full accent-blue-600"
              />
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={async () => {
                  await onClearSession();
                  setSessionClearedNote(true);
                  setTimeout(() => setSessionClearedNote(false), 2500);
                }}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Cookies &amp; Session Storage
              </button>
              {sessionClearedNote && (
                <p className="text-center text-[11px] text-emerald-600 dark:text-emerald-400">
                  Session cookies and localStorage cleared.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
