import type { TestCaseResult, TestSuiteReport } from '../shared/types.ts';
import { browserManager } from './browserManager.ts';
import { controlPlayback, getPlaybackState } from './mediaController.ts';
import { getMcpTools, handleMcpJsonRpc, MCP_TOOLS } from './mcpServer.ts';

type TestFn = (ctx: { origin: string }) => Promise<{ detail: string }>;

interface TestSpec {
  id: string;
  number: number;
  name: string;
  category: 'deterministic' | 'live_smoke';
  run: TestFn;
}

const TESTS: TestSpec[] = [
  {
    id: 'chromium_launch',
    number: 1,
    name: 'Chromium launch & version check',
    category: 'deterministic',
    async run() {
      const browser = await browserManager.ensureBrowser();
      if (!browser.isConnected()) throw new Error('Browser launched but reported disconnected.');
      return { detail: `Real Chromium connected (version ${browser.version()})` };
    },
  },
  {
    id: 'google_nav',
    number: 2,
    name: 'Google real webpage navigation (smoke)',
    category: 'live_smoke',
    async run() {
      const context = await browserManager.createIsolatedContext('desktop');
      const page = await context.newPage();
      try {
        const res = await page.goto('https://www.google.com', { waitUntil: 'domcontentloaded', timeout: 15000 });
        const title = await page.title();
        return { detail: `Loaded Google (${res?.status() ?? 'ok'}) — title: "${title}"` };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'youtube_nav',
    number: 3,
    name: 'YouTube real site navigation (smoke)',
    category: 'live_smoke',
    async run() {
      const context = await browserManager.createIsolatedContext('desktop');
      const page = await context.newPage();
      try {
        const res = await page.goto('https://www.youtube.com', { waitUntil: 'domcontentloaded', timeout: 20000 });
        const title = await page.title();
        return { detail: `Loaded YouTube (${res?.status() ?? 'ok'}) — title: "${title}"` };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'video_render',
    number: 4,
    name: 'Real HTML5 video player rendering',
    category: 'deterministic',
    async run({ origin }) {
      const context = await browserManager.createIsolatedContext('desktop');
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await page.waitForFunction(() => {
          const v = document.querySelector('video');
          return Boolean(v && v.readyState >= 1 && v.duration > 0);
        }, { timeout: 15000 });
        const state = await getPlaybackState(page);
        if (!state.hasVideo || state.videoWidth === 0) throw new Error('Video element did not decode dimensions.');
        return { detail: `Decoded ${state.videoWidth}x${state.videoHeight} VP8/Opus (${state.duration.toFixed(1)}s, ${state.textTracks.length} caption track)` };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'video_play',
    number: 5,
    name: 'User-initiated video playback advances time',
    category: 'deterministic',
    async run({ origin }) {
      const context = await browserManager.createIsolatedContext('desktop');
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await page.waitForSelector('#btn-play', { timeout: 10000 });
        await page.waitForFunction(() => {
          const v = document.querySelector('video');
          return Boolean(v && v.readyState >= 2);
        }, { timeout: 15000 });
        await page.click('#btn-play');
        await page.waitForTimeout(700);
        const state = await getPlaybackState(page);
        if (state.paused && !state.autoplayBlocked) throw new Error('Video stayed paused after clicking Play.');
        if (state.currentTime <= 0.1) throw new Error(`Playback time did not advance (currentTime=${state.currentTime}).`);
        return { detail: `Playing verified: time advanced to ${state.currentTime.toFixed(2)}s / ${state.duration.toFixed(1)}s` };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'video_pause_resume',
    number: 6,
    name: 'Video pause and resume controls',
    category: 'deterministic',
    async run({ origin }) {
      const context = await browserManager.createIsolatedContext('desktop');
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await page.waitForFunction(() => {
          const v = document.querySelector('video');
          return Boolean(v && v.readyState >= 2);
        }, { timeout: 15000 });
        await controlPlayback(page, { type: 'play' });
        await page.waitForTimeout(450);
        await controlPlayback(page, { type: 'pause' });
        const pausedState = await getPlaybackState(page);
        if (!pausedState.paused) throw new Error('Video did not pause.');
        const t1 = pausedState.currentTime;
        await controlPlayback(page, { type: 'play' });
        await page.waitForTimeout(450);
        const resumedState = await getPlaybackState(page);
        if (resumedState.paused || resumedState.currentTime <= t1) {
          throw new Error(`Video did not resume (t1=${t1}, t2=${resumedState.currentTime}).`);
        }
        return { detail: `Paused at ${t1.toFixed(2)}s and resumed to ${resumedState.currentTime.toFixed(2)}s` };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'video_fullscreen',
    number: 7,
    name: 'Video fullscreen request API',
    category: 'deterministic',
    async run({ origin }) {
      const context = await browserManager.createIsolatedContext('desktop');
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await page.waitForSelector('#btn-fullscreen', { timeout: 10000 });
        await page.click('#btn-fullscreen');
        await page.waitForTimeout(250);
        const hasFs = await page.evaluate(() => Boolean(document.fullscreenEnabled && document.querySelector('video')?.requestFullscreen));
        if (!hasFs) throw new Error('Fullscreen API not enabled in Chromium context.');
        const active = await page.evaluate(() => Boolean(document.fullscreenElement));
        return { detail: active ? 'Entered fullscreen element successfully' : 'Fullscreen API supported and invoked via user gesture' };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'multi_tabs',
    number: 8,
    name: 'Multiple independent tabs',
    category: 'deterministic',
    async run({ origin }) {
      const context = await browserManager.createIsolatedContext('desktop');
      try {
        const p1 = await context.newPage();
        const p2 = await context.newPage();
        await Promise.all([
          p1.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded' }),
          p2.goto(`${origin}/sandbox/redirect-target?from=tab2`, { waitUntil: 'domcontentloaded' }),
        ]);
        const t1 = await p1.title();
        const t2 = await p2.title();
        if (t1 === t2) throw new Error('Tabs failed to maintain independent pages.');
        return { detail: `Tab 1: "${t1}" · Tab 2: "${t2}"` };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'redirects',
    number: 9,
    name: 'Navigation & 302 redirect handling',
    category: 'deterministic',
    async run({ origin }) {
      const context = await browserManager.createIsolatedContext('desktop');
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/sandbox/redirect`, { waitUntil: 'domcontentloaded' });
        const finalUrl = page.url();
        const heading = await page.textContent('#redirect-heading');
        if (!finalUrl.includes('/sandbox/redirect-target') || heading?.trim() !== 'Redirect Verified') {
          throw new Error(`Unexpected redirect outcome: ${finalUrl}`);
        }
        return { detail: `Followed 302 redirect to ${finalUrl}` };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'dom_actions',
    number: 10,
    name: 'Click, type, fill, select & keyboard actions',
    category: 'deterministic',
    async run({ origin }) {
      const context = await browserManager.createIsolatedContext('desktop');
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded' });
        await page.fill('#lab-name', 'Gokul');
        await page.selectOption('#lab-role', 'researcher');
        await page.click('#btn-submit');
        const out = (await page.textContent('#form-output')) || '';
        if (!out.includes('Gokul') || !out.includes('researcher')) {
          throw new Error(`Form verification failed: "${out}"`);
        }
        await page.hover('#btn-hover');
        const hoverOut = (await page.textContent('#form-output')) || '';
        if (!hoverOut.includes('Hover verified')) throw new Error('Hover verification failed.');
        await page.click('#btn-delayed');
        await page.waitForSelector('#delayed-output', { state: 'visible', timeout: 3000 });
        return { detail: 'Fill, select, submit, hover, and delayed selector wait all verified' };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'screenshot',
    number: 11,
    name: 'Screenshot capture (JPEG buffer)',
    category: 'deterministic',
    async run({ origin }) {
      const context = await browserManager.createIsolatedContext('desktop');
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded' });
        const buf = await page.screenshot({ type: 'jpeg', quality: 80 });
        if (buf.length < 5000) throw new Error(`Screenshot suspiciously small (${buf.length} bytes).`);
        return { detail: `Captured real JPEG screenshot (${Math.round(buf.length / 1024)} KB)` };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'persistent_session',
    number: 12,
    name: 'Persistent cookies & localStorage',
    category: 'deterministic',
    async run({ origin }) {
      const ctx1 = await browserManager.createIsolatedContext('desktop');
      let storageState;
      try {
        const p1 = await ctx1.newPage();
        await p1.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded' });
        await p1.fill('#storage-val', 'atlas-persist-check');
        await p1.click('#btn-save-storage');
        storageState = await ctx1.storageState();
      } finally {
        await ctx1.close();
      }
      const browser = await browserManager.ensureBrowser();
      const ctx2 = await browser.newContext({ storageState });
      try {
        const p2 = await ctx2.newPage();
        await p2.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded' });
        const val = await p2.evaluate(() => localStorage.getItem('atlas_session_note'));
        const cookies = await ctx2.cookies(origin);
        if (val !== 'atlas-persist-check') throw new Error(`localStorage did not persist (got ${val}).`);
        if (!cookies.some((c) => c.name === 'atlas_lab_cookie')) throw new Error('Cookie did not persist.');
        return { detail: 'Both localStorage note and cookie restored in fresh BrowserContext' };
      } finally {
        await ctx2.close();
      }
    },
  },
  {
    id: 'mobile_viewport',
    number: 13,
    name: 'Mobile viewport emulation (390×844)',
    category: 'deterministic',
    async run({ origin }) {
      const context = await browserManager.createIsolatedContext('mobile');
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded' });
        const dims = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, touch: navigator.maxTouchPoints }));
        if (dims.w !== 390 || dims.h !== 844) throw new Error(`Unexpected mobile viewport: ${dims.w}x${dims.h}`);
        return { detail: `Rendered at ${dims.w}×${dims.h} (touch points: ${dims.touch})` };
      } finally {
        await context.close();
      }
    },
  },
  {
    id: 'mcp_protocol',
    number: 14,
    name: 'MCP initialize, tool discovery & execution',
    category: 'deterministic',
    async run() {
      const init = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
      const list = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const tools = ((list?.result as { tools?: unknown[] })?.tools || []).length;
      if (!init?.result || tools < 19) {
        throw new Error(`MCP returned ${tools} tools (expected >= 19).`);
      }
      const call = await handleMcpJsonRpc({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'browser_get_state', arguments: { sessionId: 'default' } },
      });
      if ((call?.result as { isError?: boolean })?.isError) throw new Error('MCP browser_get_state call failed.');
      return { detail: `MCP initialized · ${tools} tools discovered · browser_get_state verified` };
    },
  },
  {
    id: 'session_isolation',
    number: 15,
    name: 'Session isolation & error recovery',
    category: 'deterministic',
    async run({ origin }) {
      const ctxA = await browserManager.createIsolatedContext('desktop');
      const ctxB = await browserManager.createIsolatedContext('desktop');
      try {
        const pA = await ctxA.newPage();
        const pB = await ctxB.newPage();
        await Promise.all([
          pA.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded' }),
          pB.goto(`${origin}/sandbox/lab`, { waitUntil: 'domcontentloaded' }),
        ]);
        await pA.evaluate(() => localStorage.setItem('atlas_iso', 'secret-A'));
        const leakCheck = await pB.evaluate(() => localStorage.getItem('atlas_iso'));
        if (leakCheck !== null) throw new Error('Session isolation breached: context B read context A storage.');
        const badCall = await handleMcpJsonRpc({
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: { name: 'browser_click', arguments: { sessionId: 'default', selector: '#nonexistent-selector-xyz', timeoutMs: 500 } },
        });
        const isErr = (badCall?.result as { isError?: boolean })?.isError;
        if (!isErr) throw new Error('Expected structured error on missing selector.');
        return { detail: 'Cross-context storage isolated & invalid selector recovered cleanly' };
      } finally {
        await Promise.all([ctxA.close(), ctxB.close()]);
      }
    },
  },

  {
    id: 'mcp_visual_response',
    number: 16,
    name: 'MCP browser state and screenshot image response',
    category: 'deterministic',
    async run({ origin }) {
      const sessionId = `mcp-visual-${Date.now()}`;
      const nav = await handleMcpJsonRpc({
        jsonrpc: '2.0', id: 101, method: 'tools/call',
        params: { name: 'browser_navigate', arguments: { sessionId, url: `${origin}/sandbox/lab` } },
      });
      if ((nav?.result as { isError?: boolean })?.isError) throw new Error('MCP navigation failed before visual checks.');
      const state = await handleMcpJsonRpc({
        jsonrpc: '2.0', id: 102, method: 'tools/call',
        params: { name: 'browser_get_state', arguments: { sessionId } },
      });
      if ((state?.result as { isError?: boolean })?.isError) throw new Error('MCP browser_get_state failed on a real page.');
      const shot = await handleMcpJsonRpc({
        jsonrpc: '2.0', id: 103, method: 'tools/call',
        params: { name: 'browser_screenshot', arguments: { sessionId } },
      });
      const result = shot?.result as { isError?: boolean; content?: Array<{ type?: string; mimeType?: string; data?: string }> };
      if (result?.isError) throw new Error('MCP browser_screenshot returned an error.');
      const image = result?.content?.find((item) => item.type === 'image' && item.mimeType === 'image/jpeg' && Boolean(item.data));
      if (!image) throw new Error('MCP screenshot response did not contain an image/jpeg content block.');
      return { detail: 'Real page observed and screenshot returned as MCP image content.' };
    },
  },
  {
    id: 'mcp_file_download',
    number: 17,
    name: 'MCP download link capture and saved file verification',
    category: 'deterministic',
    async run({ origin }) {
      const sessionId = `mcp-download-${Date.now()}`;
      const nav = await handleMcpJsonRpc({
        jsonrpc: '2.0', id: 171, method: 'tools/call',
        params: { name: 'browser_navigate', arguments: { sessionId, url: `${origin}/sandbox/lab` } },
      });
      if ((nav?.result as { isError?: boolean })?.isError) throw new Error('Could not open download fixture.');
      const call = await handleMcpJsonRpc({
        jsonrpc: '2.0', id: 172, method: 'tools/call',
        params: { name: 'browser_download', arguments: { sessionId, selector: '#link-download', timeoutMs: 10000 } },
      });
      const result = (call?.result as { isError?: boolean; structuredContent?: { ok?: boolean; data?: { filename?: string; bytes?: number; state?: string } } })?.structuredContent;
      if (!result?.ok || result.data?.state !== 'completed' || !result.data?.filename || (result.data.bytes ?? 0) <= 0) {
        throw new Error('Download was not saved and verified: ' + JSON.stringify(result));
      }
      return { detail: `Downloaded ${result.data.filename} (${result.data.bytes} bytes) and verified saved state` };
    },
  },
  {
    id: 'mcp_file_upload',
    number: 18,
    name: 'MCP file upload and page-side verification',
    category: 'deterministic',
    async run({ origin }) {
      const sessionId = `mcp-upload-${Date.now()}`;
      const nav = await handleMcpJsonRpc({
        jsonrpc: '2.0', id: 181, method: 'tools/call',
        params: { name: 'browser_navigate', arguments: { sessionId, url: `${origin}/sandbox/upload-test` } },
      });
      if ((nav?.result as { isError?: boolean })?.isError) throw new Error('Could not open upload fixture.');
      const payload = Buffer.from('Atlas Browser upload verification\\n', 'utf8');
      const call = await handleMcpJsonRpc({
        jsonrpc: '2.0', id: 182, method: 'tools/call',
        params: {
          name: 'browser_upload',
          arguments: {
            sessionId,
            selector: '#upload-file',
            filename: 'atlas-upload-test.txt',
            contentBase64: payload.toString('base64'),
          },
        },
      });
      const result = (call?.result as { isError?: boolean; structuredContent?: { ok?: boolean; data?: { filename?: string; bytes?: number; verified?: boolean } } })?.structuredContent;
      if (!result?.ok || !result.data?.verified || result.data.filename !== 'atlas-upload-test.txt' || result.data.bytes !== payload.length) {
        throw new Error('Upload input verification failed: ' + JSON.stringify(result));
      }
      const extracted = await handleMcpJsonRpc({
        jsonrpc: '2.0', id: 183, method: 'tools/call',
        params: { name: 'browser_extract', arguments: { sessionId, selector: '#upload-output' } },
      });
      const extractedData = (extracted?.result as { structuredContent?: { data?: { text?: string } } })?.structuredContent?.data?.text || '';
      if (!extractedData.includes('atlas-upload-test.txt') || !extractedData.includes(String(payload.length))) {
        throw new Error('Page did not observe uploaded file metadata: ' + extractedData);
      }
      return { detail: `Uploaded ${result.data.filename} (${result.data.bytes} bytes); page-side filename and size verified` };
    },
  },
  {
    id: 'provider_tool_namespace',
    number: 19,
    name: 'Chrome MCP tool namespace preserves Atlas tools',
    category: 'deterministic',
    async run() {
      const tools = getMcpTools();
      const names = tools.map((tool) => tool.name);
      const missingAtlasTools = MCP_TOOLS.filter((tool) => !names.includes(tool.name));
      if (missingAtlasTools.length) {
        throw new Error(`Provider integration removed Atlas tools: ${missingAtlasTools.map((tool) => tool.name).join(', ')}`);
      }
      if (new Set(names).size !== names.length) {
        throw new Error('Provider tool discovery produced duplicate tool names.');
      }
      const chromeToolCount = tools.filter((tool) => tool.name.startsWith('chrome_devtools_')).length;
      return {
        detail: `${MCP_TOOLS.length} Atlas tools preserved; ${chromeToolCount} discovered Chrome tools are namespaced.`,
      };
    },
  },
];

export async function runTestSuite(options: { includeLiveSmoke?: boolean } = {}): Promise<TestSuiteReport> {
  const origin = browserManager.getLocalOrigin();
  const report: TestSuiteReport = {
    runId: `test_${Date.now()}`,
    startedAt: Date.now(),
    passed: 0,
    failed: 0,
    skipped: 0,
    results: [],
  };

  for (const spec of TESTS) {
    if (spec.category === 'live_smoke' && !options.includeLiveSmoke) {
      const skipped: TestCaseResult = {
        id: spec.id,
        number: spec.number,
        name: spec.name,
        category: spec.category,
        status: 'skipped',
        durationMs: 0,
        detail: 'Enable "Include Live Site Smoke Tests" to probe external Google & YouTube.',
      };
      report.results.push(skipped);
      report.skipped += 1;
      continue;
    }

    const start = Date.now();
    try {
      const out = await spec.run({ origin });
      report.results.push({
        id: spec.id,
        number: spec.number,
        name: spec.name,
        category: spec.category,
        status: 'pass',
        durationMs: Date.now() - start,
        detail: out.detail,
      });
      report.passed += 1;
    } catch (err) {
      report.results.push({
        id: spec.id,
        number: spec.number,
        name: spec.name,
        category: spec.category,
        status: 'fail',
        durationMs: Date.now() - start,
        detail: 'Verification check failed',
        error: err instanceof Error ? err.message : String(err),
      });
      report.failed += 1;
    }
  }

  report.finishedAt = Date.now();
  return report;
}
