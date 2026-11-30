import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Artwork} from '../apps/server/src/catalog';
import type {Db} from '../apps/server/src/db';
import {ARTWORK_GENERATOR_VERSION,ARTWORK_PRIORITY,type ArtworkJob} from '../apps/server/src/artwork-worker';
import {GeneratedArtworks} from '../apps/server/src/generated-artworks';

test('a question keeps its priority boost while the recipe or worker is pending',async()=>{
 const originalUrl=process.env.DATABASE_URL;
 process.env.DATABASE_URL??='postgres://test:test@127.0.0.1/test';
 const recipe={id:'queued-asset',match_id:'match',round:3,source_artwork_id:'original',difficulty:'at',seed:1,
  algorithm:ARTWORK_GENERATOR_VERSION,images:{},source_key:'01234567-89ab-4cde-8f01-23456789abcd.webp'};
 let openRecipe!:()=>void,entered!:()=>void,cancelJob!:(error:Error)=>void;
 const recipeGate=new Promise<void>(resolve=>openRecipe=resolve),workerEntered=new Promise<void>(resolve=>entered=resolve);
 const started:number[]=[],promoted:{id:string;priority:number}[]=[];
 const fakeWorker={run(_job:ArtworkJob,priority:number){started.push(priority);entered();return new Promise<never>((_resolve,reject)=>cancelJob=reject);},
  promote(id:string,priority:number){promoted.push({id,priority});},async close(){cancelJob?.(new Error('fixture complete'));}};
 const generator=new GeneratedArtworks({async query(sql:string){if(sql.startsWith('INSERT'))await recipeGate;return {rows:[recipe]};}} as unknown as Db);
 (generator as unknown as {worker:typeof fakeWorker}).worker=fakeWorker;
 try{
  const pending=generator.prepare('match',3,{difficulty:'at',source_artwork_id:'original'} as Artwork,ARTWORK_PRIORITY.reserve);
  const done=assert.rejects(pending,/fixture complete/);
  generator.promote('match',3,ARTWORK_PRIORITY.next);
  openRecipe();await workerEntered;
  assert.deepEqual(started,[ARTWORK_PRIORITY.next]);
  generator.promote('match',3,ARTWORK_PRIORITY.visible);
  generator.promote('match',3,ARTWORK_PRIORITY.reserve);
  assert.deepEqual(promoted,[{id:recipe.id,priority:ARTWORK_PRIORITY.visible}]);
  cancelJob(new Error('fixture complete'));await done;
 }finally{
  openRecipe();await generator.onModuleDestroy();
  if(originalUrl===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=originalUrl;
 }
});
