import { z } from 'zod';
import type { ActionResult, McpToolDefinition } from '../shared/types.ts';
import { browserManager } from './browserManager.ts';
import { createRequestId, log } from './logger.ts';

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'browser_navigate',
    description: 'Navigate the active or specified tab to an http/https/atlas:// URL or search query.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Browser session ID (defaults to "default").' },
        tabId: { type: 'string', description: 'Target tab ID (optional).' },
        url: { type: 'string', description: 'URL or search query to open.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_back',
    description: 'Navigate backward in the active tab history.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
      },
    },
  },
  {
    name: 'browser_forward',
    description: 'Navigate forward in the active tab history.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
      },
    },
  },
  {
    name: 'browser_reload',
    description: 'Reload the active or specified tab.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
      },
    },
  },
  {
    name: 'browser_new_tab',
    description: 'Open a new independent tab in the current browser session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        url: { type: 'string', description: 'Initial URL (defaults to atlas://newtab).' },
      },
    },
  },
  {
    name: 'browser_close_tab',
    description: 'Close a tab by its tabId.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_switch_tab',
    description: 'Switch the active focused tab in the session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_click',
    description: 'Click a visible element matching a CSS or Playwright selector.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        selector: { type: 'string', description: 'CSS or Playwright selector.' },
        timeoutMs: { type: 'number' },
      },
      required: ['selector'],
    },
  },
  {
    name: 'browser_type',
    description: 'Focus an element and type text character by character.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        selector: { type: 'string' },
        text: { type: 'string' },
        pressEnter: { type: 'boolean' },
      },
      required: ['selector', 'text'],
    },
  },
  {
    name: 'browser_fill',
    description: 'Replace the value of an input or textarea and verify it.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        selector: { type: 'string' },
        value: { type: 'string' },
      },
      required: ['selector', 'value'],
    },
  },
  {
    name: 'browser_select',
    description: 'Select an option in a <select> dropdown element.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        selector: { type: 'string' },
        value: { type: 'string' },
      },
      required: ['selector', 'value'],
    },
  },
  {
    name: 'browser_hover',
    description: 'Move the mouse pointer over an element matching the selector.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        selector: { type: 'string' },
      },
      required: ['selector'],
    },
  },
  {
    name: 'browser_scroll',
    description: 'Scroll the active page by deltaX and deltaY pixels.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        deltaX: { type: 'number' },
        deltaY: { type: 'number' },
      },
    },
  },
  {
    name: 'browser_press_key',
    description: 'Press a keyboard key or shortcut (e.g. Enter, Escape, Tab, ArrowDown).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        key: { type: 'string' },
      },
      required: ['key'],
    },
  },
  {
    name: 'browser_wait',
    description: 'Wait for a selector state (visible/hidden/attached) or a bounded duration in milliseconds.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        selector: { type: 'string' },
        state: { type: 'string', enum: ['visible', 'hidden', 'attached'] },
        ms: { type: 'number' },
        timeoutMs: { type: 'number' },
      },
    },
  },
  {
    name: 'browser_extract',
    description: 'Extract visible sanitized text and top links from the active page or a selector.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        selector: { type: 'string' },
      },
    },
  },
  {
    name: 'browser_screenshot',
    description: 'Capture a real JPEG screenshot of the current Chromium viewport.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        fullPage: { type: 'boolean' },
      },
    },
  },
  {
    name: 'browser_get_state',
    description: 'Inspect open tabs, active URL/title, interactive elements, and safety flags.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
      },
    },
  },
  {
    name: 'browser_download',
    description: 'Click a download link or button, wait for the download, and verify it was saved in Atlas Browser downloads.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        selector: { type: 'string', description: 'CSS or Playwright selector for the download link/button.' },
        timeoutMs: { type: 'number', description: 'Maximum wait for the download event (default 15000).' },
      },
      required: ['selector'],
    },
  },
  {
    name: 'browser_upload',
    description: 'Upload one file to a webpage file input using base64 content (maximum 5 MB).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        selector: { type: 'string', description: 'CSS selector for input[type=file].' },
        filename: { type: 'string' },
        contentBase64: { type: 'string', description: 'Base64-encoded file bytes; maximum decoded size 5 MB.' },
      },
      required: ['selector', 'filename', 'contentBase64'],
    },
  },
  {
    name: 'browser_playback_state',
    description: 'Read real HTML5 / YouTube video playback telemetry (paused, currentTime, duration, volume, fullscreen, captions).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
      },
    },
  },
];

