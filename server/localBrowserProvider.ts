import { randomUUID } from 'node:crypto';
import { browserManager } from './this.manager.ts';
import type { BrowserManager } from './browserManager.ts';
import type {
  BrowserPrincipal, BrowserProvider, ProviderAction, ProviderActionResult,
  ProviderCapabilities, ProviderObservation, ProviderSession, ProviderTab,
} from '../shared/provider-contract.ts';

function failure(code: string, message: string, retryable = false): ProviderActionResult<never> {
  return { ok: false, verified: false, error: { code, message, retryable } };
}

function fromAction<T>(value: { ok: boolean; verified?: boolean; data?: T; error?: { code?: string; message?: string } }): ProviderActionResult<T> {
  if (!value.ok) return failure(value.error?.code || 'BROWSER_ACTION_FAILED', value.error?.message || 'Browser action failed.');
  return { ok: true, verified: value.verified === true, result: value.data };
}

function assertPrincipal(principal: BrowserPrincipal): void {
  if (!principal.userId.trim() || !principal.requestId.trim()) throw new Error('A trusted principal and request ID are required.');
}

/** Adapter for the Electron-owned Playwright BrowserManager. It is server-internal;
 * callers must authenticate before passing a principal to this adapter. */
export class LocalBrowserProvider implements BrowserProvider {
  readonly id = 'local' as const;
  private readonly owners = new Map<string, string>();

  constructor(private readonly manager: BrowserManager = browserManager) {}

  private owns(principal: BrowserPrincipal, sessionId: string): boolean {
    return this.owners.get(sessionId) === principal.userId;
  }

  async capabilities(principal: BrowserPrincipal): Promise<ProviderCapabilities> {
    assertPrincipal(principal);
    return {
      tabs: true, screenshots: true, pageInspection: true,
      accessibilitySnapshot: false, uploads: false, downloads: false,
      persistentProfile: true, remoteExecution: false, maxUploadBytes: 0,
    };
  }

  async createSession(principal: BrowserPrincipal, options?: { startUrl?: string }): Promise<ProviderActionResult<ProviderSession>> {
    assertPrincipal(principal);
    const sessionId = 'local_' + randomUUID();
    try {
      await browserManager.ensureSession(sessionId);
      if (options?.startUrl) {
        const navigation = await browserManager.navigate(sessionId, undefined, options.startUrl);
        if (!navigation.ok) {
          await browserManager.closeSession(sessionId);
          return failure(navigation.error?.code || 'LOCAL_START_URL_FAILED', navigation.error?.message || 'Could not open the requested start URL.');
        }
      }
      this.owners.set(sessionId, principal.userId);
      return { ok: true, verified: true, result: {
        sessionId, provider: 'local', createdAt: new Date().toISOString(), expiresAt: null,
      } };
    } catch (error) {
      return failure('LOCAL_SESSION_CREATE_FAILED', error instanceof Error ? error.message : 'Could not create local browser session.', true);
    }
  }

  async closeSession(principal: BrowserPrincipal, sessionId: string): Promise<ProviderActionResult<{ closed: boolean }>> {
    assertPrincipal(principal);
    if (!this.owns(principal, sessionId)) return failure('SESSION_ACCESS_DENIED', 'This local browser session does not belong to the current user.');
    const result = fromAction(await browserManager.closeSession(sessionId));
    if (result.ok) this.owners.delete(sessionId);
    return result;
  }

  async listTabs(principal: BrowserPrincipal, sessionId: string): Promise<ProviderActionResult<{ tabs: ProviderTab[]; activeTabId: string | null }>> {
    assertPrincipal(principal);
    if (!this.owns(principal, sessionId)) return failure('SESSION_ACCESS_DENIED', 'This local browser session does not belong to the current user.');
    const state = browserManager.getTabs(sessionId);
    return { ok: true, verified: true, result: {
      tabs: state.tabs.map((tab) => ({
        tabId: tab.id, url: tab.url, title: tab.title,
        active: tab.id === state.activeTabId, loading: Boolean(tab.isLoading),
      })),
      activeTabId: state.activeTabId,
    } };
  }

