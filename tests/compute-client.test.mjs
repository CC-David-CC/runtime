import test from 'node:test';
import assert from 'node:assert/strict';
import {computePriceText,createComputeClient} from '../active-system/assets/desktop/compute-client.mjs';

function setup(kind) {
  const entries = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {configurable:true, value:{
    getItem:key=>entries.get(key) ?? null,
    setItem:(key,value)=>entries.set(key,value),
    removeItem:key=>entries.delete(key)
  }});
  const calls = [];
  let rejectNext;
  let owner = 'first', missing = false;
  const storage = {
    signedInSubject:() => owner,
    accountFileContext:async () => ({
      owner,valid:()=>true,
      files:{async request(op, args) {
        calls.push({op, args});
        if (rejectNext) {
          const handler = rejectNext;
          rejectNext = null;
          await Promise.resolve();
          handler();
        }
        if (op === 'compute-price') return {canSubmit:false,price:'40',available:'200'};
        if (op.endsWith('-render')) throw Error('Lost reply');
        assert.equal(op, 'compute-status');
        if (missing) throw Object.assign(Error('Unknown job'),{status:404});
        return {state:'done', payment:'paid'};
      }}
    })
  };
  return {calls,entries,
    open:()=>createComputeClient(storage,kind,new AbortController().signal),
    switchUser:()=>{owner='second';},
    switchBack:()=>{owner='first';},
    onNext:fn=>{rejectNext=fn;},forget:()=>{missing=true;},
    restore:()=>{if(previous) Object.defineProperty(globalThis,'sessionStorage',previous); else delete globalThis.sessionStorage;}
  };
}
for (const kind of ['llm','image']) {
  const op = kind === 'llm' ? 'text-render' : 'image-render';
  test(kind+' checks a lost reply without submitting again, even when paused', async t=>{
    const f=setup(kind); t.after(f.restore);
    const client=f.open();
    await assert.rejects(client.submit({prompt:'sample'}),/Lost reply/);
    const id=client.pending();
    assert.ok(id);
    assert.deepEqual([...f.entries.values()], [id]);
    assert.equal((await client.quote()).canSubmit,false);
    assert.equal((await client.resume()).state,'done');
    assert.deepEqual(f.calls.map(c=>c.op),[op,'compute-price','compute-status']);
    assert.deepEqual(f.calls[2].args,{resource:'compute',job:id});
    assert.equal(f.entries.size,0);
    await assert.rejects(client.resume(), /no pending/i);
    assert.equal(f.calls.length,3);
  });
  test(kind+' reopens a request, clears a missing ID in both views and waits for explicit generation',async t=>{
    const f=setup(kind); t.after(f.restore);
    const client=f.open();
    await assert.rejects(client.submit({prompt:'sample'}),/Lost reply/);
    const other=f.open();
    assert.equal(other.pending(),client.pending());
    f.forget();
    await assert.rejects(other.resume(),/Ledger/);
    assert.ok(!client.pending() && !other.pending());
    await assert.rejects(client.resume(),/no pending/i);
    assert.deepEqual(f.calls.map(c=>c.op),[op,'compute-status']);
  });
  test(kind+' refuses a second submission while pending or a status check after a session change', async t=>{
    const f=setup(kind); t.after(f.restore);
    const client=f.open();
    await assert.rejects(client.submit({prompt:'sample'}),/Lost reply/);
    await assert.rejects(client.submit({prompt:'changed'}),/pending/i);
    f.switchUser();
    await assert.rejects(client.resume(),/sign in/i);
    assert.ok(!f.open().pending());
    assert.equal(f.entries.size,1);
    assert.deepEqual(f.calls.map(c=>c.op),[op]);
  });
}
test('a paused quote identifies the server and keeps the request price visible', () => {
  assert.match(computePriceText({canSubmit:false,price:'40'}), /server.*paused.*40 CC/i);
});
for (const status of [404,429,503]) {
  test('a late '+status+' cannot clear or expose the prior owner’s request', async t=>{
    const f=setup('llm'); t.after(f.restore);
    const client=f.open();
    if (status !== 429) await assert.rejects(client.submit({prompt:'demo'}),/Lost reply/);
    f.onNext(()=>{
      f.switchUser();
      throw Object.assign(Error('Previous user detail'),{status});
    });
    await assert.rejects(status===429 ? client.submit({prompt:'demo'}) : client.resume(),/sign in/i);
    assert.ok(!client.pending());
    assert.ok(!f.open().pending());
    assert.equal(f.entries.size,1);
    f.switchBack();
    assert.equal((await f.open().resume()).state,'done');
    assert.equal(f.entries.size,0);
    assert.equal(f.calls.filter(c=>c.op==='text-render').length,1);
  });
}
