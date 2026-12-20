import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
} from 'playwright-core';
import {
  VIEWPORT_PRESETS,
  type ActionResult,
  type DownloadItem,
  type InteractiveElement,
  type PageObservation,
  type TabInfo,
  type VideoPlaybackState,
  type ViewportConfig,
  type ViewportPreset,
} from '../shared/types.ts';
import { createRequestId, log } from './logger.ts';
import { EMPTY_VIDEO_STATE, controlPlayback, getPlaybackState, type MediaCommand } from './mediaController.ts';
import {
  resolveNavigationInput,
  safeResolveInside,
  safeSessionId,
  sanitizeTextForModel,
} from './security.ts';
import { DOWNLOADS_DIR, SESSIONS_DIR, store } from './store.ts';

const TRACKER_DOMAINS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'facebook.net',
  'scorecardresearch.com',
  'quantserve.com',
  'taboola.com',
  'outbrain.com',
];

const requireFromApp = createRequire(import.meta.url);

function hasBundledChromium(): boolean {
  if (process.platform !== 'linux' || process.arch !== 'x64') return false;
  try {
    requireFromApp.resolve('@sparticuz/chromium');
    return true;
  } catch {
    return false;
  }
}

export function discoverChromiumPath(): string | null {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  }

  const playwrightPath = chromium.executablePath();
  if (fs.existsSync(playwrightPath)) return playwrightPath;

  const bases = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    '/ms-playwright',
    path.join(process.env.HOME || '', '.cache/ms-playwright'),
  ].filter(Boolean) as string[];

  const candidates = [
    'chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell',
    'chromium-*/chrome-linux/chrome',
    'chrome-linux/chrome',
  ];

  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    try {
      const entries = fs.readdirSync(base);
      for (const entry of entries) {
        const direct1 = path.join(base, entry, 'chrome-linux', 'chrome');
        if (fs.existsSync(direct1)) return direct1;
        const direct2 = path.join(base, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
        if (fs.existsSync(direct2)) return direct2;
        const direct3 = path.join(base, entry, 'chrome-headless-shell');
        if (fs.existsSync(direct3)) return direct3;
        for (const dir of ['chrome-linux64', 'chrome-headless-shell-linux64']) {
          const binary = path.join(base, entry, dir, dir.startsWith('chrome-headless') ? 'chrome-headless-shell' : 'chrome');
          if (fs.existsSync(binary)) return binary;
        }
      }
      void candidates;
    } catch {
      // ignore permission errors
    }
  }

  const systemPaths = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];
  for (const sp of systemPaths) {
    if (fs.existsSync(sp)) return sp;
  }
  return null;
}

interface ManagedTab {
  id: string;
  sessionId: string;
  page: Page;
  cdp: CDPSession | null;
  info: TabInfo;
  screencasting: boolean;
  frameSubscribers: number;
  lastScreencastError: string | null;
  mediaPollTimer: NodeJS.Timeout | null;
  videoState: VideoPlaybackState;
  navHistory: string[];
  navIndex: number;
}

interface ManagedSession {
  id: string;
  context: BrowserContext;
  tabs: Map<string, ManagedTab>;
  activeTabId: string | null;
  persistTimer: NodeJS.Timeout | null;
  storagePath: string;
  createdAt: number;
}

export class BrowserManager extends EventEmitter {
  private browser: Browser | null = null;
  private launchPromise: Promise<Browser> | null = null;
  private sessions = new Map<string, ManagedSession>();
  private sessionStarts = new Map<string, Promise<ManagedSession>>();
  private chromiumPath: string | null = null;
  private localOrigin = 'http://127.0.0.1:3000';
  private startedAt = Date.now();
  private shuttingDown = false;

  setLocalOrigin(origin: string): void {
    this.localOrigin = origin;
  }

  getLocalOrigin(): string {
    return this.localOrigin;
  }

  getChromiumPath(): string | null {
    if (!this.chromiumPath) {
      this.chromiumPath = discoverChromiumPath();
    }
    return this.chromiumPath;
  }

  isBrowserConnected(): boolean {
    return Boolean(this.browser && this.browser.isConnected());
  }

  getStats() {
    let tabCount = 0;
    for (const s of this.sessions.values()) {
      tabCount += s.tabs.size;
    }
    return {
      uptimeMs: Date.now() - this.startedAt,
      chromiumAvailable: Boolean(this.getChromiumPath()) || hasBundledChromium(),
      chromiumPath: this.getChromiumPath(),
      browserConnected: this.isBrowserConnected(),
      activeSessions: this.sessions.size,
      activeTabs: tabCount,
    };
  }

