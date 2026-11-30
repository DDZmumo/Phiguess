import {test} from 'node:test';
import assert from 'node:assert/strict';

test('tutorial original preloads use the configured static CDN',async()=>{
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'document'),nativeFetch=globalThis.fetch;
 const requests:string[]=[];
 Object.defineProperty(globalThis,'document',{configurable:true,value:{
  querySelector:(selector:string)=>selector.includes('phiguess-static-media-base')?{content:'https://static.phiguess.cn/'}:null,
 }});
 globalThis.fetch=async input=>{
  const url=String(input);
  requests.push(url);
  if(url.startsWith('/tutorial/'))throw new TypeError('Redirect refused');
  return new Response(null,{status:503});
 };
 try{
  const {TutorialRuntime}=await import('../apps/web/src/tutorial-runtime');
  const runtime=new TutorialRuntime(()=>{});
  await runtime.preloadOpeningOriginals();
  assert.deepEqual(requests,['https://static.phiguess.cn/tutorial/ds-original.webp']);
 }finally{
  globalThis.fetch=nativeFetch;
  if(descriptor)Object.defineProperty(globalThis,'document',descriptor);
  else Reflect.deleteProperty(globalThis,'document');
 }
});
