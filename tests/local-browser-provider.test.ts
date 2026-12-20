import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalBrowserProvider } from '../server/localBrowserProvider.ts';

function createFakeManager() {
  const sessions = new Map<string, { tabs: Array<{ id: string; url: string; title: string; isLoading: boolean }>; activeTabId: string | null }>();
  return {
    sessions,
    async ensureSession(id: string) { sessions.set(id, { tabs: [{ id: 'tab-1', url: 'atlas://newtab', title: 'New Tab', isLoading: false }], activeTabId: 'tab-1' }); },
    async navigate(id: string, _tab: string | undefined, url: string) { const s=sessions.get(id); if(!s) return {ok:false,error:{code:'NO_SESSION',message:'missing'}}; s.tabs[0].url=url; return {ok:true,verified:true,data:{url,title:'Test page'}}; },
    async closeSession(id: string) { const existed=sessions.delete(id); return {ok:true,verified:true,data:{closed:existed}}; },
    getTabs(id: string) { const s=sessions.get(id); return s ? s : {tabs:[],activeTabId:null}; },
    async observePage(id: string) { const s=sessions.get(id); return {url:s?.tabs[0]?.url||'atlas://newtab',title:'Test page',textExcerpt:'test content'}; },
    async goBack() { return {ok:true,verified:true,data:{url:'https://previous.example'}}; },
  };
}
const principalA={userId:'desktop-user-a',requestId:'test-a'};
const principalB={userId:'desktop-user-b',requestId:'test-b'};

test('local provider creates an owned session and blocks another principal', async () => {
  const manager=createFakeManager();
  const provider=new LocalBrowserProvider(manager as any);
  const created=await provider.createSession(principalA,{startUrl:'https://example.com'});
  assert.equal(created.ok,true);
  const sessionId=created.result!.sessionId;
  assert.equal(created.result!.provider,'local');
  assert.equal((await provider.listTabs(principalA,sessionId)).ok,true);
  const denied=await provider.listTabs(principalB,sessionId);
  assert.equal(denied.ok,false);
  assert.equal(denied.error?.code,'SESSION_ACCESS_DENIED');
  const closed=await provider.closeSession(principalA,sessionId);
  assert.equal(closed.ok,true);
  assert.equal((await provider.listTabs(principalA,sessionId)).ok,false);
});

test('local provider maps navigation, observation and supported actions', async () => {
  const manager=createFakeManager();
  const provider=new LocalBrowserProvider(manager as any);
  const created=await provider.createSession(principalA);
  const sessionId=created.result!.sessionId;
  assert.equal((await provider.navigate(principalA,sessionId,undefined,'https://example.org')).result?.url,'https://example.org');
  assert.equal((await provider.observe(principalA,sessionId)).result?.textExcerpt,'test content');
  const back=await provider.execute(principalA,sessionId,undefined,{name:'back',args:{}});
  assert.equal(back.ok,true);
  const unsupported=await provider.execute(principalA,sessionId,undefined,{name:'delete_everything',args:{}});
  assert.equal(unsupported.ok,false);
  assert.equal(unsupported.error?.code,'UNSUPPORTED_ACTION');
});

test('AI agent can claim its already-open desktop session for provider-routed actions', async () => {
  const manager=createFakeManager();
  const provider=new LocalBrowserProvider(manager as any);
  await manager.ensureSession('default');
  await provider.claimExistingSession(principalA,'default');
  assert.equal(provider.ownsSession(principalA,'default'),true);
  assert.equal(provider.ownsSession(principalB,'default'),false);
  const action=await provider.execute(principalA,'default',undefined,{name:'back',args:{}});
  assert.equal(action.ok,true);
});
