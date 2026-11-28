import test from 'node:test';
import assert from 'node:assert/strict';
import {ArtworkPreloader} from '../apps/web/src/artwork-preload';

test('a stalled background preload cannot hold up the visible question image',{timeout:3000},async()=>{
 let aborted=false;
 const loader=new ArtworkPreloader(async(_url,init)=>new Promise((_resolve,reject)=>{
  init?.signal?.addEventListener('abort',()=>{aborted=true;reject(new DOMException('Aborted','AbortError'));},{once:true});
 }));
 loader.preload('match',1,'token');
 try{
  const result=await Promise.race([
   loader.take(1,'available-key',new AbortController().signal),
   new Promise<'blocked'>(resolve=>setTimeout(()=>resolve('blocked'),1200)),
  ]);
  assert.equal(result,undefined,'A visible question must fall back instead of waiting for the full preload timeout');
  assert.equal(aborted,true,'The stalled transfer must release its connection');
 }finally{loader.cancel();}
});
