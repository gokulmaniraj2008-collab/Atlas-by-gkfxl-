import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.NODE_ENV = 'production';
const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-desktop-test-'));
process.env.ATLAS_DATA_DIR = testDataDir;
delete process.env.ATLAS_MCP_TOKEN;

const { startServer, stopServer } = await import('../server.ts');
const server = await startServer({
  port: 0,
  host: '127.0.0.1',
  webRoot: path.resolve('dist'),
});
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
const origin = `http://127.0.0.1:${address.port}`;

test('desktop backend binds locally, reports truthful state, and requires MCP auth', async (context) => {
  context.after(async () => {
    await stopServer(server);
    fs.rmSync(testDataDir, { recursive: true, force: true });
  });

  assert.equal(address.address, '127.0.0.1');
  const shellResponse = await fetch(origin);
  const csp = shellResponse.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);

  const providerResponse = await fetch(`${origin}/api/browser/provider`);
  assert.equal(providerResponse.status, 200);
  const provider = await providerResponse.json() as {
    provider: { selectedProvider: string; state: string; browserProcessRunning: boolean | null };
  };
  assert.equal(provider.provider.selectedProvider, 'atlas-managed');
  assert.equal(provider.provider.state, 'disconnected');
  assert.equal(provider.provider.browserProcessRunning, false);

  const remoteMcp = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(remoteMcp.status, 503);

  // Legacy helper endpoints must not bypass the same-origin protection just
  // because their path begins with /api/mcp.
  const localTools = await fetch(`${origin}/api/mcp/tools`);
  assert.equal(localTools.status, 200);
  const crossOriginTools = await fetch(`${origin}/api/mcp/tools`, {
    headers: { Origin: 'https://attacker.example' },
  });
  assert.equal(crossOriginTools.status, 403);

  const crossOriginCall = await fetch(`${origin}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' },
    body: JSON.stringify({ name: 'browser_get_state', arguments: { sessionId: 'default' } }),
  });
  assert.equal(crossOriginCall.status, 403);
});
