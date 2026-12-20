import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  createSnapshotArguments,
  findActivePage,
  findPageListTool,
  findSnapshotTool,
} from '../server/providerAgentTools.ts';
import { officialChromeMcp } from '../server/officialChromeMcp.ts';

const requestedMode = process.env.ATLAS_CHROME_MCP_LIVE_MODE;
const modes = requestedMode === 'both'
  ? ['chrome-mcp-launch', 'chrome-mcp-cdp'] as const
  : requestedMode === 'launch'
    ? ['chrome-mcp-launch'] as const
    : requestedMode === 'cdp'
      ? ['chrome-mcp-cdp'] as const
      : [];

function getText(result: Record<string, unknown>): string {
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const entry = item as Record<string, unknown>;
    return entry.type === 'text' && typeof entry.text === 'string' ? [entry.text] : [];
  }).join('\n');
  if (text) return text;
  return result.structuredContent === undefined ? '' : JSON.stringify(result.structuredContent);
}

test('official Chrome MCP connects, discovers tools, and navigates a local smoke page', {
  skip: modes.length ? false : 'Set ATLAS_CHROME_MCP_LIVE_MODE=launch, cdp, or both to opt into live browser control.',
}, async (context) => {
  for (const mode of modes) {
    await context.test(mode, async (subtest) => {
      if (mode === 'chrome-mcp-cdp' && process.env.ATLAS_CHROME_MCP_CDP_PROFILE_CONFIRMED !== 'true') {
        subtest.skip('CDP mode requires explicit confirmation that localhost:9222 uses a dedicated, non-personal Chrome profile.');
        return;
      }

      const fixture = http.createServer((_request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end('<!doctype html><title>Atlas MCP smoke</title><main>Atlas MCP live smoke fixture</main>');
      });
      await new Promise<void>((resolve, reject) => {
        fixture.once('error', reject);
        fixture.listen(0, '127.0.0.1', resolve);
      });
      const address = fixture.address();
      if (!address || typeof address === 'string') throw new Error('Local smoke fixture did not bind.');
      const targetUrl = `http://127.0.0.1:${address.port}/`;

      try {
        const status = await officialChromeMcp.select(mode);
        assert.equal(status.state, 'connected', `Provider did not connect: ${status.lastError || 'unknown error'}`);
        const tools = officialChromeMcp.getTools();
        assert.ok(tools.length > 0, 'Official MCP did not discover any tools.');

        const navigationTool = tools.find((tool) =>
          /navigate/i.test(tool.name) &&
          Object.keys(tool.inputSchema.properties || {}).some((key) => /^(url|uri)$/i.test(key)),
        );
        assert.ok(navigationTool, 'No discovered navigation tool accepts a URL.');

        const urlKey = Object.keys(navigationTool.inputSchema.properties || {})
          .find((key) => /^(url|uri)$/i.test(key));
        assert.ok(urlKey, 'Discovered navigation tool has no URL property.');
        const args: Record<string, unknown> = { [urlKey]: targetUrl };

        if ((navigationTool.inputSchema.required || []).includes('pageId')) {
          const pageListTool = findPageListTool(tools);
          assert.ok(pageListTool, 'Navigation requires pageId but no page-list tool was discovered.');
          const pagesResult = await officialChromeMcp.callTool(pageListTool.name, {});
          assert.notEqual(pagesResult.isError, true, 'Page-list tool returned an error.');
          const activePage = findActivePage(pagesResult);
          assert.ok(activePage, 'Could not resolve an unambiguous active Chrome page.');
          args.pageId = activePage.pageId;
        }

        const missingInputs = (navigationTool.inputSchema.required || []).filter((name) => !(name in args));
        assert.deepEqual(missingInputs, [], `Unsupported required navigation inputs: ${missingInputs.join(', ')}`);
        const navigationResult = await officialChromeMcp.callTool(navigationTool.name, args);
        assert.notEqual(navigationResult.isError, true, `Navigation failed: ${getText(navigationResult)}`);

        const snapshotTool = findSnapshotTool(tools);
        if (snapshotTool) {
          let pageId = typeof args.pageId === 'string' ? args.pageId : null;
          if ((snapshotTool.inputSchema.required || []).includes('pageId') && !pageId) {
            const pageListTool = findPageListTool(tools);
            assert.ok(pageListTool, 'Snapshot requires pageId but no page-list tool was discovered.');
            const pagesResult = await officialChromeMcp.callTool(pageListTool.name, {});
            assert.notEqual(pagesResult.isError, true, 'Page-list tool returned an error.');
            pageId = findActivePage(pagesResult)?.pageId || null;
          }
          const snapshotResult = await officialChromeMcp.callTool(
            snapshotTool.name,
            createSnapshotArguments(snapshotTool, pageId),
          );
          assert.notEqual(snapshotResult.isError, true, `Snapshot failed: ${getText(snapshotResult)}`);
          assert.match(getText(snapshotResult), /Atlas MCP live smoke fixture/);
        }
      } finally {
        await officialChromeMcp.select('atlas-managed');
        await new Promise<void>((resolve, reject) => {
          fixture.close((error) => error ? reject(error) : resolve());
        });
      }
    });
  }
});
