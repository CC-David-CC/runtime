import assert from 'node:assert/strict';
import test from 'node:test';
import {createCommandRegistry} from '../active-system/assets/desktop/command-registry.mjs';

function fixture(handler){
  const session={};
  const registry=createCommandRegistry({currentSubject:()=>'member',currentSession:()=>session});
  const owner=registry.scope({appId:'weather',windowId:'1',owner:'member',isOpen:()=>true});
  owner.register({id:'forecast',description:'Weather forecast'},handler);
  return (signal,args={city:'Test'})=>registry.execute({windowId:'1',command:'forecast',args,signal});
}

test('only genuine live signals reach handlers, including after argument serialization',async()=>{
  let calls=0;
  const run=fixture(()=>++calls);
  await assert.rejects(run({aborted:false}),TypeError);
  await assert.rejects(run(AbortSignal.abort()),{name:'AbortError'});
  const controller=new AbortController();
  await assert.rejects(run(controller.signal,{toJSON(){controller.abort();return {};}}),{name:'AbortError'});
  assert.equal(calls,0);
});

test('cancellation reaches the running handler but never returns the result',async()=>{
  const controller=new AbortController();
  const run=fixture(async(args,{signal})=>{
    assert.equal(signal,controller.signal);
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    return {committed:true,private:'hidden'};
  });
  const pending=run(controller.signal);
  controller.abort();
  await assert.rejects(pending,error=>error.name==='AbortError' && error.committed===true && !('private' in error));
});
