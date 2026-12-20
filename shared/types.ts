export type ViewportPreset = 'desktop' | 'laptop' | 'tablet' | 'mobile';

export interface ViewportConfig {
  preset: ViewportPreset;
  width: number;
  height: number;
  isMobile: boolean;
  deviceScaleFactor: number;
}

export const VIEWPORT_PRESETS: Record<ViewportPreset, ViewportConfig> = {
  desktop: { preset: 'desktop', width: 1280, height: 720, isMobile: false, deviceScaleFactor: 1 },
  laptop: { preset: 'laptop', width: 1440, height: 900, isMobile: false, deviceScaleFactor: 1 },
  tablet: { preset: 'tablet', width: 820, height: 1080, isMobile: true, deviceScaleFactor: 1 },
  mobile: { preset: 'mobile', width: 390, height: 844, isMobile: true, deviceScaleFactor: 2 },
};

export interface TabInfo {
  id: string;
  sessionId: string;
  url: string;
  title: string;
  favicon: string;
  isLoading: boolean;
  progress: number;
  canGoBack: boolean;
  canGoForward: boolean;
  hasVideo: boolean;
  isPlayingAudio: boolean;
  isInternal: boolean;
  error: string | null;
  viewport: ViewportConfig;
  lastUpdated: number;
  redirectChain: string[];
}

export interface VideoTrackInfo {
  label: string;
  language: string;
  kind: string;
  mode: string;
}

export interface VideoPlaybackState {
  hasVideo: boolean;
  count: number;
  currentTime: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  muted: boolean;
  volume: number;
  playbackRate: number;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  isFullscreen: boolean;
  autoplayBlocked: boolean;
  autoplayMessage: string | null;
  bufferedEnd: number;
  isYouTube: boolean;
  src: string;
  textTracks: VideoTrackInfo[];
  qualityLabel: string | null;
}

export interface Bookmark {
  id: string;
  title: string;
  url: string;
  favicon?: string;
  folder: string;
  createdAt: number;
}

export interface HistoryEntry {
  id: string;
  title: string;
  url: string;
  favicon?: string;
  visitedAt: number;
}

export interface DownloadItem {
  id: string;
  tabId: string;
  sessionId: string;
  filename: string;
  url: string;
  state: 'in_progress' | 'completed' | 'failed' | 'canceled';
  totalBytes: number;
  savedPath?: string;
  startedAt: number;
  completedAt?: number;
  error?: string;
}

export type SearchEngine = 'google' | 'duckduckgo' | 'bing' | 'brave';
export type ThemeMode = 'dark' | 'light' | 'system';

export interface BrowserPreferences {
  theme: ThemeMode;
  searchEngine: SearchEngine;
  homepage: string;
  blockTrackers: boolean;
  blockPopups: boolean;
  requireConfirmationForSensitive: boolean;
  persistSessions: boolean;
  defaultViewport: ViewportPreset;
  maxAgentSteps: number;
  maxAgentSeconds: number;
}

export interface InteractiveElement {
  index: number;
  tag: string;
  role: string;
  type?: string;
  text: string;
  placeholder?: string;
  href?: string;
  selector: string;
  sensitive: boolean;
  options?: Array<{ value: string; label: string }>;
  disabled?: boolean;
}

export interface PageObservation {
  url: string;
  title: string;
  textExcerpt: string;
  elements: InteractiveElement[];
  hasPasswordField: boolean;
  hasPaymentIndicator: boolean;
  hasCaptcha: boolean;
  captchaMessage?: string;
  video: VideoPlaybackState;
  scrollY: number;
  scrollHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface ActionResult<T = unknown> {
  ok: boolean;
  requestId: string;
  action: string;
  durationMs: number;
  data?: T;
  error?: {
    code: string;
    message: string;
    recovery: string;
  };
  verified?: boolean;
  verificationNote?: string;
}

export type AgentPhase = 'OBSERVE' | 'PLAN' | 'ACT' | 'VERIFY' | 'RECOVER' | 'CONFIRM' | 'DONE' | 'ERROR' | 'CANCELED';

export interface AgentStepEvent {
  id: string;
  runId: string;
  step: number;
  phase: AgentPhase;
  title: string;
  detail: string;
  tool?: string;
  args?: Record<string, unknown>;
  resultOk?: boolean;
  timestamp: number;
  requiresConfirmation?: boolean;
  confirmationId?: string;
  confirmationReason?: string;
}

export interface AgentRunState {
  runId: string;
  sessionId: string;
  tabId: string;
  goal: string;
  status: 'idle' | 'running' | 'awaiting_confirmation' | 'completed' | 'failed' | 'canceled';
  steps: AgentStepEvent[];
  summary?: string;
  startedAt: number;
  finishedAt?: number;
  pendingConfirmation?: {
    id: string;
    action: string;
    args: Record<string, unknown>;
    reason: string;
  };
}

export interface HealthStatus {
  status: 'ok' | 'degraded' | 'error';
  uptimeMs: number;
  chromiumAvailable: boolean;
  chromiumPath: string | null;
  browserConnected: boolean;
  activeSessions: number;
  activeTabs: number;
  geminiConfigured: boolean;
  mcpToolsCount: number;
  memoryMb: number;
  timestamp: number;
}

export interface TestCaseResult {
  id: string;
  number: number;
  name: string;
  category: 'deterministic' | 'live_smoke';
  status: 'pass' | 'fail' | 'skipped' | 'running';
  durationMs: number;
  detail: string;
  error?: string;
}

export interface TestSuiteReport {
  runId: string;
  startedAt: number;
  finishedAt?: number;
  passed: number;
  failed: number;
  skipped: number;
  results: TestCaseResult[];
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
  _meta?: Record<string, unknown>;
}

export type BrowserProviderMode = 'atlas-managed' | 'chrome-mcp-launch' | 'chrome-mcp-cdp';
export type ProviderConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface BrowserProviderStatus {
  selectedProvider: BrowserProviderMode;
  state: ProviderConnectionState;
  connection: 'mcp-connected' | 'mcp-disconnected' | 'unknown';
  browserVersion: string | null;
  browserProcessRunning: boolean | null;
  activeTabCount: number | null;
  toolCount: number;
  lastError: string | null;
  cdpUrl: string | null;
}

export interface BrowserProviderResponse {
  ok: boolean;
  provider: BrowserProviderStatus;
  atlasManaged?: {
    browserProcessRunning: boolean;
    chromeVersion: string | null;
    activeTabCount: number;
  };
  error?: string;
}
