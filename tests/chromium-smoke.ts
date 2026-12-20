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
  console.log('Chromium launch, page interaction and screenshot passed:', browser.version());
} finally {
  await browser.close();
}
