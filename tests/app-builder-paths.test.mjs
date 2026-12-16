import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const build=fileURLToPath(new URL('../active-system/tools/app-builder/build.mjs',import.meta.url));
const run=promisify(execFile);

test('workers and app entries emit the same asset URLs outside the original checkout', async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'app-build-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const data=Buffer.from('browser asset');
  const name='media/'+createHash('sha256').update(data).digest('hex')+'.wav';
  async function compile(label){
    const source=path.join(dir,label,'apps'), output=path.join(dir,label,'desktop');
    const app=path.join(source,'audio-editor'), config=path.join(dir,label,'build.json');
    await mkdir(app,{recursive:true});
    await writeFile(config,JSON.stringify({source,output,apps:['audio-editor']}));
    await writeFile(path.join(app,'app.json'),JSON.stringify({workers:{preview:'work.mjs'}}));
    await writeFile(path.join(app,'work.mjs'),"import url from './sound.wav'; postMessage(url);");
    await writeFile(path.join(app,'index.mjs'),"import url from './sound.wav'; export function mount(){return url}");
    await writeFile(path.join(app,'sound.wav'),data);
    await run(process.execPath,[build,config]);
    const catalog=JSON.parse(await readFile(path.join(output,'apps.json'),'utf8'));
    const [bundle]=catalog.apps,base=path.join(output,'apps',bundle.id,bundle.bundleSHA256);
    assert.deepEqual(await readFile(path.join(base,name)),data);
    let references=0;
    for(const file of Object.keys(bundle.files)){
      if(!file.endsWith('.mjs'))continue;
      const text=await readFile(path.join(base,file),'utf8');
      assert.ok(!text.includes(dir)&&!text.includes(label),'bundle contains a local path');
      assert.ok(!text.includes('__CODI_ASSET_'));
      if(text.includes('new URL(')&&text.includes(name))references++;
    }
    assert.ok(references>0);
    return catalog;
  }
  assert.deepEqual(await compile('first-local-root'), await compile('other-local-root'));
});
