import { z } from 'zod';
import type { ActionResult, McpToolDefinition } from '../shared/types.ts';
import { browserManager } from './browserManager.ts';
import { LocalBrowserProvider } from './localBrowserProvider.ts';
import { StaticBrowserProviderRegistry } from './providerRegistry.ts';
import { BrowserOrchestrator } from './browserOrchestrator.ts';
import type { BrowserPrincipal } from '../shared/provider-contract.ts';
import { createRequestId, log } from './logger.ts';
import { CHROME_DEVTOOLS_TOOL_PREFIX, officialChromeMcp } from './officialChromeMcp.ts';

const LIVE_VIEW_URI = 'ui://atlas-browser/live-view-v1.html';
const LIVE_VIEW_HTML = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Atlas Browser</title>
<style>
:root{color-scheme:dark;font:14px system-ui;background:#0b0e13;color:#e8edf5}*{box-sizing:border-box}
body{margin:0;padding:12px}.shell{border:1px solid #273244;border-radius:14px;overflow:hidden;background:#111720}
.top{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#151e2a;border-bottom:1px solid #273244}
.brand{font-weight:700}.status{font-size:11px;color:#86d7a5;margin-left:auto}.tabs{display:flex;gap:6px;padding:8px;overflow:auto;border-bottom:1px solid #273244}
.tab{border:1px solid #334155;background:#182333;color:#dbeafe;border-radius:8px;padding:6px 9px;white-space:nowrap;cursor:pointer}
.tab.active{background:#25446d;border-color:#4d8bd8}.toolbar{display:flex;gap:7px;padding:9px;border-bottom:1px solid #273244}
input{min-width:0;flex:1;background:#0b1119;border:1px solid #334155;border-radius:8px;color:#fff;padding:8px}
button{background:#26364a;border:1px solid #3b506b;color:#eef5ff;border-radius:8px;padding:7px 10px;cursor:pointer}
button:disabled{opacity:.5}.screen{background:#080b10;min-height:180px;display:grid;place-items:center}
.screen img{display:block;width:100%;height:auto;max-height:70vh;object-fit:contain}.meta{padding:8px 11px;color:#9eafc3;font-size:12px;overflow-wrap:anywhere}
.actions{display:flex;gap:7px;flex-wrap:wrap;padding:9px;border-top:1px solid #273244}.error{color:#ff9a9a;padding:10px}
</style></head><body><div class="shell">
<div class="top"><span class="brand">Atlas Browser</span><span class="status" id="status">Connecting…</span></div>
<div class="tabs" id="tabs"></div>
<form class="toolbar" id="nav"><input id="url" aria-label="Address" placeholder="Enter URL or search"><button>Go</button><button type="button" id="reload">↻</button></form>
<div class="screen" id="screen">Loading live browser viewport…</div><div class="meta" id="meta">Waiting for browser state</div>
<div class="actions"><button id="back">← Back</button><button id="forward">Forward →</button><button id="scroll">Scroll down</button><button id="refresh">Refresh view</button><button id="open">Open full browser ↗</button></div>
<div id="error" class="error" hidden></div></div>
<script>
(function(){
const $=id=>document.getElementById(id);
let sessionId='default',activeTabId=null,refreshTimer=null,busy=false,rpcId=0;
const pending=new Map();
function showError(e){$('error').hidden=false;$('error').textContent=String(e&&e.message||e)}
function clearError(){$('error').hidden=true;$('error').textContent=''}
function rpcNotify(method,params={}){window.parent.postMessage({jsonrpc:'2.0',method,params},'*')}
function rpcRequest(method,params={}){
 const id=++rpcId;
 return new Promise((resolve,reject)=>{
  pending.set(id,{resolve,reject});
  window.parent.postMessage({jsonrpc:'2.0',id,method,params},'*');
  setTimeout(()=>{const p=pending.get(id);if(p){pending.delete(id);p.reject(new Error('Host request timed out: '+method))}},20000);
 });
}
function payload(result){return result&&result.structuredContent||result&&result.data||result||{}}
function render(data){
 const d=data.data||data;sessionId=d.sessionId||sessionId;activeTabId=d.activeTabId||activeTabId;
 const tabs=d.tabs||[];$('tabs').replaceChildren();
 tabs.forEach(t=>{const b=document.createElement('button');b.className='tab'+(t.id===activeTabId?' active':'');b.textContent=t.title||t.url||'Tab';b.onclick=async()=>{try{await call('browser_switch_tab',{sessionId,tabId:t.id});activeTabId=t.id;await refresh()}catch(e){showError(e)}};$('tabs').append(b)});
 const tab=tabs.find(t=>t.id===activeTabId);if(tab)$('url').value=tab.url||'';
 const shot=d.screenshot;
 if(shot&&shot.base64){const img=document.createElement('img');img.alt='Live Atlas Browser viewport';img.src='data:'+(shot.mimeType||'image/jpeg')+';base64,'+shot.base64;$('screen').replaceChildren(img)}
 else if(!shot)$('screen').textContent='No screenshot available';
 const o=d.observation||{};$('meta').textContent=(o.title||tab&&tab.title||'Atlas Browser')+' · '+(o.url||tab&&tab.url||'')+(o.hasCaptcha?' · Verification challenge detected':'');
 $('status').textContent='● Connected';
}
function applyToolResult(result){
 const d=payload(result);
 const image=(result&&result.content||[]).find(item=>item.type==='image');
 if(image){d.screenshot={mimeType:image.mimeType||'image/jpeg',base64:image.data}}
 if(d.data||d.tabs||d.screenshot)render(d);
}
window.addEventListener('message',event=>{
 if(event.source!==window.parent)return;
 const message=event.data;if(!message||message.jsonrpc!=='2.0')return;
 if(typeof message.id==='number'){
  const p=pending.get(message.id);if(!p)return;pending.delete(message.id);
  if(message.error)p.reject(message.error);else p.resolve(message.result);return;
 }
 if(message.method==='ui/notifications/tool-result')applyToolResult(message.params||{});
 if(message.method==='ui/notifications/tool-input'){
  const input=(message.params||{}).toolInput||(message.params||{});
  sessionId=input.sessionId||sessionId;activeTabId=input.tabId||activeTabId;
  refresh();
 }
},{passive:true});
const bridgeReady=(async()=>{
 const initialized=await rpcRequest('ui/initialize',{
  appInfo:{name:'atlas-browser-live-view',version:'1.0.0'},
  appCapabilities:{},
  protocolVersion:'2026-01-26'
 });
 rpcNotify('ui/notifications/initialized',{});
 const context=initialized&&initialized.hostContext||{};
 const input=context.toolInput||{};
 sessionId=input.sessionId||'default';activeTabId=input.tabId||null;
 if(context.toolOutput)applyToolResult(context.toolOutput);
})();
async function call(name,args){await bridgeReady;return await rpcRequest('tools/call',{name,arguments:args})}
async function refresh(){
 if(busy)return;busy=true;clearError();$('status').textContent='Updating…';
 try{
  const stateResult=await call('browser_get_state',{sessionId,tabId:activeTabId||undefined});
  const state=payload(stateResult);if(state.ok===false)throw new Error(state.error&&state.error.message||'Browser state unavailable');
  const shotResult=await call('browser_screenshot',{sessionId,tabId:activeTabId||undefined});
  const shotContent=shotResult&&shotResult.content||[];
  const image=shotContent.find(item=>item.type==='image');
  const d=state.data||state;
  d.screenshot=image?{mimeType:image.mimeType||'image/jpeg',base64:image.data}:null;
  render(d);
 }catch(e){showError(e);$('status').textContent='Connection issue'}finally{busy=false}
}
$('nav').addEventListener('submit',async e=>{e.preventDefault();try{await call('browser_navigate',{sessionId,tabId:activeTabId||undefined,url:$('url').value});await refresh()}catch(err){showError(err)}});
$('reload').onclick=async()=>{try{await call('browser_reload',{sessionId,tabId:activeTabId||undefined});await refresh()}catch(e){showError(e)}};
$('back').onclick=async()=>{try{await call('browser_back',{sessionId,tabId:activeTabId||undefined});await refresh()}catch(e){showError(e)}};
$('forward').onclick=async()=>{try{await call('browser_forward',{sessionId,tabId:activeTabId||undefined});await refresh()}catch(e){showError(e)}};
$('scroll').onclick=async()=>{try{await call('browser_scroll',{sessionId,tabId:activeTabId||undefined,deltaY:550});await refresh()}catch(e){showError(e)}};
$('refresh').onclick=refresh;
$('open').onclick=()=>{if($('url').value)window.open($('url').value,'_blank','noopener')};
bridgeReady.then(()=>{refresh();refreshTimer=setInterval(()=>{if(document.visibilityState==='visible')refresh()},15000)}).catch(showError);
window.addEventListener('beforeunload',()=>{if(refreshTimer)clearInterval(refreshTimer)});
})();
</script></body></html>`;

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'browser_provider_session',
    description: 'Create, list tabs for, or close an ownership-scoped local browser provider session. Create returns a sessionId that must be supplied to provider actions.',
    inputSchema: {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['create', 'list', 'close'] },
        sessionId: { type: 'string' },
        startUrl: { type: 'string' },
      },
      required: ['operation'],
    },
  },
  {
    name: 'browser_provider_action',
    description: 'Execute a supported action through the local browser provider contract. Use a sessionId created by browser_provider_session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        tabId: { type: 'string' },
        action: { type: 'string', enum: ['navigate', 'back', 'forward', 'reload', 'newTab', 'closeTab', 'switchTab', 'click', 'type', 'fill', 'select', 'hover', 'scroll', 'press', 'wait', 'extract', 'screenshot', 'download', 'upload', 'state'] },
        args: { type: 'object', additionalProperties: true },
      },
      required: ['sessionId', 'action'],
    },
  },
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
    name: 'browser_live_view',
    description: 'Open Atlas Browser as an interactive live browser panel in ChatGPT, showing the current tab screenshot and controls. Use this when the user asks to open/show the browser tab in chat.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Browser session ID (defaults to default).' },
        tabId: { type: 'string', description: 'Optional tab to show.' },
      },
    },
    _meta: {
      ui: { resourceUri: 'ui://atlas-browser/live-view-v1.html', visibility: ['model', 'app'] },
      'openai/outputTemplate': 'ui://atlas-browser/live-view-v1.html',
      'openai/toolInvocation/invoking': 'Opening Atlas Browser…',
      'openai/toolInvocation/invoked': 'Atlas Browser is ready.',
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

export function getMcpTools(): McpToolDefinition[] {
  return [...MCP_TOOLS, ...officialChromeMcp.getTools()];
}

const LIVE_VIEW_APP_TOOLS = new Set([
  'browser_navigate',
  'browser_back',
  'browser_forward',
  'browser_reload',
  'browser_switch_tab',
  'browser_scroll',
  'browser_get_state',
  'browser_screenshot',
]);
for (const tool of MCP_TOOLS) {
  if (LIVE_VIEW_APP_TOOLS.has(tool.name)) {
    tool._meta = {
      ...tool._meta,
      ui: { ...((tool._meta?.ui as Record<string, unknown>) || {}), visibility: ['model', 'app'] },
    };
  }
}

const BaseArgs = z.object({
  sessionId: z.string().optional().default('default'),
  tabId: z.string().optional(),
});

const schemas: Record<string, z.ZodTypeAny> = {
  browser_provider_session: z.object({
    operation: z.enum(['create', 'list', 'close']),
    sessionId: z.string().min(1).optional(),
    startUrl: z.string().url().optional(),
    provider: z.enum(['local', 'cloud']).optional(),
  }),
  browser_provider_action: z.object({
    sessionId: z.string().min(1),
    tabId: z.string().optional(),
    action: z.enum(['navigate', 'back', 'forward', 'reload', 'newTab', 'closeTab', 'switchTab', 'click', 'type', 'fill', 'select', 'hover', 'scroll', 'press', 'wait', 'extract', 'screenshot', 'download', 'upload', 'state']),
    args: z.record(z.string(), z.unknown()).optional().default({}),
    provider: z.enum(['local', 'cloud']).optional(),
  }),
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
  browser_live_view: BaseArgs,
  browser_playback_state: BaseArgs,
};

const localProvider = new LocalBrowserProvider(browserManager);
const providerRegistry = new StaticBrowserProviderRegistry([localProvider]);
const orchestrator = new BrowserOrchestrator(providerRegistry, 'local');
const localPrincipal = (): BrowserPrincipal => ({ userId: 'local-desktop', requestId: createRequestId('provider') });

function providerToActionResult(value: any, action: string): ActionResult<unknown> {
  return {
    ok: value.ok === true,
    requestId: createRequestId('provider'),
    action,
    durationMs: 0,
    ...(value.result !== undefined ? { data: value.result } : {}),
    verified: value.verified === true,
    ...(value.error ? { error: { code: value.error.code, message: value.error.message, recovery: 'Check the session and retry with a supported action.' } } : {}),
  };
}

export async function claimLocalAgentSession(sessionId: string): Promise<void> {
  await localProvider.claimExistingSession(localPrincipal(), sessionId);
}

export async function executeMcpTool(
  toolName: string,
  rawArgs: Record<string, unknown> = {},
): Promise<ActionResult<unknown>> {
  const reqId = createRequestId('mcp');
  const start = Date.now();
  if (toolName.startsWith(CHROME_DEVTOOLS_TOOL_PREFIX)) {
    try {
      const data = await officialChromeMcp.callTool(toolName, rawArgs);
      const isError = data.isError === true;
      return {
        ok: !isError,
        requestId: reqId,
        action: toolName,
        durationMs: Date.now() - start,
        data,
        ...(isError
          ? {
              error: {
                code: 'CHROME_DEVTOOLS_TOOL_ERROR',
                message: JSON.stringify(data.content || 'Chrome DevTools MCP reported a tool error.'),
                recovery: 'Inspect the official tool response and retry after correcting its inputs or browser state.',
              },
            }
          : {}),
      };
    } catch (error) {
      return {
        ok: false,
        requestId: reqId,
        action: toolName,
        durationMs: Date.now() - start,
        error: {
          code: 'CHROME_DEVTOOLS_MCP_ERROR',
          message: error instanceof Error ? error.message : String(error),
          recovery: 'Check the Chrome DevTools MCP connection status and discovered input schema.',
        },
      };
    }
  }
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
    const providerActionNames: Record<string, string> = {
      browser_navigate: 'navigate', browser_back: 'back', browser_forward: 'forward',
      browser_reload: 'reload', browser_new_tab: 'newTab', browser_close_tab: 'closeTab',
      browser_switch_tab: 'switchTab', browser_click: 'click', browser_type: 'type',
      browser_fill: 'fill', browser_select: 'select', browser_hover: 'hover',
      browser_scroll: 'scroll', browser_press_key: 'press', browser_wait: 'wait',
      browser_extract: 'extract', browser_screenshot: 'screenshot',
      browser_download: 'download', browser_upload: 'upload', browser_get_state: 'state',
    };
    const providerAction = providerActionNames[toolName];
    if (providerAction && localProvider.ownsSession(localPrincipal(), sid)) {
      const args = { ...a };
      delete args.sessionId;
      delete args.tabId;
      return providerToActionResult(await localProvider.execute(localPrincipal(), sid, tid, {
        name: providerAction, args,
      }), toolName);
    }
  switch (toolName) {
    case 'browser_provider_session': {
      const providerId = a.provider as 'local' | 'cloud' | undefined;
      if (a.operation === 'create') {
        return providerToActionResult(await orchestrator.createSession(localPrincipal(), { startUrl: a.startUrl as string | undefined }, providerId), toolName);
      }
      const sessionId = String(a.sessionId || '');
      if (!sessionId) throw new Error('sessionId is required for list and close operations.');
      if (a.operation === 'close') return providerToActionResult(await orchestrator.closeSession(localPrincipal(), sessionId, providerId), toolName);
      const provider = providerRegistry.get(providerId ?? 'local');
      if (!provider) throw new Error('Selected browser provider is unavailable.');
      return providerToActionResult(await provider.listTabs(localPrincipal(), sessionId), toolName);
    }
    case 'browser_provider_action': {
      const value = await orchestrator.execute(localPrincipal(), String(a.sessionId), {
        name: String(a.action), args: a.args as Record<string, unknown>,
      }, a.provider as 'local' | 'cloud' | undefined, a.tabId as string | undefined);
      return providerToActionResult(value, toolName);
    }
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
    case 'browser_live_view': {
      await browserManager.ensureSession(sid);
      if (tid && !browserManager.getTab(sid, tid)) throw new Error('Requested tab was not found.');
      const tabs = browserManager.getTabs(sid);
      const activeTabId = tid || tabs.activeTabId || undefined;
      const [observation, screenshot] = await Promise.all([
        browserManager.observePage(sid, activeTabId),
        browserManager.screenshot(sid, activeTabId, false),
      ]);
      if (!screenshot.ok || !screenshot.data) {
        return { ...screenshot, action: 'browser_live_view' };
      }
      return {
        ok: true,
        requestId: reqId,
        action: 'browser_live_view',
        durationMs: Date.now() - start,
        data: {
          sessionId: sid,
          ...tabs,
          activeTabId,
          observation,
          screenshot: screenshot.data,
        },
        verified: true,
        verificationNote: 'Current browser tab state and viewport screenshot captured.',
      };
    }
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
          resources: { subscribe: false, listChanged: false },
        },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'resources/list') {
    return {
      jsonrpc: '2.0', id,
      result: {
        resources: [{
          uri: LIVE_VIEW_URI,
          name: 'Atlas Browser Live View',
          description: 'Interactive browser tab preview for ChatGPT.',
          mimeType: 'text/html;profile=mcp-app',
        }],
      },
    };
  }

  if (method === 'resources/read') {
    const uri = body.params?.uri;
    if (uri !== LIVE_VIEW_URI) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown resource URI.' } };
    }
    return {
      jsonrpc: '2.0', id,
      result: {
        contents: [{
          uri: LIVE_VIEW_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: LIVE_VIEW_HTML,
          _meta: { ui: { prefersBorder: true, domain: 'https://atlas-by-gkfxl.onrender.com' } },
        }],
      },
    };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: getMcpTools(),
      },
    };
  }

  if (method === 'tools/call') {
    const params = body.params || {};
    const name = typeof params.name === 'string' ? params.name : '';
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    const result = await executeMcpTool(name, args);

    if (name.startsWith(CHROME_DEVTOOLS_TOOL_PREFIX) && result.data && typeof result.data === 'object') {
      return {
        jsonrpc: '2.0',
        id,
        result: result.data,
      };
    }

    if (result.ok && name === 'browser_live_view' && result.data && typeof result.data === 'object') {
      const data = result.data as { screenshot: { mimeType: string; base64: string; width: number; height: number }; [key: string]: unknown };
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: false,
          content: [
            { type: 'image', mimeType: data.screenshot.mimeType, data: data.screenshot.base64 },
            { type: 'text', text: 'Atlas Browser live view ready.' },
          ],
          structuredContent: data,
        },
      };
    }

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