const BaseArgs = z.object({
  sessionId: z.string().optional().default('default'),
  tabId: z.string().optional(),
});

const schemas: Record<string, z.ZodTypeAny> = {
  browser_navigate: BaseArgs.extend({ url: z.string().min(1) }),
  browser_back: BaseArgs,
  browser_forward: BaseArgs,
  browser_reload: BaseArgs,
  browser_new_tab: z.object({ sessionId: z.string().optional().default('default'), url: z.string().optional() }),
  browser_close_tab: z.object({ sessionId: z.string().optional().default('default'), tabId: z.string().min(1) }),
  browser_switch_tab: z.object({ sessionId: z.string().optional().default('default'), tabId: z.string().min(1) }),
  browser_click: BaseArgs.extend({ selector: z.string().min(1), timeoutMs: z.number().positive().max(30000).optional() }),
  browser_type: BaseArgs.extend({ selector: z.string().min(1), text: z.string(), pressEnter: z.boolean().optional() }),
  browser_fill: BaseArgs.extend({ selector: z.string().min(1), value: z.string() }),
  browser_select: BaseArgs.extend({ selector: z.string().min(1), value: z.string() }),
  browser_hover: BaseArgs.extend({ selector: z.string().min(1) }),
  browser_scroll: BaseArgs.extend({ deltaX: z.number().optional().default(0), deltaY: z.number().optional().default(480) }),
  browser_press_key: BaseArgs.extend({ key: z.string().min(1) }),
  browser_wait: BaseArgs.extend({
    selector: z.string().optional(),
    state: z.enum(['visible', 'hidden', 'attached']).optional(),
    ms: z.number().min(50).max(10000).optional(),
    timeoutMs: z.number().min(100).max(30000).optional(),
  }),
  browser_extract: BaseArgs.extend({ selector: z.string().optional() }),
  browser_screenshot: BaseArgs.extend({ fullPage: z.boolean().optional().default(false) }),
  browser_get_state: BaseArgs,
  browser_download: BaseArgs.extend({
    selector: z.string().min(1),
    timeoutMs: z.number().min(500).max(30000).optional(),
  }),
  browser_upload: BaseArgs.extend({
    selector: z.string().min(1),
    filename: z.string().min(1).max(255),
    contentBase64: z.string().min(1).max(7 * 1024 * 1024),
  }),
  browser_playback_state: BaseArgs,
};

