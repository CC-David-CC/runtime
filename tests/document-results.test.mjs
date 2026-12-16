import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCommandRegistry} from '../active-system/assets/desktop/command-registry.mjs';

function fixture(guardDocumentResults = true) {
  const session = {};
  const registry = createCommandRegistry({currentSession:()=>session,currentSubject:()=>'local'});
  const scope = registry.scope({owner:'local',windowId:'1',appId:'editor',isOpen:()=>true,guardDocumentResults});
  let document = new AbortController();
  const bind = () => scope.bindDocument(()=>document.signal);
  const unbind = bind();
  const expectedDocumentToken = scope.documentToken();
  const run = handler => {
    scope.register({id:'action',description:'Process the selected document'},handler);
    return registry.execute({windowId:'1',command:'action',args:{},expectedDocumentToken});
  };
  return {run, unbind, bind, abort:()=>document.abort(), replace:()=>{document=new AbortController();}};
}
for (const transition of ['replace','abort','unbind','bind']) {
  test('guarded result cannot cross document '+transition, async()=>{
    const f = fixture();
    await assert.rejects(f.run(async()=>{
      await Promise.resolve();
      f[transition]();
      return {text:'sensitive'};
    }),error=>error.code==='STALE_DOCUMENT' && !error.committed && !JSON.stringify(error).includes('sensitive'));
  });
}
test('guarded copy exposes only the fact of a committed write across rotation',async()=>{
  const f=fixture();
  assert.deepEqual(await f.run(()=>{f.replace();return {committed:true,path:'sensitive'};}),{committed:true});
});
test('a marker getter cannot opt stale data into publication',async()=>{
  const f=fixture();
  let reads=0;
  await assert.rejects(f.run(()=>{f.replace();return {get committed(){reads++;return true;}};}),{code:'STALE_DOCUMENT'});
  assert.equal(reads,0);
});
test('legacy intentional transitions keep their receipt',async()=>{
  const f=fixture(false);
  const receipt={committed:true,documentToken:'next'};
  assert.equal(await f.run(()=>{f.replace();return receipt;}),receipt);
});
