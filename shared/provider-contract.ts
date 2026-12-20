/**
 * Atlas Browser provider-neutral contract.
 *
 * This module defines the boundary between agent/application logic and browser
 * execution. Providers own browser resources; callers must authorize the
 * principal before invoking any method.
 */
export type BrowserProviderId = 'local' | 'cloud';

export interface BrowserPrincipal {
  /** Verified identity from the host authentication layer; never client supplied. */
  userId: string;
  /** Correlation identifier for audit and tracing. */
  requestId: string;
}

export interface ProviderCapabilities {
  tabs: boolean;
  screenshots: boolean;
  pageInspection: boolean;
  accessibilitySnapshot: boolean;
  uploads: boolean;
  downloads: boolean;
  persistentProfile: boolean;
  remoteExecution: boolean;
  maxUploadBytes: number;
}

export interface ProviderSession {
  sessionId: string;
  provider: BrowserProviderId;
  createdAt: string;
  expiresAt: string | null;
}

export interface ProviderTab {
  tabId: string;
  url: string;
  title: string;
  active: boolean;
  loading: boolean;
}

export interface ProviderObservation {
  url: string;
  title: string;
  textExcerpt: string;
  observedAt: string;
  /** Provider may omit this when the page cannot expose an accessibility tree. */
  accessibilitySnapshot?: unknown;
}

export interface ProviderAction {
  name: string;
  args: Record<string, unknown>;
  /** Set only after the application-level approval flow has completed. */
  approval?: {
    approved: true;
    approvalId: string;
  };
}

export interface ProviderActionResult<T = unknown> {
  ok: boolean;
  verified: boolean;
  result?: T;
  error?: {
    code: string;
    message: string;
    retryable: boolean;
  };
}

export interface BrowserProvider {
  readonly id: BrowserProviderId;
  capabilities(principal: BrowserPrincipal): Promise<ProviderCapabilities>;
  createSession(
    principal: BrowserPrincipal,
    options?: { startUrl?: string },
  ): Promise<ProviderActionResult<ProviderSession>>;
  closeSession(
    principal: BrowserPrincipal,
    sessionId: string,
  ): Promise<ProviderActionResult<{ closed: boolean }>>;
  listTabs(
    principal: BrowserPrincipal,
    sessionId: string,
  ): Promise<ProviderActionResult<{ tabs: ProviderTab[]; activeTabId: string | null }>>;
  navigate(
    principal: BrowserPrincipal,
    sessionId: string,
    tabId: string | undefined,
    url: string,
  ): Promise<ProviderActionResult<{ url: string; title: string }>>;
  observe(
    principal: BrowserPrincipal,
    sessionId: string,
    tabId?: string,
  ): Promise<ProviderActionResult<ProviderObservation>>;
  execute(
    principal: BrowserPrincipal,
    sessionId: string,
    tabId: string | undefined,
    action: ProviderAction,
  ): Promise<ProviderActionResult>;
}

/**
 * The coordinator chooses a provider only after checking its capabilities and
 * the user's explicit local/cloud preference. Provider implementations must
 * independently enforce ownership; this interface is not an auth substitute.
 */
export interface BrowserProviderRegistry {
  get(id: BrowserProviderId): BrowserProvider | undefined;
  available(principal: BrowserPrincipal): Promise<BrowserProviderId[]>;
}
