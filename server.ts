import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import type { HealthStatus, ViewportPreset } from './shared/types.ts';
import { aiAgent } from './server/aiAgent.ts';
import { browserManager } from './server/browserManager.ts';
import { createRequestId, log } from './server/logger.ts';
import { executeMcpTool, getMcpTools, handleMcpJsonRpc, MCP_TOOLS } from './server/mcpServer.ts';
import { CHROME_DEVTOOLS_TOOL_PREFIX, officialChromeMcp } from './server/officialChromeMcp.ts';
import { createSandboxRouter, ensureSampleVideo } from './server/sandbox.ts';
import { isAllowedBrowserSocketOrigin, isLoopbackAddress, safeResolveInside, safeSessionId } from './server/security.ts';
import { DOWNLOADS_DIR, store } from './server/store.ts';
import { runTestSuite } from './server/testRunner.ts';

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

export interface AtlasServerOptions {
  port?: number;
  host?: string;
  webRoot?: string;
}

export async function startServer(options: AtlasServerOptions = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  // Attach request ID to every HTTP request
  app.use((req, res, next) => {
    const reqId = (req.headers['x-request-id'] as string) || createRequestId('http');
    res.setHeader('X-Request-Id', reqId);
    (req as express.Request & { requestId?: string }).requestId = reqId;
    next();
  });

  app.use((_req, res, next) => {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' data: https://fonts.gstatic.com",
        "img-src 'self' data: blob: https:",
        "connect-src 'self' ws: wss: https://generativelanguage.googleapis.com",
        "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com",
        "media-src 'self' blob: data:",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
    next();
  });

  // Serve deterministic Chromium verification fixtures (/sandbox/*)
  app.use('/sandbox', createSandboxRouter());

  // Health & diagnostics endpoint
  app.get('/api/health', (_req, res) => {
    const stats = browserManager.getStats();
    const health: HealthStatus = {
      status: stats.chromiumAvailable ? 'ok' : 'degraded',
      uptimeMs: stats.uptimeMs,
      chromiumAvailable: stats.chromiumAvailable,
      chromiumPath: stats.chromiumPath,
      browserConnected: stats.browserConnected,
      activeSessions: stats.activeSessions,
      activeTabs: stats.activeTabs,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      mcpToolsCount: MCP_TOOLS.length,
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      timestamp: Date.now(),
    };
    res.json(health);
  });

  const isLoopbackRequest = (req: express.Request): boolean => {
    const address = req.socket.remoteAddress || '';
    return isLoopbackAddress(address);
  };

  // Localhost APIs are still reachable by pages opened in the same browser.
  // Reject cross-origin browser requests to control routes; native local clients
  // without an Origin header remain supported. MCP keeps its bearer-token gate.
  app.use('/api', (req, res, next) => {
    // Only the authenticated Streamable HTTP MCP endpoint bypasses the
    // local-browser origin guard. The legacy /api/mcp/tools and /api/mcp/call
    // helper routes must remain loopback + same-origin protected too.
    if (req.path === '/api/mcp') {
      next();
      return;
    }
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ ok: false, error: 'Atlas browser controls are available only to local clients.' });
      return;
    }
    const origin = req.headers.origin;
    const requestHost = req.headers.host || '';
    if (!isAllowedBrowserSocketOrigin(origin, requestHost)) {
      res.status(403).json({ ok: false, error: 'Cross-origin access to Atlas browser controls is blocked.' });
      return;
    }
    next();
  });

  app.get('/api/browser/provider', (req, res) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ ok: false, error: 'Browser provider status is available only to local clients.' });
      return;
    }
    const managed = browserManager.getStats();
    res.json({
      ok: true,
      provider: officialChromeMcp.getStatus(),
      atlasManaged: {
        browserProcessRunning: managed.browserConnected,
        chromeVersion: managed.browserVersion,
        activeTabCount: managed.activeTabs,
      },
    });
  });

  app.post('/api/browser/provider', async (req, res) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ ok: false, error: 'Browser provider control is available only to local clients.' });
      return;
    }
    const parsed = z.object({
      provider: z.enum(['atlas-managed', 'chrome-mcp-launch', 'chrome-mcp-cdp']),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Select a supported browser provider.' });
      return;
    }
    try {
      const provider = await officialChromeMcp.select(parsed.data.provider);
      res.json({ ok: true, provider });
    } catch (error) {
      res.status(502).json({
        ok: false,
        provider: officialChromeMcp.getStatus(),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.post('/api/browser/provider/reconnect', async (req, res) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ ok: false, error: 'Browser provider control is available only to local clients.' });
      return;
    }
    try {
      res.json({ ok: true, provider: await officialChromeMcp.reconnect() });
    } catch (error) {
      res.status(502).json({
        ok: false,
        provider: officialChromeMcp.getStatus(),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // Sessions & tabs
  app.post('/api/session/init', async (req, res) => {
    try {
      const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
      await browserManager.ensureSession(sessionId);
      const tabState = browserManager.getTabs(sessionId);
      res.json({ ok: true, sessionId, ...tabState });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/tabs', async (req, res) => {
    try {
      const sessionId = safeSessionId(String(req.query.sessionId || 'default'));
      await browserManager.ensureSession(sessionId);
      res.json({ ok: true, sessionId, ...browserManager.getTabs(sessionId) });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/tabs', async (req, res) => {
    const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
    const url = typeof req.body?.url === 'string' ? req.body.url : 'atlas://newtab';
    const result = await browserManager.createTab(sessionId, url);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/tabs/switch', async (req, res) => {
    const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
    const tabId = String(req.body?.tabId || '');
    const result = await browserManager.switchTab(sessionId, tabId);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.delete('/api/tabs/:tabId', async (req, res) => {
    const sessionId = safeSessionId(String(req.query.sessionId || 'default'));
    const result = await browserManager.closeTab(sessionId, req.params.tabId);
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Navigation & actions
  app.post('/api/browser/navigate', async (req, res) => {
    const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
    const tabId = typeof req.body?.tabId === 'string' ? req.body.tabId : undefined;
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    const result = await browserManager.navigate(sessionId, tabId, url);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/browser/back', async (req, res) => {
    const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
    const result = await browserManager.goBack(sessionId, req.body?.tabId);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/browser/forward', async (req, res) => {
    const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
    const result = await browserManager.goForward(sessionId, req.body?.tabId);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/browser/reload', async (req, res) => {
    const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
    const result = await browserManager.reload(sessionId, req.body?.tabId);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/browser/viewport', async (req, res) => {
    const schema = z.object({
      sessionId: z.string().optional().default('default'),
      tabId: z.string().optional(),
      preset: z.enum(['desktop', 'laptop', 'tablet', 'mobile']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid viewport preset.' });
      return;
    }
    const result = await browserManager.setViewport(
      parsed.data.sessionId,
      parsed.data.tabId,
      parsed.data.preset as ViewportPreset,
    );
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/browser/screenshot', async (req, res) => {
    const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
    const result = await browserManager.screenshot(sessionId, req.body?.tabId, Boolean(req.body?.fullPage));
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/browser/extract', async (req, res) => {
    const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
    const result = await browserManager.extract(sessionId, req.body?.tabId, req.body?.selector);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/browser/clear-session', async (req, res) => {
    const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
    const result = await browserManager.clearSessionData(sessionId);
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Media playback state & controls
  app.get('/api/media/state', async (req, res) => {
    const sessionId = safeSessionId(String(req.query.sessionId || 'default'));
    const tabId = typeof req.query.tabId === 'string' ? req.query.tabId : undefined;
    const result = await browserManager.getPlayback(sessionId, tabId);
    res.json(result);
  });

  app.post('/api/media/control', async (req, res) => {
    const schema = z.object({
      sessionId: z.string().optional().default('default'),
      tabId: z.string().optional(),
      command: z.discriminatedUnion('type', [
        z.object({ type: z.literal('play') }),
        z.object({ type: z.literal('pause') }),
        z.object({ type: z.literal('toggle') }),
        z.object({ type: z.literal('seek'), time: z.number().min(0) }),
        z.object({ type: z.literal('volume'), volume: z.number().min(0).max(1) }),
        z.object({ type: z.literal('mute'), muted: z.boolean().optional() }),
        z.object({ type: z.literal('rate'), rate: z.number().min(0.25).max(2) }),
        z.object({ type: z.literal('fullscreen'), enter: z.boolean().optional() }),
        z.object({ type: z.literal('captions'), enabled: z.boolean().optional() }),
      ]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid media command payload.' });
      return;
    }
    const result = await browserManager.controlMedia(
      parsed.data.sessionId,
      parsed.data.tabId,
      parsed.data.command,
    );
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Bookmarks, History, Downloads, Preferences
  app.get('/api/bookmarks', (_req, res) => res.json({ ok: true, bookmarks: store.getBookmarks() }));
  app.post('/api/bookmarks', (req, res) => {
    const title = String(req.body?.title || '').trim();
    const url = String(req.body?.url || '').trim();
    if (!url) {
      res.status(400).json({ ok: false, error: 'URL is required.' });
      return;
    }
    const bookmark = store.addBookmark({
      title: title || url,
      url,
      folder: typeof req.body?.folder === 'string' ? req.body.folder : 'Bookmarks',
      favicon: typeof req.body?.favicon === 'string' ? req.body.favicon : undefined,
    });
    res.json({ ok: true, bookmark, bookmarks: store.getBookmarks() });
  });
  app.delete('/api/bookmarks/:id', (req, res) => {
    store.removeBookmark(decodeURIComponent(req.params.id));
    res.json({ ok: true, bookmarks: store.getBookmarks() });
  });

  app.get('/api/history', (_req, res) => res.json({ ok: true, history: store.getHistory() }));
  app.delete('/api/history', (_req, res) => {
    store.clearHistory();
    res.json({ ok: true, history: [] });
  });

  app.get('/api/downloads', (_req, res) => res.json({ ok: true, downloads: store.getDownloads() }));
  app.delete('/api/downloads', (_req, res) => {
    store.clearDownloads();
    res.json({ ok: true, downloads: [] });
  });
  app.get('/api/downloads/:id/file', (req, res) => {
    const item = store.getDownload(req.params.id);
    if (!item || !item.savedPath) {
      res.status(404).json({ ok: false, error: 'Downloaded file not found.' });
      return;
    }
    const resolved = safeResolveInside(DOWNLOADS_DIR, item.savedPath);
    if (!resolved || !fs.existsSync(resolved)) {
      res.status(404).json({ ok: false, error: 'File no longer exists on disk.' });
      return;
    }
    res.download(resolved, item.filename);
  });

  app.get('/api/preferences', (_req, res) => res.json({ ok: true, preferences: store.getPreferences() }));
  app.patch('/api/preferences', (req, res) => {
    const schema = z.object({
      theme: z.enum(['dark', 'light', 'system']).optional(),
      searchEngine: z.enum(['google', 'duckduckgo', 'bing', 'brave']).optional(),
      homepage: z.string().optional(),
      blockTrackers: z.boolean().optional(),
      blockPopups: z.boolean().optional(),
      requireConfirmationForSensitive: z.boolean().optional(),
      persistSessions: z.boolean().optional(),
      defaultViewport: z.enum(['desktop', 'laptop', 'tablet', 'mobile']).optional(),
      maxAgentSteps: z.number().int().min(1).max(15).optional(),
      maxAgentSeconds: z.number().int().min(15).max(180).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid preference values.' });
      return;
    }
    const preferences = store.updatePreferences(parsed.data);
    res.json({ ok: true, preferences });
  });

  // Stateless MCP Streamable HTTP endpoint. /api/mcp remains as a backwards-compatible alias.
  const handleMcpPost: express.RequestHandler = async (req, res) => {
    const requiredToken = process.env.ATLAS_MCP_TOKEN;
    if (!requiredToken) {
      res.status(503).json({
        jsonrpc: '2.0',
        id: req.body?.id ?? null,
        error: { code: -32001, message: 'Atlas MCP is disabled until ATLAS_MCP_TOKEN is configured.' },
      });
      return;
    }
    if (req.headers.authorization !== `Bearer ${requiredToken}`) {
      res.status(401).json({
        jsonrpc: '2.0',
        id: req.body?.id ?? null,
        error: { code: -32001, message: 'Unauthorized. Configure the Atlas MCP bearer token.' },
      });
      return;
    }

    const accept = req.headers.accept || '';
    if (accept && !accept.includes('application/json') && !accept.includes('text/event-stream') && !accept.includes('*/*')) {
      res.status(406).json({ error: 'MCP clients must accept application/json or text/event-stream.' });
      return;
    }

    const protocolVersion = req.headers['mcp-protocol-version'];
    if (typeof protocolVersion === 'string') {
      res.setHeader('MCP-Protocol-Version', protocolVersion);
    }
    res.setHeader('Cache-Control', 'no-store');

    try {
      const response = await handleMcpJsonRpc(req.body || {});
      if (response === null) {
        res.status(202).end();
        return;
      }
      res.status(200).type('application/json').json(response);
    } catch (err) {
      res.status(500).json({
        jsonrpc: '2.0',
        id: req.body?.id ?? null,
        error: { code: -32603, message: err instanceof Error ? err.message : 'Internal MCP error.' },
      });
    }
  };

  app.post('/mcp', handleMcpPost);
  app.post('/api/mcp', handleMcpPost);

  // This server is stateless and does not open server-initiated SSE streams.
  app.get('/mcp', (_req, res) => {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'GET/SSE is not supported; send MCP JSON-RPC requests with POST.' });
  });
  app.delete('/mcp', (_req, res) => res.status(405).json({ error: 'Atlas MCP is stateless; DELETE is not supported.' }));

  app.get('/api/mcp/tools', (_req, res) => {
    const tools = isLoopbackRequest(_req) ? getMcpTools() : MCP_TOOLS;
    res.json({ ok: true, count: tools.length, tools });
  });

  app.post('/api/mcp/call', async (req, res) => {
    const name = String(req.body?.name || '');
    if (name.startsWith(CHROME_DEVTOOLS_TOOL_PREFIX) && !isLoopbackRequest(req)) {
      res.status(403).json({ ok: false, error: 'Chrome DevTools MCP tools are available only to local clients.' });
      return;
    }
    const args = (req.body?.arguments && typeof req.body.arguments === 'object' ? req.body.arguments : {}) as Record<string, unknown>;
    const result = await executeMcpTool(name, args);
    res.status(result.ok ? 200 : 400).json(result);
  });

  // AI Browser Agent endpoints
  app.get('/api/agent/latest', (req, res) => {
    const sessionId = safeSessionId(String(req.query.sessionId || 'default'));
    res.json({ ok: true, run: aiAgent.getLatestRun(sessionId) });
  });

  app.post('/api/agent/run', async (req, res) => {
    try {
      const sessionId = safeSessionId(String(req.body?.sessionId || 'default'));
      const tabId = typeof req.body?.tabId === 'string' ? req.body.tabId : undefined;
      const goal = String(req.body?.goal || '').trim();
      if (!goal) {
        res.status(400).json({ ok: false, error: 'Please enter a goal for the AI browser agent.' });
        return;
      }
      const state = await aiAgent.startRun(sessionId, tabId, goal);
      res.json({ ok: true, run: state });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/agent/cancel', (req, res) => {
    const runId = String(req.body?.runId || '');
    res.json({ ok: aiAgent.cancelRun(runId) });
  });

  app.post('/api/agent/confirm', (req, res) => {
    const runId = String(req.body?.runId || '');
    const confirmationId = String(req.body?.confirmationId || '');
    const approved = Boolean(req.body?.approved);
    res.json({ ok: aiAgent.resolveConfirmation(runId, confirmationId, approved) });
  });

  // Automated Playwright Test Suite runner
  app.post('/api/tests/run', async (req, res) => {
    try {
      const includeLiveSmoke = Boolean(req.body?.includeLiveSmoke);
      const report = await runTestSuite({ includeLiveSmoke });
      res.json({ ok: true, report });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Mount Vite middleware in dev, static dist in prod
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = options.webRoot || path.resolve('dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws/browser',
    verifyClient: (info, done) => {
      const remoteAddress = info.req.socket.remoteAddress || '';
      const allowed = isLoopbackAddress(remoteAddress) &&
        isAllowedBrowserSocketOrigin(info.origin, info.req.headers.host || '');
      done(allowed, allowed ? 200 : 403, allowed ? undefined : 'Forbidden browser socket origin');
    },
  });

  interface ClientSub {
    ws: WebSocket;
    sessionId: string;
    tabId: string | null;
  }
  const clients = new Set<ClientSub>();

  const broadcastToSession = (sessionId: string, payload: unknown) => {
    const json = JSON.stringify(payload);
    for (const c of clients) {
      if (c.sessionId === sessionId && c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(json);
      }
    }
  };

  browserManager.on('tabs:updated', (data: { sessionId: string; tabs: unknown; activeTabId: string | null }) => {
    broadcastToSession(data.sessionId, { type: 'tabs:updated', ...data });
  });

  browserManager.on('media:updated', (data: { sessionId: string; tabId: string; state: unknown }) => {
    broadcastToSession(data.sessionId, { type: 'media:updated', ...data });
  });

  browserManager.on('download:updated', (item) => {
    broadcastToSession(item.sessionId, { type: 'download:updated', item });
  });

  browserManager.on('screencast:frame', (frame: { sessionId: string; tabId: string; data: string; metadata: unknown; timestamp: number }) => {
    const json = JSON.stringify({ type: 'frame', ...frame });
    for (const c of clients) {
      if (c.sessionId === frame.sessionId && c.tabId === frame.tabId && c.ws.readyState === WebSocket.OPEN) {
        if (c.ws.bufferedAmount < 1024 * 1024) {
          c.ws.send(json);
        }
      }
    }
  });

  aiAgent.setEmitter((event, payload) => {
    const p = payload as { sessionId?: string };
    if (p.sessionId) {
      broadcastToSession(p.sessionId, { type: event, ...(payload as Record<string, unknown>) });
    }
  });

  wss.on('connection', (ws) => {
    const sub: ClientSub = { ws, sessionId: 'default', tabId: null };
    clients.add(sub);

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          type: string;
          sessionId?: string;
          tabId?: string;
          event?: Record<string, unknown>;
        };

        if (msg.type === 'subscribe') {
          const nextSession = safeSessionId(msg.sessionId || 'default');
          const nextTab = msg.tabId || null;
          if (sub.tabId && (sub.tabId !== nextTab || sub.sessionId !== nextSession)) {
            await browserManager.stopScreencast(sub.sessionId, sub.tabId);
          }
          sub.sessionId = nextSession;
          sub.tabId = nextTab;
          await browserManager.ensureSession(nextSession);
          const tabsData = browserManager.getTabs(nextSession);
          ws.send(JSON.stringify({ type: 'tabs:updated', sessionId: nextSession, ...tabsData }));
          const targetTab = nextTab || tabsData.activeTabId;
          if (targetTab) {
            sub.tabId = targetTab;
            await browserManager.startScreencast(nextSession, targetTab);
          }
          return;
        }

        if (msg.type === 'pointer' && sub.tabId && msg.event) {
          await browserManager.dispatchPointerEvent(
            sub.sessionId,
            sub.tabId,
            msg.event as Parameters<typeof browserManager.dispatchPointerEvent>[2],
          );
          return;
        }

        if (msg.type === 'key' && sub.tabId && msg.event) {
          await browserManager.dispatchKeyEvent(
            sub.sessionId,
            sub.tabId,
            msg.event as Parameters<typeof browserManager.dispatchKeyEvent>[2],
          );
          return;
        }
      } catch (err) {
        log('debug', 'ws.message_error', { error: err instanceof Error ? err.message : String(err) });
      }
    });

    ws.on('close', () => {
      clients.delete(sub);
      if (sub.tabId) {
        browserManager.stopScreencast(sub.sessionId, sub.tabId).catch(() => {});
      }
    });
  });

  const port = options.port ?? PORT;
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;
  browserManager.setLocalOrigin(`http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`);
  log('info', 'atlas.server_started', {
    port: actualPort,
    host,
    chromiumPath: browserManager.getChromiumPath(),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
  });
  ensureSampleVideo().catch((error) => {
    log('warn', 'sandbox.video_generation_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  let shuttingDown = false;
  const gracefulShutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('info', 'atlas.shutting_down');
    await stopServer(server);
    process.exit(0);
  };
  process.on('SIGTERM', gracefulShutdown);
  process.on('SIGINT', gracefulShutdown);
  return server;
}

export async function stopServer(server: http.Server): Promise<void> {
  await officialChromeMcp.select('atlas-managed');
  await browserManager.shutdown();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  startServer().catch((err) => {
    log('error', 'atlas.startup_failed', { error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  });
}