  async ensureBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }
    if (this.launchPromise) return this.launchPromise;

    this.launchPromise = (async () => {
      let executablePath = this.getChromiumPath();
      if (!executablePath && hasBundledChromium()) {
        const { default: bundledChromium } = await import('@sparticuz/chromium');
        executablePath = await bundledChromium.executablePath();
        this.chromiumPath = executablePath;
      }
      if (!executablePath) {
        throw new Error(
          'Chromium executable was not found. Install Playwright Chromium or set PLAYWRIGHT_CHROMIUM_PATH.',
        );
      }

      log('info', 'browser.launching', { executablePath });
      const browser = await chromium.launch({
        executablePath,
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-blink-features=AutomationControlled',
          '--use-gl=angle',
          '--use-angle=swiftshader-webgl',
          '--enable-webgl',
          '--enable-unsafe-swiftshader',
          '--ignore-gpu-blocklist',
          '--enable-features=NetworkService,NetworkServiceInProcess',
          '--autoplay-policy=document-user-activation-required',
        ],
      });

      browser.on('disconnected', () => {
        log('warn', 'browser.disconnected');
        this.browser = null;
        this.emit('browser:disconnected');
      });

      this.browser = browser;
      log('info', 'browser.launched', { version: browser.version() });
      return browser;
    })();

    try {
      return await this.launchPromise;
    } finally {
      this.launchPromise = null;
    }
  }

  private getStoragePath(sessionId: string): string {
    return path.join(SESSIONS_DIR, `${safeSessionId(sessionId)}.json`);
  }

  private schedulePersistSession(session: ManagedSession): void {
    if (!store.getPreferences().persistSessions) return;
    if (session.persistTimer) return;
    session.persistTimer = setTimeout(() => {
      session.persistTimer = null;
      this.persistSession(session).catch(() => {});
    }, 1500);
  }

  async persistSession(session: ManagedSession): Promise<void> {
    try {
      if (!this.isBrowserConnected()) return;
      fs.mkdirSync(SESSIONS_DIR, { recursive: true });
      await session.context.storageState({ path: session.storagePath });
    } catch (err) {
      log('debug', 'session.persist_skipped', {
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async ensureSession(rawSessionId = 'default'): Promise<ManagedSession> {
    const sessionId = safeSessionId(rawSessionId);
    const pending = this.sessionStarts.get(sessionId);
    if (pending) return pending;
    const existing = this.sessions.get(sessionId);
    if (existing && this.isBrowserConnected()) return existing;
    if (existing) {
      for (const tab of existing.tabs.values()) this.cleanupTab(tab);
      this.sessions.delete(sessionId);
      await existing.context.close().catch(() => {});
      // A concurrent caller may have started a replacement while the context closed.
      const replacement = this.sessionStarts.get(sessionId);
      if (replacement) return replacement;
    }
    const start = this.createSession(sessionId);
    this.sessionStarts.set(sessionId, start);
    try {
      return await start;
    } finally {
      if (this.sessionStarts.get(sessionId) === start) this.sessionStarts.delete(sessionId);
    }
  }

  private async createSession(sessionId: string): Promise<ManagedSession> {
    const browser = await this.ensureBrowser();
    const prefs = store.getPreferences();
    const vp = VIEWPORT_PRESETS[prefs.defaultViewport] || VIEWPORT_PRESETS.desktop;
    const storagePath = this.getStoragePath(sessionId);
    const storageState =
      prefs.persistSessions && fs.existsSync(storagePath) ? storagePath : undefined;

    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.deviceScaleFactor,
      isMobile: vp.isMobile,
      hasTouch: vp.isMobile,
      acceptDownloads: true,
      storageState,
      userAgent: vp.isMobile
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 AtlasBrowser/1.0'
        : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 AtlasBrowser/1.0',
      locale: 'en-US',
    });

    // Privacy tracker blocking (opt-in via preferences)
    await context.route('**/*', async (route) => {
      try {
        const reqUrl = route.request().url();
        if (store.getPreferences().blockTrackers && reqUrl.startsWith('http')) {
          const host = new URL(reqUrl).hostname.toLowerCase();
          if (TRACKER_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) {
            await route.abort();
            return;
          }
        }
        await route.continue();
      } catch {
        // page might have closed mid-route
      }
    });

    const session: ManagedSession = {
      id: sessionId,
      context,
      tabs: new Map(),
      activeTabId: null,
      persistTimer: null,
      storagePath,
      createdAt: Date.now(),
    };
    try {
      const page = await context.newPage();
      const tab = await this.registerPageAsTab(session, page, 'atlas://newtab');
      session.activeTabId = tab.id;
      this.sessions.set(sessionId, session);
      this.emitTabUpdate(session);
      log('info', 'session.created', { sessionId, restoredState: Boolean(storageState) });
      return session;
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
  }

  async createIsolatedContext(viewportPreset: ViewportPreset = 'desktop'): Promise<BrowserContext> {
    const browser = await this.ensureBrowser();
    const vp = VIEWPORT_PRESETS[viewportPreset] || VIEWPORT_PRESETS.desktop;
    return browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.deviceScaleFactor,
      isMobile: vp.isMobile,
      hasTouch: vp.isMobile,
      acceptDownloads: true,
    });
  }

  private serializeTabs(session: ManagedSession): TabInfo[] {
    return Array.from(session.tabs.values()).map((t) => ({ ...t.info }));
  }

  getTabs(sessionId: string): { tabs: TabInfo[]; activeTabId: string | null } {
    const session = this.sessions.get(safeSessionId(sessionId));
    if (!session) return { tabs: [], activeTabId: null };
    return { tabs: this.serializeTabs(session), activeTabId: session.activeTabId };
  }

  getTab(sessionId: string, tabId?: string): ManagedTab | null {
    const session = this.sessions.get(safeSessionId(sessionId));
    if (!session) return null;
    if (tabId) return session.tabs.get(tabId) ?? null;
    if (session.activeTabId && session.tabs.has(session.activeTabId)) {
      return session.tabs.get(session.activeTabId)!;
    }
    const first = session.tabs.values().next().value;
    return first ?? null;
  }

  private emitTabUpdate(session: ManagedSession): void {
    this.emit('tabs:updated', {
      sessionId: session.id,
      tabs: this.serializeTabs(session),
      activeTabId: session.activeTabId,
    });
  }

  private attachPageListeners(session: ManagedSession, tab: ManagedTab): void {
    const { page } = tab;

    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      const rawUrl = frame.url();
      if (tab.info.isInternal && rawUrl === 'about:blank') return;

      const display = rawUrl.startsWith(`${this.localOrigin}/sandbox/lab`)
        ? 'atlas://test-lab'
        : rawUrl;
      tab.info.url = display;
      tab.info.isInternal = false;
      tab.info.isLoading = true;
      tab.info.progress = 45;
      tab.info.lastUpdated = Date.now();
      this.emitTabUpdate(session);
      this.schedulePersistSession(session);
    });

    page.on('domcontentloaded', async () => {
      if (tab.info.isInternal) return;
      tab.info.progress = 75;
      try {
        tab.info.title = (await page.title()) || tab.info.url;
      } catch {
        // ignore
      }
      this.emitTabUpdate(session);
    });

    page.on('load', async () => {
      if (tab.info.isInternal) return;
      tab.info.isLoading = false;
      tab.info.progress = 100;
      tab.info.error = null;
      tab.info.lastUpdated = Date.now();
      try {
        tab.info.title = (await page.title()) || tab.info.url;
        const origin = new URL(page.url()).origin;
        if (origin.startsWith('http') && origin !== this.localOrigin) {
          tab.info.favicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(origin)}&sz=32`;
        }
      } catch {
        // ignore
      }
      store.addHistory({
        title: tab.info.title,
        url: tab.info.url,
        favicon: tab.info.favicon,
      });
      await this.refreshHistoryState(tab);
      await this.refreshVideoState(session, tab);
      this.emitTabUpdate(session);
      this.schedulePersistSession(session);
    });

    page.on('popup', async (popupPage) => {
      if (store.getPreferences().blockPopups) {
        log('info', 'popup.blocked', { sessionId: session.id, url: popupPage.url() });
        await popupPage.close().catch(() => {});
        return;
      }
      log('info', 'popup.opened_as_tab', { sessionId: session.id });
      const newTab = await this.registerPageAsTab(session, popupPage, popupPage.url() || 'about:blank');
      session.activeTabId = newTab.id;
      this.emitTabUpdate(session);
    });

    page.on('download', async (download) => {
      const id = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const filename = download.suggestedFilename() || `download-${id}`;
      const item: DownloadItem = {
        id,
        tabId: tab.id,
        sessionId: session.id,
        filename,
        url: download.url(),
        state: 'in_progress',
        totalBytes: 0,
        startedAt: Date.now(),
      };
      store.upsertDownload(item);
      this.emit('download:updated', item);

      try {
        fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
        const targetName = `${id}_${filename}`;
        const safePath = safeResolveInside(DOWNLOADS_DIR, targetName);
        if (!safePath) throw new Error('Invalid download destination path.');
        await download.saveAs(safePath);
        const stat = fs.statSync(safePath);
        item.state = 'completed';
        item.totalBytes = stat.size;
        item.savedPath = path.basename(safePath);
        item.completedAt = Date.now();
        store.upsertDownload(item);
        this.emit('download:updated', item);
        log('info', 'download.completed', { id, filename, bytes: stat.size });
      } catch (err) {
        item.state = 'failed';
        item.error = err instanceof Error ? err.message : String(err);
        store.upsertDownload(item);
        this.emit('download:updated', item);
      }
    });

    page.on('crash', () => {
      log('error', 'tab.crashed', { sessionId: session.id, tabId: tab.id });
      tab.info.error = 'The renderer process for this tab crashed. Click Reload to recover.';
      tab.info.isLoading = false;
      this.emitTabUpdate(session);
    });

    page.on('close', () => {
      this.cleanupTab(tab);
      if (session.tabs.has(tab.id)) {
        session.tabs.delete(tab.id);
        if (session.activeTabId === tab.id) {
          const next = session.tabs.keys().next().value ?? null;
          session.activeTabId = next;
        }
        this.emitTabUpdate(session);
      }
    });
  }

  private async refreshHistoryState(tab: ManagedTab): Promise<void> {
    if (tab.info.isInternal) {
      tab.info.canGoBack = tab.navIndex > 0;
      tab.info.canGoForward = tab.navIndex < tab.navHistory.length - 1;
      return;
    }
    try {
      const len = await tab.page.evaluate(() => window.history.length);
      tab.info.canGoBack = tab.navIndex > 0 || len > 1;
      tab.info.canGoForward = tab.navIndex < tab.navHistory.length - 1;
    } catch {
      // ignore
    }
  }

  private async refreshVideoState(session: ManagedSession, tab: ManagedTab): Promise<void> {
    if (tab.info.isInternal || tab.page.isClosed()) {
      tab.videoState = { ...EMPTY_VIDEO_STATE };
      tab.info.hasVideo = false;
      tab.info.isPlayingAudio = false;
      return;
    }
    const state = await getPlaybackState(tab.page);
    tab.videoState = state;
    const changed =
      tab.info.hasVideo !== state.hasVideo ||
      tab.info.isPlayingAudio !== (state.hasVideo && !state.paused && !state.muted);
    tab.info.hasVideo = state.hasVideo;
    tab.info.isPlayingAudio = state.hasVideo && !state.paused && !state.muted;
    this.emit('media:updated', { sessionId: session.id, tabId: tab.id, state });
    if (changed) {
      this.emitTabUpdate(session);
    }
  }

  private cleanupTab(tab: ManagedTab): void {
    if (tab.mediaPollTimer) {
      clearInterval(tab.mediaPollTimer);
      tab.mediaPollTimer = null;
    }
    if (tab.cdp) {
      tab.cdp.send('Page.stopScreencast').catch(() => {});
      tab.cdp.detach().catch(() => {});
      tab.cdp = null;
    }
    tab.screencasting = false;
  }

  private async registerPageAsTab(
    session: ManagedSession,
    page: Page,
    initialUrl: string,
  ): Promise<ManagedTab> {
    const id = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const prefs = store.getPreferences();
    const vp = VIEWPORT_PRESETS[prefs.defaultViewport] || VIEWPORT_PRESETS.desktop;
    const isInternal = initialUrl === 'atlas://newtab' || initialUrl === 'about:blank';

    const tab: ManagedTab = {
      id,
      sessionId: session.id,
      page,
      cdp: null,
      screencasting: false,
      frameSubscribers: 0,
      lastScreencastError: null,
      mediaPollTimer: null,
      videoState: { ...EMPTY_VIDEO_STATE },
      navHistory: [isInternal ? 'atlas://newtab' : initialUrl],
      navIndex: 0,
      info: {
        id,
        sessionId: session.id,
        url: isInternal ? 'atlas://newtab' : initialUrl,
        title: isInternal ? 'New Tab' : initialUrl,
        favicon: '',
        isLoading: false,
        progress: isInternal ? 100 : 0,
        canGoBack: false,
        canGoForward: false,
        hasVideo: false,
        isPlayingAudio: false,
        isInternal,
        error: null,
        viewport: { ...vp },
        lastUpdated: Date.now(),
        redirectChain: [],
      },
    };

    session.tabs.set(id, tab);
    this.attachPageListeners(session, tab);

    tab.mediaPollTimer = setInterval(() => {
      if (tab.frameSubscribers > 0 && !tab.info.isInternal && !tab.page.isClosed()) {
        this.refreshVideoState(session, tab).catch(() => {});
      }
    }, 1000);

    return tab;
  }

  async createTab(sessionId: string, url = 'atlas://newtab'): Promise<ActionResult<TabInfo>> {
    const reqId = createRequestId('tab');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const page = await session.context.newPage();
      const tab = await this.registerPageAsTab(session, page, 'atlas://newtab');
      session.activeTabId = tab.id;
      this.emitTabUpdate(session);

      if (url && url !== 'atlas://newtab' && url !== 'about:blank') {
        const navigation = await this.navigate(session.id, tab.id, url);
        if (!navigation.ok) {
          return { ...navigation, requestId: reqId, action: 'new_tab', durationMs: Date.now() - start, data: { ...tab.info }, verified: false };
        }
      }

      return {
        ok: true,
        requestId: reqId,
        action: 'new_tab',
        durationMs: Date.now() - start,
        data: { ...tab.info },
        verified: true,
        verificationNote: `Opened tab ${tab.id} in session ${session.id}`,
      };
    } catch (err) {
      return this.failResult(reqId, 'new_tab', start, 'TAB_CREATE_FAILED', err, 'Verify Chromium is running and retry opening a tab.');
    }
  }

  async closeTab(sessionId: string, tabId: string): Promise<ActionResult<{ activeTabId: string | null }>> {
    const reqId = createRequestId('close');
    const start = Date.now();
    const session = this.sessions.get(safeSessionId(sessionId));
    if (!session || !session.tabs.has(tabId)) {
      return this.failResult(reqId, 'close_tab', start, 'TAB_NOT_FOUND', new Error(`Tab ${tabId} not found.`), 'List active tabs and provide a valid tabId.');
    }
    const tab = session.tabs.get(tabId)!;
    this.cleanupTab(tab);
    session.tabs.delete(tabId);
    await tab.page.close().catch(() => {});

    if (session.tabs.size === 0) {
      const created = await this.createTab(session.id, 'atlas://newtab');
      return {
        ok: true,
        requestId: reqId,
        action: 'close_tab',
        durationMs: Date.now() - start,
        data: { activeTabId: created.data?.id ?? null },
        verified: true,
      };
    }

    if (session.activeTabId === tabId) {
      session.activeTabId = session.tabs.keys().next().value ?? null;
    }
    this.emitTabUpdate(session);
    return {
      ok: true,
      requestId: reqId,
      action: 'close_tab',
      durationMs: Date.now() - start,
      data: { activeTabId: session.activeTabId },
      verified: true,
    };
  }

  async switchTab(sessionId: string, tabId: string): Promise<ActionResult<TabInfo>> {
    const reqId = createRequestId('switch');
    const start = Date.now();
    const session = await this.ensureSession(sessionId);
    const tab = session.tabs.get(tabId);
    if (!tab) {
      return this.failResult(reqId, 'switch_tab', start, 'TAB_NOT_FOUND', new Error(`Tab ${tabId} not found.`), 'Use browser_get_state to inspect valid tab IDs.');
    }
    session.activeTabId = tabId;
    await tab.page.bringToFront().catch(() => {});
    this.emitTabUpdate(session);
    return {
      ok: true,
      requestId: reqId,
      action: 'switch_tab',
      durationMs: Date.now() - start,
      data: { ...tab.info },
      verified: true,
    };
  }

  async setViewport(
    sessionId: string,
    tabId: string | undefined,
    preset: ViewportPreset,
  ): Promise<ActionResult<ViewportConfig>> {
    const reqId = createRequestId('vp');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('Active tab not found.');
      const config = VIEWPORT_PRESETS[preset] || VIEWPORT_PRESETS.desktop;
      await tab.page.setViewportSize({ width: config.width, height: config.height });
      tab.info.viewport = { ...config };
      this.emitTabUpdate(session);
      if (tab.screencasting) {
        await this.stopScreencast(session.id, tab.id);
        await this.startScreencast(session.id, tab.id);
      }
      return {
        ok: true,
        requestId: reqId,
        action: 'set_viewport',
        durationMs: Date.now() - start,
        data: config,
        verified: true,
        verificationNote: `Viewport resized to ${config.width}x${config.height} (${config.preset})`,
      };
    } catch (err) {
      return this.failResult(reqId, 'set_viewport', start, 'VIEWPORT_FAILED', err, 'Retry resizing with a valid preset: desktop, laptop, tablet, or mobile.');
    }
  }

  async startScreencast(sessionId: string, tabId: string): Promise<void> {
    const session = this.sessions.get(safeSessionId(sessionId));
    if (!session) return;
    const tab = session.tabs.get(tabId);
    if (!tab || tab.page.isClosed()) return;
    tab.frameSubscribers += 1;
    if (tab.screencasting) return;

    try {
      if (!tab.cdp) {
        tab.cdp = await session.context.newCDPSession(tab.page);
        tab.cdp.on('Page.screencastFrame', async (payload) => {
          this.emit('screencast:frame', {
            sessionId: session.id,
            tabId: tab.id,
            data: payload.data,
            metadata: payload.metadata,
            timestamp: Date.now(),
          });
          try {
            await tab.cdp?.send('Page.screencastFrameAck', {
              sessionId: payload.sessionId,
            });
          } catch {
            // ignore ack race when tab closes
          }
        });
      }

      const vp = tab.info.viewport;
      await tab.cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 74,
        maxWidth: vp.width,
        maxHeight: vp.height,
        everyNthFrame: 1,
      });
      tab.screencasting = true;
      tab.lastScreencastError = null;
    } catch (err) {
      tab.lastScreencastError = err instanceof Error ? err.message : String(err);
      log('warn', 'screencast.start_failed', { tabId, error: tab.lastScreencastError });
    }
  }

  async stopScreencast(sessionId: string, tabId: string, force = false): Promise<void> {
    const session = this.sessions.get(safeSessionId(sessionId));
    if (!session) return;
    const tab = session.tabs.get(tabId);
    if (!tab) return;
    tab.frameSubscribers = force ? 0 : Math.max(0, tab.frameSubscribers - 1);
    if (tab.frameSubscribers === 0 && tab.screencasting && tab.cdp) {
      tab.screencasting = false;
      await tab.cdp.send('Page.stopScreencast').catch(() => {});
    }
  }

  async dispatchPointerEvent(
    sessionId: string,
    tabId: string,
    event: {
      type: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel';
      x: number;
      y: number;
      button?: 'left' | 'right' | 'middle' | 'none';
      clickCount?: number;
      deltaX?: number;
      deltaY?: number;
      modifiers?: number;
    },
  ): Promise<void> {
    const tab = this.getTab(sessionId, tabId);
    if (!tab || tab.page.isClosed() || tab.info.isInternal) return;
    if (!tab.cdp) {
      const session = this.sessions.get(safeSessionId(sessionId));
      if (!session) return;
      tab.cdp = await session.context.newCDPSession(tab.page);
    }
    const vp = tab.info.viewport;
    const x = Math.max(0, Math.min(vp.width, Math.round(event.x)));
    const y = Math.max(0, Math.min(vp.height, Math.round(event.y)));

    if (event.type === 'mouseWheel') {
      await tab.cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x,
        y,
        deltaX: event.deltaX ?? 0,
        deltaY: event.deltaY ?? 0,
        modifiers: event.modifiers ?? 0,
      }).catch(() => {});
      return;
    }

    await tab.cdp.send('Input.dispatchMouseEvent', {
      type: event.type,
      x,
      y,
      button: event.button ?? 'left',
      clickCount: event.clickCount ?? 1,
      modifiers: event.modifiers ?? 0,
    }).catch(() => {});
  }

  async dispatchKeyEvent(
    sessionId: string,
    tabId: string,
    event: {
      type: 'keyDown' | 'keyUp' | 'insertText';
      key?: string;
      code?: string;
      text?: string;
      modifiers?: number;
    },
  ): Promise<void> {
    const tab = this.getTab(sessionId, tabId);
    if (!tab || tab.page.isClosed() || tab.info.isInternal) return;
    if (event.type === 'insertText' && event.text) {
      await tab.page.keyboard.insertText(event.text).catch(() => {});
      return;
    }
    if (event.key) {
      if (event.type === 'keyDown') {
        await tab.page.keyboard.down(event.key).catch(() => {});
      } else {
        await tab.page.keyboard.up(event.key).catch(() => {});
      }
    }
  }

  async navigate(
    sessionId: string,
    tabId: string | undefined,
    rawInput: string,
    timeoutMs = 25000,
  ): Promise<ActionResult<{ url: string; title: string; status: number | null; redirects: string[] }>> {
    const reqId = createRequestId('nav');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab available.');

      const prefs = store.getPreferences();
      const resolved = resolveNavigationInput(rawInput, prefs.searchEngine, this.localOrigin);
      if (resolved.error) {
        return this.failResult(reqId, 'navigate', start, 'INVALID_URL', new Error(resolved.error), 'Use a valid https://, http://, or atlas:// URL.');
      }

      if (resolved.isInternal) {
        tab.info.url = resolved.displayUrl;
        tab.info.title = 'New Tab';
        tab.info.isInternal = true;
        tab.info.isLoading = false;
        tab.info.progress = 100;
        tab.info.error = null;
        tab.info.hasVideo = false;
        tab.info.isPlayingAudio = false;
        tab.videoState = { ...EMPTY_VIDEO_STATE };
        this.pushHistory(tab, resolved.displayUrl);
        this.emitTabUpdate(session);
        return {
          ok: true,
          requestId: reqId,
          action: 'navigate',
          durationMs: Date.now() - start,
          data: { url: resolved.displayUrl, title: 'New Tab', status: 200, redirects: [] },
          verified: true,
        };
      }

      tab.info.isInternal = false;
      tab.info.isLoading = true;
      tab.info.progress = 20;
      tab.info.error = null;
      tab.info.url = resolved.displayUrl;
      tab.info.redirectChain = [];
      this.emitTabUpdate(session);

      const redirects: string[] = [];
      const response = await tab.page.goto(resolved.url, {
        waitUntil: 'domcontentloaded',
        timeout: timeoutMs,
      });

      if (response) {
        let r = response.request();
        while (r.redirectedFrom()) {
          const prev = r.redirectedFrom()!;
          redirects.unshift(prev.url());
          r = prev;
        }
      }

      const finalUrl = tab.page.url();
      const displayUrl = finalUrl.startsWith(`${this.localOrigin}/sandbox/lab`) ? 'atlas://test-lab' : finalUrl;
      const title = (await tab.page.title().catch(() => '')) || displayUrl;

      tab.info.url = displayUrl;
      tab.info.title = title;
      tab.info.isLoading = false;
      tab.info.progress = 100;
      tab.info.redirectChain = redirects;
      this.pushHistory(tab, displayUrl);
      await this.refreshHistoryState(tab);
      await this.refreshVideoState(session, tab);
      this.emitTabUpdate(session);
      this.schedulePersistSession(session);

      store.addHistory({ title, url: displayUrl, favicon: tab.info.favicon });

      // Ensure an immediate fresh frame is emitted after navigation
      this.captureQuickFrame(session, tab).catch(() => {});

      log('info', 'browser.navigate', {
        requestId: reqId,
        sessionId: session.id,
        tabId: tab.id,
        url: displayUrl,
        status: response?.status() ?? null,
        durationMs: Date.now() - start,
      });

      const verificationPage = /^https?:\/\/(?:www\.)?google\.[^/]+\/sorry(?:\/|\?|$)/i.test(finalUrl);
      if (verificationPage || (response && response.status() >= 400)) {
        return {
          ok: false, requestId: reqId, action: 'navigate', durationMs: Date.now() - start,
          data: { url: displayUrl, title, status: response?.status() ?? null, redirects },
          error: {
            code: verificationPage ? 'SITE_VERIFICATION_REQUIRED' : 'HTTP_ERROR',
            message: verificationPage ? 'The site requested verification from the hosted browser.' : 'The site returned HTTP ' + response?.status() + '.',
            recovery: verificationPage ? 'Open the site on your device. YouTube links can use the Atlas YouTube player.' : 'Check the address or retry later.',
          },
          verified: false,
        };
      }

      return {
        ok: true,
        requestId: reqId,
        action: 'navigate',
        durationMs: Date.now() - start,
        data: {
          url: displayUrl,
          title,
          status: response?.status() ?? null,
          redirects,
        },
        verified: Boolean(finalUrl && finalUrl !== 'about:blank'),
        verificationNote: `Loaded "${title}" (${response?.status() ?? 'ok'})`,
      };
    } catch (err) {
      const session = this.sessions.get(safeSessionId(sessionId));
      const tab = session ? this.getTab(session.id, tabId) : null;
      if (tab && session) {
        tab.info.isLoading = false;
        tab.info.progress = 0;
        tab.info.error = err instanceof Error ? err.message : String(err);
        this.emitTabUpdate(session);
      }
      return this.failResult(
        reqId,
        'navigate',
        start,
        'NAVIGATION_FAILED',
        err,
        'Check the URL spelling, verify network reachability, or retry with a longer timeout.',
      );
    }
  }

  private async captureQuickFrame(session: ManagedSession, tab: ManagedTab): Promise<void> {
    if (tab.info.isInternal || tab.page.isClosed()) return;
    const buf = await tab.page.screenshot({ type: 'jpeg', quality: 75, timeout: 5000 });
    this.emit('screencast:frame', {
      sessionId: session.id,
      tabId: tab.id,
      data: buf.toString('base64'),
      metadata: {
        deviceWidth: tab.info.viewport.width,
        deviceHeight: tab.info.viewport.height,
        pageScaleFactor: 1,
      },
      timestamp: Date.now(),
    });
  }

  private pushHistory(tab: ManagedTab, url: string): void {
    if (tab.navHistory[tab.navIndex] === url) return;
    tab.navHistory = tab.navHistory.slice(0, tab.navIndex + 1);
    tab.navHistory.push(url);
    tab.navIndex = tab.navHistory.length - 1;
  }

  async goBack(sessionId: string, tabId?: string): Promise<ActionResult<{ url: string }>> {
    const reqId = createRequestId('back');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');

      if (tab.navIndex > 0) {
        tab.navIndex -= 1;
        const target = tab.navHistory[tab.navIndex];
        if (target === 'atlas://newtab') {
          tab.info.url = 'atlas://newtab';
          tab.info.title = 'New Tab';
          tab.info.isInternal = true;
          await this.refreshHistoryState(tab);
          this.emitTabUpdate(session);
          return { ok: true, requestId: reqId, action: 'back', durationMs: Date.now() - start, data: { url: target }, verified: true };
        }
      }
      await tab.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 });
      const url = tab.page.url();
      tab.info.url = url.startsWith(`${this.localOrigin}/sandbox/lab`) ? 'atlas://test-lab' : url;
      tab.info.title = (await tab.page.title().catch(() => '')) || tab.info.url;
      tab.info.isInternal = false;
      await this.refreshHistoryState(tab);
      await this.refreshVideoState(session, tab);
      this.emitTabUpdate(session);
      this.captureQuickFrame(session, tab).catch(() => {});
      return { ok: true, requestId: reqId, action: 'back', durationMs: Date.now() - start, data: { url: tab.info.url }, verified: true };
    } catch (err) {
      return this.failResult(reqId, 'back', start, 'BACK_FAILED', err, 'There may be no previous history entry in this tab.');
    }
  }

  async goForward(sessionId: string, tabId?: string): Promise<ActionResult<{ url: string }>> {
    const reqId = createRequestId('fwd');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');

      if (tab.navIndex < tab.navHistory.length - 1) {
        tab.navIndex += 1;
        const target = tab.navHistory[tab.navIndex];
        if (tab.info.isInternal && target !== 'atlas://newtab') {
          const res = await this.navigate(session.id, tab.id, target);
          return { ok: res.ok, requestId: reqId, action: 'forward', durationMs: Date.now() - start, data: { url: target }, verified: res.verified, error: res.error };
        }
      }
      await tab.page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 });
      const url = tab.page.url();
      tab.info.url = url.startsWith(`${this.localOrigin}/sandbox/lab`) ? 'atlas://test-lab' : url;
      tab.info.title = (await tab.page.title().catch(() => '')) || tab.info.url;
      tab.info.isInternal = false;
      await this.refreshHistoryState(tab);
      await this.refreshVideoState(session, tab);
      this.emitTabUpdate(session);
      this.captureQuickFrame(session, tab).catch(() => {});
      return { ok: true, requestId: reqId, action: 'forward', durationMs: Date.now() - start, data: { url: tab.info.url }, verified: true };
    } catch (err) {
      return this.failResult(reqId, 'forward', start, 'FORWARD_FAILED', err, 'There is no forward history entry in this tab.');
    }
  }

  async reload(sessionId: string, tabId?: string): Promise<ActionResult<{ url: string; title: string }>> {
    const reqId = createRequestId('reload');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      if (tab.info.isInternal) {
        return { ok: true, requestId: reqId, action: 'reload', durationMs: Date.now() - start, data: { url: 'atlas://newtab', title: 'New Tab' }, verified: true };
      }
      tab.info.isLoading = true;
      tab.info.progress = 30;
      tab.info.error = null;
      this.emitTabUpdate(session);
      await tab.page.reload({ waitUntil: 'domcontentloaded', timeout: 25000 });
      tab.info.isLoading = false;
      tab.info.progress = 100;
      tab.info.title = (await tab.page.title().catch(() => '')) || tab.info.url;
      await this.refreshVideoState(session, tab);
      this.emitTabUpdate(session);
      this.captureQuickFrame(session, tab).catch(() => {});
      return { ok: true, requestId: reqId, action: 'reload', durationMs: Date.now() - start, data: { url: tab.info.url, title: tab.info.title }, verified: true };
    } catch (err) {
      return this.failResult(reqId, 'reload', start, 'RELOAD_FAILED', err, 'Verify the site is responsive and retry.');
    }
  }

  async click(sessionId: string, tabId: string | undefined, selector: string, timeoutMs = 10000): Promise<ActionResult<{ selector: string }>> {
    const reqId = createRequestId('click');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      const loc = tab.page.locator(selector).first();
      await loc.waitFor({ state: 'visible', timeout: timeoutMs });
      await loc.click({ timeout: timeoutMs });
      await tab.page.waitForTimeout(180);
      await this.refreshVideoState(session, tab);
      this.captureQuickFrame(session, tab).catch(() => {});
      return {
        ok: true,
        requestId: reqId,
        action: 'click',
        durationMs: Date.now() - start,
        data: { selector },
        verified: true,
        verificationNote: `Clicked element matching "${selector}"`,
      };
    } catch (err) {
      return this.failResult(reqId, 'click', start, 'CLICK_FAILED', err, 'Inspect the page elements and confirm the selector is visible and clickable.');
    }
  }

  async type(sessionId: string, tabId: string | undefined, selector: string, text: string, pressEnter = false, timeoutMs = 10000): Promise<ActionResult<{ selector: string; length: number }>> {
    const reqId = createRequestId('type');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      const loc = tab.page.locator(selector).first();
      await loc.waitFor({ state: 'visible', timeout: timeoutMs });
      await loc.click({ timeout: timeoutMs });
      await loc.pressSequentially(text, { delay: 18, timeout: timeoutMs });
      if (pressEnter) await tab.page.keyboard.press('Enter');
      this.captureQuickFrame(session, tab).catch(() => {});
      return {
        ok: true,
        requestId: reqId,
        action: 'type',
        durationMs: Date.now() - start,
        data: { selector, length: text.length },
        verified: true,
        verificationNote: `Typed ${text.length} character(s) into "${selector}"`,
      };
    } catch (err) {
      return this.failResult(reqId, 'type', start, 'TYPE_FAILED', err, 'Ensure the target selector is an editable visible input.');
    }
  }

  async fill(sessionId: string, tabId: string | undefined, selector: string, value: string, timeoutMs = 10000): Promise<ActionResult<{ selector: string; verifiedValue: boolean }>> {
    const reqId = createRequestId('fill');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      const loc = tab.page.locator(selector).first();
      await loc.waitFor({ state: 'visible', timeout: timeoutMs });
      await loc.fill(value, { timeout: timeoutMs });
      const actual = await loc.inputValue().catch(() => '');
      const verified = actual === value;
      this.captureQuickFrame(session, tab).catch(() => {});
      return {
        ok: true,
        requestId: reqId,
        action: 'fill',
        durationMs: Date.now() - start,
        data: { selector, verifiedValue: verified },
        verified,
        verificationNote: verified ? `Filled and verified "${selector}"` : `Filled "${selector}"`,
      };
    } catch (err) {
      return this.failResult(reqId, 'fill', start, 'FILL_FAILED', err, 'Confirm the target is an input or textarea element.');
    }
  }

  async select(sessionId: string, tabId: string | undefined, selector: string, value: string, timeoutMs = 10000): Promise<ActionResult<{ selector: string; selected: string[] }>> {
    const reqId = createRequestId('sel');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      const loc = tab.page.locator(selector).first();
      const selected = await loc.selectOption(value, { timeout: timeoutMs });
      this.captureQuickFrame(session, tab).catch(() => {});
      return {
        ok: true,
        requestId: reqId,
        action: 'select',
        durationMs: Date.now() - start,
        data: { selector, selected },
        verified: selected.length > 0,
      };
    } catch (err) {
      return this.failResult(reqId, 'select', start, 'SELECT_FAILED', err, 'Check that the selector targets a <select> element with a matching value or label.');
    }
  }

  async hover(sessionId: string, tabId: string | undefined, selector: string, timeoutMs = 10000): Promise<ActionResult<{ selector: string }>> {
    const reqId = createRequestId('hover');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      await tab.page.locator(selector).first().hover({ timeout: timeoutMs });
      this.captureQuickFrame(session, tab).catch(() => {});
      return { ok: true, requestId: reqId, action: 'hover', durationMs: Date.now() - start, data: { selector }, verified: true };
    } catch (err) {
      return this.failResult(reqId, 'hover', start, 'HOVER_FAILED', err, 'Verify the target element is visible and unobstructed.');
    }
  }

  async scroll(sessionId: string, tabId: string | undefined, deltaX = 0, deltaY = 480): Promise<ActionResult<{ scrollX: number; scrollY: number }>> {
    const reqId = createRequestId('scroll');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      await tab.page.mouse.wheel(deltaX, deltaY);
      await tab.page.waitForTimeout(160);
      const pos = await tab.page.evaluate(() => ({ scrollX: window.scrollX, scrollY: window.scrollY }));
      this.captureQuickFrame(session, tab).catch(() => {});
      return { ok: true, requestId: reqId, action: 'scroll', durationMs: Date.now() - start, data: pos, verified: true };
    } catch (err) {
      return this.failResult(reqId, 'scroll', start, 'SCROLL_FAILED', err, 'Ensure a webpage is loaded in the active tab.');
    }
  }

  async pressKey(sessionId: string, tabId: string | undefined, key: string): Promise<ActionResult<{ key: string }>> {
    const reqId = createRequestId('key');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      await tab.page.keyboard.press(key);
      await tab.page.waitForTimeout(120);
      this.captureQuickFrame(session, tab).catch(() => {});
      return { ok: true, requestId: reqId, action: 'press_key', durationMs: Date.now() - start, data: { key }, verified: true };
    } catch (err) {
      return this.failResult(reqId, 'press_key', start, 'KEY_FAILED', err, 'Use valid Playwright key names such as Enter, Escape, Tab, or Control+L.');
    }
  }

  async waitFor(
    sessionId: string,
    tabId: string | undefined,
    params: { selector?: string; state?: 'visible' | 'hidden' | 'attached'; ms?: number; timeoutMs?: number },
  ): Promise<ActionResult<{ waited: boolean }>> {
    const reqId = createRequestId('wait');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      if (params.selector) {
        await tab.page.locator(params.selector).first().waitFor({
          state: params.state || 'visible',
          timeout: params.timeoutMs ?? 10000,
        });
      } else {
        await tab.page.waitForTimeout(Math.min(10000, Math.max(50, params.ms ?? 500)));
      }
      return { ok: true, requestId: reqId, action: 'wait', durationMs: Date.now() - start, data: { waited: true }, verified: true };
    } catch (err) {
      return this.failResult(reqId, 'wait', start, 'WAIT_TIMEOUT', err, 'The expected selector or state did not appear within the timeout.');
    }
  }

  async extract(
    sessionId: string,
    tabId: string | undefined,
    selector?: string,
  ): Promise<ActionResult<{ url: string; title: string; text: string; links: Array<{ text: string; href: string }> }>> {
    const reqId = createRequestId('extract');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      if (tab.info.isInternal) {
        return {
          ok: true,
          requestId: reqId,
          action: 'extract',
          durationMs: Date.now() - start,
          data: { url: 'atlas://newtab', title: 'New Tab', text: 'Atlas Browser start page', links: [] },
          verified: true,
        };
      }
      const data = await tab.page.evaluate((sel) => {
        const root = sel ? document.querySelector(sel) || document.body : document.body;
        const text = ((root as HTMLElement | null)?.innerText || '').trim().slice(0, 12000);
        const links = Array.from((root || document).querySelectorAll('a[href]'))
          .slice(0, 40)
          .map((a) => ({
            text: ((a as HTMLAnchorElement).innerText || '').trim().slice(0, 80),
            href: (a as HTMLAnchorElement).href,
          }))
          .filter((l) => l.text && /^https?:\/\//i.test(l.href));
        return { url: location.href, title: document.title, text, links };
      }, selector || '');

      return {
        ok: true,
        requestId: reqId,
        action: 'extract',
        durationMs: Date.now() - start,
        data: { ...data, text: sanitizeTextForModel(data.text) },
        verified: true,
      };
    } catch (err) {
      return this.failResult(reqId, 'extract', start, 'EXTRACT_FAILED', err, 'Wait for page load to finish and retry extraction.');
    }
  }

  async screenshot(
    sessionId: string,
    tabId: string | undefined,
    fullPage = false,
  ): Promise<ActionResult<{ mimeType: string; base64: string; width: number; height: number }>> {
    const reqId = createRequestId('shot');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      // CDP capture avoids Playwright's document.fonts.ready wait, which can hang on remote pages.
      let cdp = tab.cdp;
      let ownsCdp = false;
      if (!cdp) {
        cdp = await session.context.newCDPSession(tab.page);
        ownsCdp = true;
      }
      try {
        const params: Record<string, unknown> = {
          format: 'jpeg',
          quality: 82,
          fromSurface: true,
          captureBeyondViewport: fullPage,
        };
        if (fullPage) {
          const metrics = await cdp.send('Page.getLayoutMetrics');
          const size = metrics.cssContentSize || metrics.contentSize;
          if (size?.width && size?.height) {
            params.clip = { x: 0, y: 0, width: size.width, height: size.height, scale: 1 };
          }
        }
        const captured = await cdp.send('Page.captureScreenshot', params) as { data?: string };
        if (!captured.data) throw new Error('Chromium returned an empty screenshot.');
        const dimensions = fullPage
          ? await tab.page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })).catch(() => tab.info.viewport)
          : tab.info.viewport;
        return {
          ok: true,
          requestId: reqId,
          action: 'screenshot',
          durationMs: Date.now() - start,
          data: {
            mimeType: 'image/jpeg',
            base64: captured.data,
            width: dimensions.width,
            height: dimensions.height,
          },
          verified: captured.data.length > 500,
        };
      } finally {
        if (ownsCdp) await cdp.detach().catch(() => {});
      }
    } catch (err) {
      return this.failResult(reqId, 'screenshot', start, 'SCREENSHOT_FAILED', err, 'Ensure the tab is open and not crashed.');
    }
  }

  async triggerDownload(
    sessionId: string,
    tabId: string | undefined,
    selector: string,
    timeoutMs = 15000,
  ): Promise<ActionResult<{ filename: string; url: string; state: string; bytes: number }>> {
    const reqId = createRequestId('dl');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      const downloadPromise = tab.page.waitForEvent('download', { timeout: timeoutMs });
      await tab.page.locator(selector).first().click({ timeout: timeoutMs });
      const download = await downloadPromise;
      const filename = download.suggestedFilename() || 'download';
      await download.path();
      const deadline = Date.now() + 10000;
      let item = store.getDownloads().find((d) =>
        d.tabId === tab.id && d.url === download.url() && d.startedAt >= start - 1000
      );
      while (item && item.state === 'in_progress' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        item = store.getDownloads().find((d) => d.id === item?.id);
      }
      const downloadFailure = await download.failure();
      if (downloadFailure) throw new Error(downloadFailure);
      if (!item || item.state !== 'completed') {
        throw new Error(item?.error || 'Download event fired but the file was not saved to the Atlas downloads directory.');
      }
      return {
        ok: true, requestId: reqId, action: 'download',
        durationMs: Date.now() - start,
        data: { filename, url: download.url(), state: item.state, bytes: item.totalBytes },
        verified: item.totalBytes >= 0 && Boolean(item.savedPath),
        verificationNote: 'Download was captured and saved by Atlas Browser.',
      };
    } catch (err) {
      return this.failResult(reqId, 'download', start, 'DOWNLOAD_FAILED', err, 'Check the download link, browser permissions, and available storage, then retry.');
    }
  }

  async uploadFile(
    sessionId: string,
    tabId: string | undefined,
    selector: string,
    filename: string,
    contentBase64: string,
  ): Promise<ActionResult<{ filename: string; bytes: number; verified: boolean }>> {
    const reqId = createRequestId('upload');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab) throw new Error('No active tab found.');
      const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
      if (!safeName || safeName === '.' || safeName === '..') throw new Error('A valid filename is required.');
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(contentBase64)) {
        throw new Error('File content must be valid base64.');
      }
      const buffer = Buffer.from(contentBase64, 'base64');
      if (buffer.length === 0) throw new Error('The uploaded file is empty.');
      if (buffer.length > 5 * 1024 * 1024) throw new Error('Upload limit is 5 MB per file.');
      const locator = tab.page.locator(selector).first();
      await locator.waitFor({ state: 'attached', timeout: 10000 });
      const isFileInput = await locator.evaluate((el) =>
        el instanceof HTMLInputElement && el.type === 'file'
      );
      if (!isFileInput) throw new Error('The selector must target an <input type="file"> element.');
      await locator.setInputFiles({
        name: safeName,
        mimeType: 'application/octet-stream',
        buffer,
      });
      const verification = await locator.evaluate((el) => {
        const input = el as HTMLInputElement;
        const file = input.files?.[0];
        return { name: file?.name || '', size: file?.size || 0 };
      });
      const verified = verification.name === safeName && verification.size === buffer.length;
      if (!verified) throw new Error('File input did not retain the uploaded filename and byte size.');
      this.captureQuickFrame(session, tab).catch(() => {});
      return {
        ok: true, requestId: reqId, action: 'upload',
        durationMs: Date.now() - start,
        data: { filename: safeName, bytes: buffer.length, verified },
        verified,
        verificationNote: 'File selected in the page input and filename/size verified.',
      };
    } catch (err) {
      return this.failResult(reqId, 'upload', start, 'UPLOAD_FAILED', err, 'Use an attached file input and a valid base64 payload no larger than 5 MB.');
    }
  }

  async getPlayback(sessionId: string, tabId?: string): Promise<ActionResult<VideoPlaybackState>> {
    const reqId = createRequestId('media');
    const start = Date.now();
    const tab = this.getTab(sessionId, tabId);
    if (!tab || tab.info.isInternal) {
      return { ok: true, requestId: reqId, action: 'playback_state', durationMs: Date.now() - start, data: { ...EMPTY_VIDEO_STATE }, verified: true };
    }
    const state = await getPlaybackState(tab.page);
    tab.videoState = state;
    return { ok: true, requestId: reqId, action: 'playback_state', durationMs: Date.now() - start, data: state, verified: true };
  }

  async controlMedia(
    sessionId: string,
    tabId: string | undefined,
    command: MediaCommand,
  ): Promise<ActionResult<{ message: string; state: VideoPlaybackState }>> {
    const reqId = createRequestId('mctrl');
    const start = Date.now();
    try {
      const session = await this.ensureSession(sessionId);
      const tab = this.getTab(session.id, tabId);
      if (!tab || tab.info.isInternal) throw new Error('Open a webpage containing a video first.');
      const result = await controlPlayback(tab.page, command);
      tab.videoState = result.state;
      this.emit('media:updated', { sessionId: session.id, tabId: tab.id, state: result.state });
      this.captureQuickFrame(session, tab).catch(() => {});
      return {
        ok: result.ok,
        requestId: reqId,
        action: `media_${command.type}`,
        durationMs: Date.now() - start,
        data: { message: result.message, state: result.state },
        verified: result.ok,
        verificationNote: result.message,
      };
    } catch (err) {
      return this.failResult(reqId, `media_${command.type}`, start, 'MEDIA_FAILED', err, 'Make sure the active page has a rendered HTML5 video player.');
    }
  }

  async observePage(sessionId: string, tabId?: string): Promise<PageObservation> {
    const session = await this.ensureSession(sessionId);
    const tab = this.getTab(session.id, tabId);
    if (!tab || tab.info.isInternal || tab.page.isClosed()) {
      return {
        url: 'atlas://newtab',
        title: 'New Tab',
        textExcerpt: 'Atlas Browser start page. Navigate to any URL or search query.',
        elements: [],
        hasPasswordField: false,
        hasPaymentIndicator: false,
        hasCaptcha: false,
        video: { ...EMPTY_VIDEO_STATE },
        scrollY: 0,
        scrollHeight: 0,
        viewportWidth: 1280,
        viewportHeight: 720,
      };
    }

    const obs = await tab.page.evaluate(String.raw`(() => {
      const query = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"]';
      const nodes = [];
      for (const el of document.querySelectorAll(query)) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) continue;
        const style = window.getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) <= 0) continue;
        nodes.push(el);
        if (nodes.length >= 60) break;
      }

      const elements = [];
      for (let idx = 0; idx < nodes.length; idx += 1) {
        const el = nodes[idx];
        const inputType = (el.getAttribute('type') || '').toLowerCase();
        const isPwd = el.tagName === 'INPUT' && inputType === 'password';
        const label = el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          el.innerText?.trim() ||
          (isPwd ? 'Password field' : '') ||
          el.getAttribute('placeholder') ||
          el.getAttribute('name') ||
          el.tagName.toLowerCase();

        let options;
        if (el.tagName === 'SELECT') {
          options = [];
          const selectOptions = el.options;
          for (let j = 0; j < Math.min(selectOptions.length, 12); j += 1) {
            options.push({ value: selectOptions[j].value, label: selectOptions[j].text });
          }
        }

        const sensitive = isPwd ||
          /\b(buy|purchase|checkout|pay|delete|remove account|transfer|order)\b/i.test(label);
        const tag = el.tagName.toLowerCase();
        let selector = tag;
        if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) {
          selector = '#' + el.id;
        } else {
          const name = el.getAttribute('name');
          const aria = el.getAttribute('aria-label');
          const testId = el.getAttribute('data-testid');
          if (name && /^[\w-]+$/.test(name)) selector = tag + '[name="' + name + '"]';
                    else if (aria && aria.length < 40) selector = tag + '[aria-label="' + aria.replace(/"/g, '\\"') + '"]';
          else if (testId) selector = '[data-testid="' + testId + '"]';
          else {
            const parent = el.parentElement;
            let sameTagCount = 0;
            if (parent) {
              for (const sibling of parent.children) if (sibling.tagName === el.tagName) sameTagCount += 1;
            }
            if (sameTagCount === 1 && parent?.id && /^[a-zA-Z][\w-]*$/.test(parent.id)) {
              selector = '#' + parent.id + ' > ' + tag;
            }
          }
        }

        elements.push({
          index: idx + 1,
          tag,
          role: el.getAttribute('role') || tag,
          type: inputType || undefined,
          text: String(label).replace(/\s+/g, ' ').trim().slice(0, 80),
          placeholder: el.getAttribute('placeholder') || undefined,
          href: el.tagName === 'A' ? el.href?.slice(0, 140) : undefined,
          selector,
          sensitive,
          options,
          disabled: Boolean(el.disabled),
        });
      }

      const hasPasswordField = Boolean(document.querySelector('input[type="password"]'));
      const bodyText = (document.body?.innerText || '').trim();
      const hasPaymentIndicator =
        /credit card|card number|cvv|billing address|complete purchase|place your order/i.test(bodyText) &&
        Boolean(document.querySelector('input'));
      const captchaFrame = document.querySelector(
        'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare"], [class*="captcha"]',
      );
      const hasCaptcha = Boolean(captchaFrame) ||
        /verify you are human|unusual traffic from your computer|i am not a robot/i.test(bodyText);

      return {
        url: location.href,
        title: document.title,
        textExcerpt: bodyText.slice(0, 4000),
        elements,
        hasPasswordField,
        hasPaymentIndicator,
        hasCaptcha,
        captchaMessage: hasCaptcha
          ? 'A CAPTCHA or human verification challenge was detected. Atlas Browser will not attempt to bypass it.'
          : undefined,
        scrollY: window.scrollY,
        scrollHeight: document.documentElement.scrollHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    })()`);
    const video = await getPlaybackState(tab.page);
    return {
      ...obs,
      textExcerpt: sanitizeTextForModel(obs.textExcerpt),
      elements: obs.elements as InteractiveElement[],
      video,
    };
  }

  async clearSessionData(sessionId: string): Promise<ActionResult<{ cleared: boolean }>> {
    const reqId = createRequestId('clr');
    const start = Date.now();
    try {
      const session = this.sessions.get(safeSessionId(sessionId));
      if (session) {
        await session.context.clearCookies();
        for (const tab of session.tabs.values()) {
          if (!tab.info.isInternal && !tab.page.isClosed()) {
            await tab.page.evaluate(() => {
              try {
                localStorage.clear();
                sessionStorage.clear();
              } catch {
                // cross-origin guard
              }
            }).catch(() => {});
          }
        }
        if (fs.existsSync(session.storagePath)) {
          fs.unlinkSync(session.storagePath);
        }
      }
      return { ok: true, requestId: reqId, action: 'clear_session_data', durationMs: Date.now() - start, data: { cleared: true }, verified: true };
    } catch (err) {
      return this.failResult(reqId, 'clear_session_data', start, 'CLEAR_FAILED', err, 'Retry clearing session data.');
    }
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    for (const session of this.sessions.values()) {
      await this.persistSession(session);
      for (const tab of session.tabs.values()) {
        this.cleanupTab(tab);
      }
      await session.context.close().catch(() => {});
    }
    this.sessions.clear();
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
    store.flushSync();
  }

  private failResult(
    requestId: string,
    action: string,
    start: number,
    code: string,
    err: unknown,
    recovery: string,
  ): ActionResult<never> {
    const message = err instanceof Error ? err.message : String(err);
    log('warn', 'browser.action_failed', { requestId, action, code, message });
    return {
      ok: false,
      requestId,
      action,
      durationMs: Date.now() - start,
      error: { code, message, recovery },
      verified: false,
    };
  }
}

export const browserManager = new BrowserManager();
