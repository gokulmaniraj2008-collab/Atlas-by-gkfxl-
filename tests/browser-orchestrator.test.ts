import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserOrchestrator } from '../server/browserOrchestrator.ts';
import { StaticBrowserProviderRegistry } from '../server/providerRegistry.ts';
import type { BrowserPrincipal, BrowserProvider, ProviderCapabilities } from '../shared/provider-contract.ts';

const principal: BrowserPrincipal = { userId: 'test-user', requestId: 'request-1' };
function fake(id: 'local' | 'cloud', online = true): BrowserProvider {
  const capabilities: ProviderCapabilities = { tabs:true,screenshots:true,pageInspection:true,accessibilitySnapshot:false,uploads:false,downloads:false,persistentProfile:false,remoteExecution:id==='cloud',maxUploadBytes:0 };
  return {
    id,
    async capabilities() { if(!online) throw new Error('offline'); return capabilities; },
    async createSession() { return {ok:true,verified:true,result:{sessionId:'s-1',provider:id,createdAt:'2026-01-01T00:00:00.000Z',expiresAt:null}}; },
    async closeSession() { return {ok:true,verified:true,result:{closed:true}}; },
    async listTabs() { return {ok:true,verified:true,result:{tabs:[],activeTabId:null}}; },
    async navigate() { return {ok:true,verified:true,result:{url:'https://example.com',title:'Example'}}; },
    async observe() { return {ok:true,verified:true,result:{url:'https://example.com',title:'Example',textExcerpt:'',observedAt:'2026-01-01T00:00:00.000Z'}}; },
    async execute() { return {ok:true,verified:true,result:{done:true}}; },
  };
}

test('desktop orchestrator honors explicit provider selection', async () => {
  const orchestrator = new BrowserOrchestrator(new StaticBrowserProviderRegistry([fake('local'),fake('cloud')]), 'local');
  assert.equal((await orchestrator.createSession(principal)).result?.provider, 'local');
  assert.equal((await orchestrator.createSession(principal, {}, 'cloud')).result?.provider, 'cloud');
});

test('desktop orchestrator fails closed when selected provider is absent or offline', async () => {
  const orchestrator = new BrowserOrchestrator(new StaticBrowserProviderRegistry([fake('local'),fake('cloud',false)]), 'cloud');
  assert.equal((await orchestrator.createSession(principal)).error?.code, 'PROVIDER_CREATE_FAILED');
  assert.equal((await orchestrator.createSession(principal, {}, 'cloud')).error?.code, 'PROVIDER_CREATE_FAILED');
});

test('desktop orchestrator rejects non-http start URLs', async () => {
  const orchestrator = new BrowserOrchestrator(new StaticBrowserProviderRegistry([fake('local')]), 'local');
  assert.equal((await orchestrator.createSession(principal,{startUrl:'file:///etc/passwd'})).error?.code, 'INVALID_START_URL');
});

test('orchestrator binds each session to its provider and owner', async () => {
  const orchestrator = new BrowserOrchestrator(new StaticBrowserProviderRegistry([provider('local'), provider('cloud')]), 'cloud');
  const created = await orchestrator.createSession(principal, {}, 'cloud');
  assert.equal(created.result?.sessionId, 'session-cloud');
  const wrongProvider = await orchestrator.execute(principal, 'session-cloud', { name: 'state', args: {} }, 'local');
  assert.equal(wrongProvider.error?.code, 'SESSION_PROVIDER_MISMATCH');
  const wrongOwner = await orchestrator.execute({ userId: 'other-user', requestId: 'req-2' }, 'session-cloud', { name: 'state', args: {} });
  assert.equal(wrongOwner.error?.code, 'SESSION_PROVIDER_MISMATCH');
  const wrongClose = await orchestrator.closeSession(principal, 'session-cloud', 'local');
  assert.equal(wrongClose.error?.code, 'SESSION_PROVIDER_MISMATCH');
  const closed = await orchestrator.closeSession(principal, 'session-cloud');
  assert.equal(closed.ok, true);
});
