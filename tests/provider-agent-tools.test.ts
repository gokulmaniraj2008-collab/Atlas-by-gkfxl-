import assert from 'node:assert/strict';
import test from 'node:test';
import type { McpToolDefinition } from '../shared/types.ts';
import {
  createSnapshotArguments,
  findActivePage,
  findSnapshotTool,
  getAgentChromeTools,
} from '../server/providerAgentTools.ts';

function tool(name: string, required: string[] = [], description = ''): McpToolDefinition {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties: {}, required },
  };
}

test('agent only receives discovered, namespaced, non-evaluation browser tools', () => {
  const discovered = [
    tool('chrome_devtools_navigate_page'),
    tool('chrome_devtools_take_snapshot', [], 'Capture a DOM snapshot'),
    tool('chrome_devtools_evaluate_script'),
    tool('browser_click'),
    tool('chrome_devtools_close_page'),
    tool('chrome_devtools_fill'),
  ];
  assert.deepEqual(
    getAgentChromeTools(discovered).map((entry) => entry.name),
    ['chrome_devtools_navigate_page', 'chrome_devtools_take_snapshot', 'chrome_devtools_fill'],
  );
  assert.equal(findSnapshotTool(discovered)?.name, 'chrome_devtools_take_snapshot');
  assert.equal(findSnapshotTool([tool('chrome_devtools_screenshot')]), undefined);
});

test('agent selects an explicitly active page and refuses ambiguous page selection', () => {
  const result = {
    pages: [
      { pageId: 'page-a', url: 'https://a.example' },
      { pageId: 'page-b', url: 'https://b.example', active: true },
    ],
  };
  assert.deepEqual(findActivePage(result), { pageId: 'page-b', url: 'https://b.example' });
  assert.equal(findActivePage({ pages: [{ pageId: 'a' }, { pageId: 'b' }] }), null);
  assert.deepEqual(findActivePage({ pages: [{ pageId: 'only' }] }), { pageId: 'only', url: undefined });
});

test('snapshot arguments honor the discovered schema and require a real page ID', () => {
  const snapshot = tool('chrome_devtools_take_snapshot', ['pageId']);
  snapshot.inputSchema.properties = { pageId: { type: 'string' } };
  assert.deepEqual(createSnapshotArguments(snapshot, 'page-1'), { pageId: 'page-1' });
  assert.throws(() => createSnapshotArguments(snapshot, null), /requires a pageId/);
});
