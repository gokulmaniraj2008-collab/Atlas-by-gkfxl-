import type {
  ActionResult,
  AgentRunState,
  BrowserProviderMode,
  BrowserProviderResponse,
  Bookmark,
  BrowserPreferences,
  DownloadItem,
  HealthStatus,
  HistoryEntry,
  McpToolDefinition,
  TabInfo,
  TestSuiteReport,
  VideoPlaybackState,
  ViewportPreset,
} from '../../shared/types.ts';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !('ok' in data)) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const atlasApi = {
  health: () => request<HealthStatus>('/api/health'),

  getBrowserProvider: () => request<BrowserProviderResponse>('/api/browser/provider'),
  selectBrowserProvider: (provider: BrowserProviderMode) =>
    request<BrowserProviderResponse>('/api/browser/provider', {
      method: 'POST',
      body: JSON.stringify({ provider }),
    }),
  reconnectBrowserProvider: () =>
    request<BrowserProviderResponse>('/api/browser/provider/reconnect', { method: 'POST' }),

  initSession: (sessionId: string) =>
    request<{ ok: boolean; sessionId: string; tabs: TabInfo[]; activeTabId: string | null }>(
      '/api/session/init',
      { method: 'POST', body: JSON.stringify({ sessionId }) },
    ),

  newTab: (sessionId: string, url = 'atlas://newtab') =>
    request<ActionResult<TabInfo>>('/api/tabs', {
      method: 'POST',
      body: JSON.stringify({ sessionId, url }),
    }),

  switchTab: (sessionId: string, tabId: string) =>
    request<ActionResult<TabInfo>>('/api/tabs/switch', {
      method: 'POST',
      body: JSON.stringify({ sessionId, tabId }),
    }),

  closeTab: (sessionId: string, tabId: string) =>
    request<ActionResult<{ activeTabId: string | null }>>(
      `/api/tabs/${encodeURIComponent(tabId)}?sessionId=${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
    ),

  navigate: (sessionId: string, tabId: string, url: string) =>
    request<ActionResult<{ url: string; title: string; status: number | null; redirects: string[] }>>(
      '/api/browser/navigate',
      { method: 'POST', body: JSON.stringify({ sessionId, tabId, url }) },
    ),

  back: (sessionId: string, tabId: string) =>
    request<ActionResult<{ url: string }>>('/api/browser/back', {
      method: 'POST',
      body: JSON.stringify({ sessionId, tabId }),
    }),

  forward: (sessionId: string, tabId: string) =>
    request<ActionResult<{ url: string }>>('/api/browser/forward', {
      method: 'POST',
      body: JSON.stringify({ sessionId, tabId }),
    }),

  reload: (sessionId: string, tabId: string) =>
    request<ActionResult<{ url: string; title: string }>>('/api/browser/reload', {
      method: 'POST',
      body: JSON.stringify({ sessionId, tabId }),
    }),

  setViewport: (sessionId: string, tabId: string, preset: ViewportPreset) =>
    request<ActionResult<{ preset: ViewportPreset; width: number; height: number }>>(
      '/api/browser/viewport',
      { method: 'POST', body: JSON.stringify({ sessionId, tabId, preset }) },
    ),

  clearSession: (sessionId: string) =>
    request<ActionResult<{ cleared: boolean }>>('/api/browser/clear-session', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),

  mediaState: (sessionId: string, tabId: string) =>
    request<ActionResult<VideoPlaybackState>>(
      `/api/media/state?sessionId=${encodeURIComponent(sessionId)}&tabId=${encodeURIComponent(tabId)}`,
    ),

  mediaControl: (sessionId: string, tabId: string, command: Record<string, unknown>) =>
    request<ActionResult<{ message: string; state: VideoPlaybackState }>>('/api/media/control', {
      method: 'POST',
      body: JSON.stringify({ sessionId, tabId, command }),
    }),

  getBookmarks: () => request<{ ok: boolean; bookmarks: Bookmark[] }>('/api/bookmarks'),
  addBookmark: (payload: { title: string; url: string; folder?: string; favicon?: string }) =>
    request<{ ok: boolean; bookmark: Bookmark; bookmarks: Bookmark[] }>('/api/bookmarks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  removeBookmark: (idOrUrl: string) =>
    request<{ ok: boolean; bookmarks: Bookmark[] }>(
      `/api/bookmarks/${encodeURIComponent(idOrUrl)}`,
      { method: 'DELETE' },
    ),

  getHistory: () => request<{ ok: boolean; history: HistoryEntry[] }>('/api/history'),
  clearHistory: () => request<{ ok: boolean; history: HistoryEntry[] }>('/api/history', { method: 'DELETE' }),

  getDownloads: () => request<{ ok: boolean; downloads: DownloadItem[] }>('/api/downloads'),
  clearDownloads: () => request<{ ok: boolean; downloads: DownloadItem[] }>('/api/downloads', { method: 'DELETE' }),

  getPreferences: () => request<{ ok: boolean; preferences: BrowserPreferences }>('/api/preferences'),
  updatePreferences: (patch: Partial<BrowserPreferences>) =>
    request<{ ok: boolean; preferences: BrowserPreferences }>('/api/preferences', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  getMcpTools: () => request<{ ok: boolean; count: number; tools: McpToolDefinition[] }>('/api/mcp/tools'),
  callMcpTool: (name: string, args: Record<string, unknown>) =>
    request<ActionResult<unknown>>('/api/mcp/call', {
      method: 'POST',
      body: JSON.stringify({ name, arguments: args }),
    }),

  getLatestAgentRun: (sessionId: string) =>
    request<{ ok: boolean; run: AgentRunState | null }>(
      `/api/agent/latest?sessionId=${encodeURIComponent(sessionId)}`,
    ),
  runAgent: (sessionId: string, tabId: string, goal: string) =>
    request<{ ok: boolean; run?: AgentRunState; error?: string }>('/api/agent/run', {
      method: 'POST',
      body: JSON.stringify({ sessionId, tabId, goal }),
    }),
  cancelAgent: (runId: string) =>
    request<{ ok: boolean }>('/api/agent/cancel', {
      method: 'POST',
      body: JSON.stringify({ runId }),
    }),
  confirmAgentAction: (runId: string, confirmationId: string, approved: boolean) =>
    request<{ ok: boolean }>('/api/agent/confirm', {
      method: 'POST',
      body: JSON.stringify({ runId, confirmationId, approved }),
    }),

  runTests: (includeLiveSmoke: boolean) =>
    request<{ ok: boolean; report: TestSuiteReport }>('/api/tests/run', {
      method: 'POST',
      body: JSON.stringify({ includeLiveSmoke }),
    }),
};