export async function executeMcpTool(
  toolName: string,
  rawArgs: Record<string, unknown> = {},
): Promise<ActionResult<unknown>> {
  const reqId = createRequestId('mcp');
  const start = Date.now();
  const schema = schemas[toolName];
  if (!schema) {
    return {
      ok: false,
      requestId: reqId,
      action: toolName,
      durationMs: Date.now() - start,
      error: {
        code: 'UNKNOWN_TOOL',
        message: `MCP tool "${toolName}" is not registered.`,
        recovery: 'Call tools/list to inspect available Atlas Browser MCP tools.',
      },
    };
  }

  const parsed = schema.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      ok: false,
      requestId: reqId,
      action: toolName,
      durationMs: Date.now() - start,
      error: {
        code: 'INVALID_ARGUMENTS',
        message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        recovery: 'Review the tool inputSchema from tools/list and resend valid arguments.',
      },
    };
  }

  const a = parsed.data as Record<string, unknown>;
  const sid = (a.sessionId as string) || 'default';
  const tid = a.tabId as string | undefined;

  log('info', 'mcp.tool_call', { requestId: reqId, tool: toolName, sessionId: sid });

  try {
  switch (toolName) {
    case 'browser_navigate':
      return await browserManager.navigate(sid, tid, a.url as string);
    case 'browser_back':
      return await browserManager.goBack(sid, tid);
    case 'browser_forward':
      return await browserManager.goForward(sid, tid);
    case 'browser_reload':
      return await browserManager.reload(sid, tid);
    case 'browser_new_tab':
      return await browserManager.createTab(sid, (a.url as string) || 'atlas://newtab');
    case 'browser_close_tab':
      return await browserManager.closeTab(sid, a.tabId as string);
    case 'browser_switch_tab':
      return await browserManager.switchTab(sid, a.tabId as string);
    case 'browser_click':
      return await browserManager.click(sid, tid, a.selector as string, (a.timeoutMs as number) || 10000);
    case 'browser_type':
      return await browserManager.type(sid, tid, a.selector as string, a.text as string, Boolean(a.pressEnter));
    case 'browser_fill':
      return await browserManager.fill(sid, tid, a.selector as string, a.value as string);
    case 'browser_select':
      return await browserManager.select(sid, tid, a.selector as string, a.value as string);
    case 'browser_hover':
      return await browserManager.hover(sid, tid, a.selector as string);
    case 'browser_scroll':
      return await browserManager.scroll(sid, tid, (a.deltaX as number) || 0, (a.deltaY as number) || 480);
    case 'browser_press_key':
      return await browserManager.pressKey(sid, tid, a.key as string);
    case 'browser_wait':
      return await browserManager.waitFor(sid, tid, {
        selector: a.selector as string | undefined,
        state: a.state as 'visible' | 'hidden' | 'attached' | undefined,
        ms: a.ms as number | undefined,
        timeoutMs: a.timeoutMs as number | undefined,
      });
    case 'browser_extract':
      return await browserManager.extract(sid, tid, a.selector as string | undefined);
    case 'browser_screenshot':
      return await browserManager.screenshot(sid, tid, Boolean(a.fullPage));
    case 'browser_get_state': {
      await browserManager.ensureSession(sid);
      if (tid && !browserManager.getTab(sid, tid)) throw new Error('Requested tab was not found.');
      const tabState = browserManager.getTabs(sid);
      const obs = await browserManager.observePage(sid, tid);
      return {
        ok: true,
        requestId: reqId,
        action: 'browser_get_state',
        durationMs: Date.now() - start,
        data: { ...tabState, observation: obs },
        verified: true,
      };
    }
    case 'browser_download':
      return await browserManager.triggerDownload(sid, tid, a.selector as string, (a.timeoutMs as number) || 15000);
    case 'browser_upload':
      return await browserManager.uploadFile(sid, tid, a.selector as string, a.filename as string, a.contentBase64 as string);
    case 'browser_playback_state':
      return await browserManager.getPlayback(sid, tid);
    default:
      return {
        ok: false,
        requestId: reqId,
        action: toolName,
        durationMs: Date.now() - start,
        error: { code: 'NOT_IMPLEMENTED', message: 'Tool handler missing.', recovery: 'Check server build.' },
      };
  }
  } catch (error) {
    return {
      ok: false, requestId: reqId, action: toolName, durationMs: Date.now() - start,
      error: {
        code: 'BROWSER_OPERATION_FAILED',
        message: error instanceof Error ? error.message : String(error),
        recovery: 'Check browser health and tab IDs, then retry.',
      },
      verified: false,
    };
  }
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export async function handleMcpJsonRpc(body: JsonRpcRequest): Promise<Record<string, unknown> | null> {
  const id = body.id ?? null;
  const method = body.method || '';

  if (method === 'notifications/initialized') {
    return null;
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        serverInfo: {
          name: 'atlas-browser-mcp',
          version: '1.0.0',
        },
        capabilities: {
          tools: { listChanged: false },
        },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: MCP_TOOLS,
      },
    };
  }

  if (method === 'tools/call') {
    const params = body.params || {};
    const name = typeof params.name === 'string' ? params.name : '';
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    const result = await executeMcpTool(name, args);

    if (result.ok && name === 'browser_screenshot' && result.data && typeof result.data === 'object') {
      const shot = result.data as { mimeType: string; base64: string; width: number; height: number };
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: false,
          content: [
            { type: 'image', mimeType: shot.mimeType, data: shot.base64 },
            { type: 'text', text: JSON.stringify({ requestId: result.requestId, width: shot.width, height: shot.height }) },
          ],
          structuredContent: { requestId: result.requestId, width: shot.width, height: shot.height },
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: !result.ok,
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
}
