import test from 'node:test';
import assert from 'node:assert/strict';
import { selectProvider, StaticBrowserProviderRegistry } from '../server/providerRegistry.ts';
import type { BrowserPrincipal, BrowserProvider, ProviderCapabilities } from '../shared/provider-contract.ts';

const principal: BrowserPrincipal = { userId: 'test-user', requestId: 'provider-selection-test' };
function fakeProvider(id: 'local' | 'cloud', online = true): BrowserProvider {
  const capabilities: ProviderCapabilities = {
    tabs: true, screenshots: true, pageInspection: true,
    accessibilitySnapshot: false, uploads: false, downloads: false,
    persistentProfile: false, remoteExecution: id === 'cloud', maxUploadBytes: 0,
  };
  return {
    id,
    async capabilities() {
      if (!online) throw new Error('provider unavailable');
      return capabilities;
    },
    async createSession() { throw new Error('not used'); },
    async closeSession() { throw new Error('not used'); },
    async listTabs() { throw new Error('not used'); },
    async navigate() { throw new Error('not used'); },
    async observe() { throw new Error('not used'); },
    async execute() { throw new Error('not used'); },
  };
}

test('provider selection honours explicit preference without silent fallback', async () => {
  const local = fakeProvider('local');
  const cloud = fakeProvider('cloud');
  const registry = new StaticBrowserProviderRegistry([local, cloud]);
  assert.equal(await selectProvider(registry, principal, 'local'), local);
  assert.equal(await selectProvider(registry, principal, 'cloud'), cloud);
});

test('provider selection refuses unavailable preferred provider instead of changing execution location', async () => {
  const local = fakeProvider('local');
  const cloud = fakeProvider('cloud', false);
  const registry = new StaticBrowserProviderRegistry([local, cloud]);
  assert.equal(await selectProvider(registry, principal, 'cloud'), undefined);
});

test('registry excludes providers whose capability checks fail', async () => {
  const registry = new StaticBrowserProviderRegistry([fakeProvider('local'), fakeProvider('cloud', false)]);
  assert.deepEqual(await registry.available(principal), ['local']);
});
