import { randomUUID } from 'node:crypto';
import { browserManager } from './browserManager.ts';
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

  ownsSession(principal: BrowserPrincipal, sessionId: string): boolean {
    return this.owns(principal, sessionId);
  }

  /** Internal desktop-agent bridge for an already-open local UI session. */
  async claimExistingSession(principal: BrowserPrincipal, sessionId: string): Promise<void> {
    assertPrincipal(principal);
    if (!sessionId || sessionId.length > 64) throw new Error('Invalid local browser session ID.');
    await this.manager.ensureSession(sessionId);
    this.owners.set(sessionId, principal.userId);
  }

  async capabilities(principal: BrowserPrincipal): Promise<ProviderCapabilities> {
    assertPrincipal(principal);
    return {
      tabs: true, screenshots: true, pageInspection: true,
      accessibilitySnapshot: false, uploads: true, downloads: true,
      persistentProfile: true, remoteExecution: false, maxUploadBytes: 5 * 1024 * 1024,
    };
  }

  async createSession(principal: BrowserPrincipal, options?: { startUrl?: string }): Promise<ProviderActionResult<ProviderSession>> {
    assertPrincipal(principal);
    const sessionId = 'local_' + randomUUID();
    try {
      await this.manager.ensureSession(sessionId);
      if (options?.startUrl) {
        const navigation = await this.manager.navigate(sessionId, undefined, options.startUrl);
        if (!navigation.ok) {
          await this.manager.closeSession(sessionId);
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
    const result = fromAction(await this.manager.closeSession(sessionId));
    if (result.ok) this.owners.delete(sessionId);
    return result;
  }

  async listTabs(principal: BrowserPrincipal, sessionId: string): Promise<ProviderActionResult<{ tabs: ProviderTab[]; activeTabId: string | null }>> {
    assertPrincipal(principal);
    if (!this.owns(principal, sessionId)) return failure('SESSION_ACCESS_DENIED', 'This local browser session does not belong to the current user.');
    const state = this.manager.getTabs(sessionId);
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
    const value = await this.manager.navigate(sessionId, tabId, url);
    if (!value.ok) return fromAction(value);
    return { ok: true, verified: value.verified === true, result: { url: value.data?.url ?? url, title: value.data?.title ?? '' } };
  }

  async observe(principal: BrowserPrincipal, sessionId: string, tabId?: string): Promise<ProviderActionResult<ProviderObservation>> {
    assertPrincipal(principal);
    if (!this.owns(principal, sessionId)) return failure('SESSION_ACCESS_DENIED', 'This local browser session does not belong to the current user.');
    try {
      const page = await this.manager.observePage(sessionId, tabId);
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
        case 'newTab': return fromAction(await this.manager.createTab(sessionId, str('url', 'atlas://newtab')));
        case 'closeTab': return fromAction(await this.manager.closeTab(sessionId, str('tabId', tabId || '')));
        case 'switchTab': return fromAction(await this.manager.switchTab(sessionId, str('tabId')));
        case 'back': return fromAction(await this.manager.goBack(sessionId, tabId));
        case 'forward': return fromAction(await this.manager.goForward(sessionId, tabId));
        case 'reload': return fromAction(await this.manager.reload(sessionId, tabId));
        case 'click': return fromAction(await this.manager.click(sessionId, tabId, str('selector')));
        case 'select': return fromAction(await this.manager.select(sessionId, tabId, str('selector'), str('value')));
        case 'hover': return fromAction(await this.manager.hover(sessionId, tabId, str('selector')));
        case 'wait': return fromAction(await this.manager.waitFor(sessionId, tabId, { selector: str('selector') || undefined, state: a.state as 'visible' | 'hidden' | 'attached' | undefined, ms: num('ms') || undefined, timeoutMs: num('timeoutMs') || undefined }));
        case 'download': return fromAction(await this.manager.triggerDownload(sessionId, tabId, str('selector'), num('timeoutMs', 15000)));
        case 'upload': return fromAction(await this.manager.uploadFile(sessionId, tabId, str('selector'), str('filename'), str('contentBase64')));
        case 'type': return fromAction(await this.manager.type(sessionId, tabId, str('selector'), str('text'), a.pressEnter === true));
        case 'fill': return fromAction(await this.manager.fill(sessionId, tabId, str('selector'), str('value', str('text'))));
        case 'scroll': return fromAction(await this.manager.scroll(sessionId, tabId, num('deltaX'), num('deltaY', 480)));
        case 'press': return fromAction(await this.manager.pressKey(sessionId, tabId, str('key')));
        case 'extract': return fromAction(await this.manager.extract(sessionId, tabId, str('selector', 'body')));
        case 'screenshot': return fromAction(await this.manager.screenshot(sessionId, tabId, a.fullPage === true));
        case 'state': {
          const tabs = await this.listTabs(principal, sessionId);
          const observation = await this.observe(principal, sessionId, tabId);
          if (!tabs.ok || !observation.ok) return failure('LOCAL_STATE_FAILED', 'Could not read local browser state.');
          return { ok: true, verified: true, result: { ...tabs.result, observation: observation.result } };
        }
        default: return failure('UNSUPPORTED_ACTION', 'The local provider does not implement action: ' + action.name);
      }
    } catch (error) {
      return failure('LOCAL_ACTION_FAILED', error instanceof Error ? error.message : 'Local browser action failed.', true);
    }
  }
}
