import assert from 'node:assert/strict';
import { browserManager } from '../server/browserManager.ts';

// Exercise the same launch path used by the MCP server.
const browser = await browserManager.ensureBrowser();
try {
  const page = await browser.newPage();
  await page.setContent('<title>Atlas smoke test</title><button>Ready</button>');
  assert.equal(await page.title(), 'Atlas smoke test');
  await page.getByRole('button', { name: 'Ready' }).click();
  assert.ok((await page.screenshot()).byteLength > 0);
  const sessions = await Promise.all(Array.from({ length: 8 }, () => browserManager.ensureSession('startup-test')));
  assert.ok(sessions.every((session) => session === sessions[0]), 'Concurrent starts must share one session');
  assert.equal(browserManager.getTabs('startup-test').tabs.length, 1, 'Only one initial tab is created');
  assert.equal(browserManager.getTab('startup-test', 'missing-tab'), null);
  const invalid = await browserManager.createTab('startup-test', 'javascript:alert(1)');
  assert.equal(invalid.ok, false, 'A failed initial navigation must be reported');
  console.log('Chromium, concurrent startup and navigation failure checks passed:', browser.version());
} finally {
  await browserManager.shutdown();
}