  async navigate(principal: BrowserPrincipal, sessionId: string, tabId: string | undefined, url: string): Promise<ProviderActionResult<{ url: string; title: string }>> {
    assertPrincipal(principal);
    if (!this.owns(principal, sessionId)) return failure('SESSION_ACCESS_DENIED', 'This local browser session does not belong to the current user.');
    const value = await browserManager.navigate(sessionId, tabId, url);
    if (!value.ok) return fromAction(value);
    return { ok: true, verified: value.verified === true, result: { url: value.data?.url ?? url, title: value.data?.title ?? '' } };
  }

  async observe(principal: BrowserPrincipal, sessionId: string, tabId?: string): Promise<ProviderActionResult<ProviderObservation>> {
    assertPrincipal(principal);
    if (!this.owns(principal, sessionId)) return failure('SESSION_ACCESS_DENIED', 'This local browser session does not belong to the current user.');
    try {
      const page = await browserManager.observePage(sessionId, tabId);
      return { ok: true, verified: true, result: {
        url: page.url, title: page.title, textExcerpt: page.textExcerpt,
        observedAt: new Date().toISOString(),
      } };
    } catch (error) {
      return failure('LOCAL_OBSERVATION_FAILED', error instanceof Error ? error.message : 'Could not observe the page.', true);
    }
  }

  async execute(principal: BrowserPrincipal, sessionId: string, tabId: string | undefined, action: ProviderAction): Promise<ProviderActionResult> {
    assertPrincipal(principal);
    if (!this.owns(principal, sessionId)) return failure('SESSION_ACCESS_DENIED', 'This local browser session does not belong to the current user.');
    const a = action.args;
    const str = (key: string, fallback = '') => typeof a[key] === 'string' ? a[key] as string : fallback;
    const num = (key: string, fallback = 0) => typeof a[key] === 'number' ? a[key] as number : fallback;
    const sensitive = /^(purchase|payment|send|submit|delete|account_change|credential_submit)$/i.test(action.name);
    if (sensitive && action.approval?.approved !== true) return failure('APPROVAL_REQUIRED', 'This consequential action requires an explicit approval record.');
    try {
      switch (action.name) {
        case 'navigate': return this.navigate(principal, sessionId, tabId, str('url'));
        case 'newTab': return fromAction(await browserManager.createTab(sessionId, str('url', 'atlas://newtab')));
        case 'closeTab': return fromAction(await browserManager.closeTab(sessionId, str('tabId', tabId || '')));
        case 'switchTab': return fromAction(await browserManager.switchTab(sessionId, str('tabId')));
        case 'back': return fromAction(await browserManager.goBack(sessionId, tabId));
        case 'forward': return fromAction(await browserManager.goForward(sessionId, tabId));
        case 'reload': return fromAction(await browserManager.reload(sessionId, tabId));
        case 'click': return fromAction(await browserManager.click(sessionId, tabId, str('selector')));
        case 'type': return fromAction(await browserManager.type(sessionId, tabId, str('selector'), str('text')));
        case 'fill': return fromAction(await browserManager.fill(sessionId, tabId, str('selector'), str('text')));
        case 'scroll': return fromAction(await browserManager.scroll(sessionId, tabId, num('deltaX'), num('deltaY', 480)));
        case 'press': return fromAction(await browserManager.pressKey(sessionId, tabId, str('key')));
        case 'extract': return fromAction(await browserManager.extract(sessionId, tabId, str('selector', 'body')));
        case 'screenshot': return fromAction(await browserManager.screenshot(sessionId, tabId, a.fullPage === true));
        default: return failure('UNSUPPORTED_ACTION', 'The local provider does not implement action: ' + action.name);
      }
    } catch (error) {
      return failure('LOCAL_ACTION_FAILED', error instanceof Error ? error.message : 'Local browser action failed.', true);
    }
  }
}
