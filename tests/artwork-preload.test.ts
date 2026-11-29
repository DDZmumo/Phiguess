import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {Test} from '@nestjs/testing';
import type {INestApplication} from '@nestjs/common';
import {AppModule,configureApp} from '../apps/server/src/app';
import {Db} from '../apps/server/src/db';
import {AuthService} from '../apps/server/src/auth';
import {GamesService} from '../apps/server/src/games';
import {migrate} from '../tools/migrate';
import {GameOptions} from '../packages/contracts/src';
import {ArtworkPreloader,decryptPreloadedArtwork} from '../apps/web/src/artwork-preload';
import {fetchArtwork} from '../apps/web/src/artwork-fetch';

test('encrypted next artwork is reusable only after opening the round',{timeout:30000},async()=>{
  const admin=new Db(),url=process.env.DATABASE_URL!,assetDir=process.env.ASSET_DIR;
  const schema=`preload_${randomUUID().replaceAll('-','')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const isolated=new URL(url);isolated.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=isolated.toString();
  process.env.ASSET_DIR=resolve(process.env.TEST_ROOT!,'preload-assets');
  const db=new Db(),realNow=Date.now;let clock=realNow(),app:INestApplication|undefined;
  Date.now=()=>clock;
  try{
    await migrate(db);await mkdir(process.env.ASSET_DIR,{recursive:true});
    const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path d="M0 0H20V20H0Z"/></svg>';
    for(let i=0;i<2;i++){
      const song=randomUUID(),art=randomUUID(),key=`${art}.svg`;
      await db.query('INSERT INTO songs(id,title) VALUES($1,$2)',[song,`Preload fixture ${i}`]);
      await db.query("INSERT INTO artworks(id,song_id,version,difficulty,storage_key,mime,bytes) VALUES($1,$2,'preload-test','hd',$3,'image/svg+xml',$4)",[art,song,key,Buffer.byteLength(svg)]);
      await writeFile(resolve(process.env.ASSET_DIR,key),svg);
    }
    const module=await Test.createTestingModule({imports:[AppModule]}).compile();
    app=module.createNestApplication({logger:false,bodyParser:false});configureApp(app);await app.listen(0,'127.0.0.1');
    const games=app.get(GamesService),auth=app.get(AuthService),base=await app.getUrl();
    const user=await auth.createGuest('Preload player'),outsider=await auth.createGuest('Preload outsider');
    const m=await games.createSolo(user.user,GameOptions.parse({difficulty:'hd',rounds:2,roundSeconds:30,healthCapacity:0}));
    const path=`/api/matches/${m.id}/rounds/1/preload`,headers={Authorization:`Bearer ${user.token}`};
    assert.equal((await fetch(base+path,{headers})).status,403);
    clock=m.startsAt+1;
    assert.equal((await fetch(base+path)).status,401);
    assert.equal((await fetch(base+path,{headers:{Authorization:`Bearer ${outsider.token}`}})).status,403);
    assert.equal((await fetch(base+path.replace('/1/','/2/'),{headers})).status,403);
    assert.equal((await fetch(base+path.replace('/preload','/image'),{headers})).status,403);
    const response=await fetch(base+path,{headers});assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'application/octet-stream');
    const bytes=new Uint8Array(await response.arrayBuffer());assert.equal(bytes.length,gzipSync(svg).length+28);
    assert(!Buffer.from(bytes).includes(Buffer.from('<svg')));
    assert.deepEqual(new Uint8Array(await(await fetch(base+path,{headers})).arrayBuffer()),bytes);
    assert.equal((await games.snapshot(m.id,user.user.id)).imageKey,undefined);
    await games.skipRound(m.id,user.user.id,0);clock+=3000;await games.tick();
    const next=await games.snapshot(m.id,user.user.id);assert.equal(next.round,1);assert(next.imageKey);
    assert.equal(await(await decryptPreloadedArtwork(bytes,next.imageKey,'image/svg+xml')).text(),svg);
    await assert.rejects(()=>decryptPreloadedArtwork(bytes,Buffer.alloc(32).toString('base64'),'image/svg+xml'));
    const tampered=bytes.slice();tampered[12]=tampered[12]!^1;
    await assert.rejects(()=>decryptPreloadedArtwork(tampered,next.imageKey!,'image/svg+xml'));
    assert.equal((await fetch(base+path,{headers})).status,403);

    let downloads=0,priority:string|undefined;
    const fetcher:typeof fetch=async(_input,init)=>{downloads++;priority=init?.priority;return new Response(bytes,{headers:{'X-Artwork-Mime':'image/svg+xml'}});};
    const loader=new ArtworkPreloader(fetcher);loader.preload(m.id,1,user.token);loader.preload(m.id,1,user.token);
    assert.equal(await loader.take(0,undefined,new AbortController().signal),undefined);
    const blob=await loader.take(1,next.imageKey,new AbortController().signal);assert.equal(await blob!.text(),svg);
    assert.equal(downloads,1);assert.equal(priority,'low');
    let retryDownloads=0;
    const retrying=new ArtworkPreloader(async()=>++retryDownloads===1?new Response('',{status:403}):new Response(bytes,{headers:{'X-Artwork-Mime':'image/svg+xml'}}));
    retrying.preload(m.id,1,user.token);
    await new Promise(resolve=>setTimeout(resolve,0));
    retrying.preload(m.id,1,user.token);
    assert.equal(await (await retrying.take(1,next.imageKey,new AbortController().signal))?.text(),svg,'failed early preload must not suppress a later valid request');
    assert.equal(retryDownloads,2);retrying.cancel();
    const originalFetch=globalThis.fetch;
    globalThis.fetch=function(this:unknown){assert.equal(this,globalThis,'Native fetch needs its browser receiver');return Promise.resolve(new Response(bytes,{headers:{'X-Artwork-Mime':'image/svg+xml'}}));};
    try{
      const nativeLoader=new ArtworkPreloader();nativeLoader.preload(m.id,1,user.token);
      const nativeBlob=await nativeLoader.take(1,next.imageKey,new AbortController().signal);
      assert.equal(await nativeBlob?.text(),svg);nativeLoader.cancel();
    }finally{globalThis.fetch=originalFetch;}
    const failed=new ArtworkPreloader(async()=>new Response('',{status:503}));failed.preload(m.id,1,user.token);
    assert.equal(await failed.take(1,next.imageKey,new AbortController().signal),undefined);
    loader.cancel();failed.cancel();
    const cdn=process.env.PHIGUESS_EZ_CDN,originalCdn=process.env.PHIGUESS_ORIGINAL_CDN_FILE;
    try{
      process.env.PHIGUESS_EZ_CDN='1';
      const originals:string[]=[],signingKey='fictional-test-secret-9ef'.replaceAll('-','');
      for(const {id} of (await db.query('SELECT id FROM songs')).rows){
        const key=randomUUID()+'.webp',original=randomUUID()+'.webp';
        originals.push(original);
        await writeFile(resolve(process.env.ASSET_DIR!,key),'EZ pixels');
        await writeFile(resolve(process.env.ASSET_DIR!,original),'Original pixels');
        await db.query("INSERT INTO artworks(id,song_id,version,difficulty,storage_key,mime,bytes,original_preview_key) VALUES($1,$2,'v','ez',$3,'image/webp',9,$4)",[randomUUID(),id,key,original]);
      }
      const originalFile=resolve(process.env.TEST_ROOT!,'original-cdn-fixture.json');
      await writeFile(originalFile,JSON.stringify({signingKey,keys:originals}));
      process.env.PHIGUESS_ORIGINAL_CDN_FILE=originalFile;
      const ez=await games.createSolo(outsider.user,GameOptions.parse({difficulty:'ez',rounds:2,roundSeconds:30,healthCapacity:0}));
      clock=ez.startsAt+1;
      const options={headers:{Authorization:'Bearer '+outsider.token},redirect:'manual' as const};
      const round=base+'/api/matches/'+ez.id+'/rounds/';
      assert.equal((await fetch(round+'0/image',{headers,redirect:'manual'})).status,403);
      const current=await fetch(round+'0/image',options),pre=await fetch(round+'1/preload',options);
      assert.equal(current.status,200);assert.equal(await current.text(),'EZ pixels');
      assert.equal(pre.status,200);assert.equal(pre.headers.get('X-Artwork-Mime'),'image/webp');
      const resolved={...options,headers:{...options.headers,Accept:'application/json'}};
      async function signedOriginal(response:Response){
        assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
        const {url}=await response.json() as {url:string};
        const parsed=new URL(url),[issued,nonce,uid,signature]=parsed.searchParams.get('auth_key')!.split('-');
        assert.equal(parsed.origin,'https://originals.phiguess.cn');
        assert(originals.includes(parsed.pathname.split('/').pop()!));
        assert.equal(Number(issued),Math.floor(clock/1000));
        assert.equal(signature,createHash('md5').update(`${parsed.pathname}-${issued}-${nonce}-${uid}-${signingKey}`).digest('hex'));
        return url;
      }
      assert.equal((await fetch(round+'0/original',resolved)).status,403);
      assert.equal((await fetch(round+'0/result-original',resolved)).status,404);
      const urls=[];
      for(const [path,asset] of [['0/image','ez'],['1/preload','ez-preload']] as const){
        const response=await fetch(round+path,resolved);
        assert.equal(response.status,200);
        assert.equal(response.headers.get('cache-control'),'private, no-store');
        const delivery=await response.json() as {url:string};
        assert.equal(new URL(delivery.url).origin,'https://cdn.phiguess.cn');
        assert(new URL(delivery.url).pathname.startsWith('/assets/'+asset+'/'));
        urls.push(delivery.url);
      }
      const [cdnUrl,preloadUrl]=urls;
      const transport:typeof fetch=async(input,init)=>{
        if(String(input)!==cdnUrl)return fetch(input,{...init,redirect:'error'});
        assert.equal(new Headers(init?.headers).get('Authorization'),null);
        assert.equal(init?.credentials,'omit');
        return new Response('CDN artwork');
      };
      assert.equal(await (await fetchArtwork(transport,round+'0/image',{headers:options.headers})).text(),'CDN artwork');
      assert.equal((await fetch(round+'1/image',resolved)).status,403);
      assert.equal((await fetch(round+'1/image',options)).status,403);
      const cipher=await readFile(resolve(process.env.GENERATED_ASSET_DIR!,'ez-preload',preloadUrl!.split('/').pop()!));
      assert.deepEqual(Buffer.from(await pre.arrayBuffer()),cipher);
      await games.skipRound(ez.id,outsider.user.id,0);clock+=3000;await games.tick();
      const opened=await games.snapshot(ez.id,outsider.user.id);
      assert.equal(await (await decryptPreloadedArtwork(new Uint8Array(cipher),opened.imageKey!,'image/webp')).text(),'EZ pixels');
      const song=(await db.query('SELECT a.song_id FROM match_rounds r JOIN artworks a ON a.id=r.artwork_id WHERE r.match_id=$1 AND r.round=1',[ez.id])).rows[0]!;
      assert.equal((await games.guess(ez.id,outsider.user.id,{round:1,requestId:randomUUID(),songId:song.song_id})).correct,true);
      const originalUrl=await signedOriginal(await fetch(round+'1/original',resolved));
      assert.equal((await fetch(round+'1/original',{headers:{...headers,Accept:'application/json'}})).status,403);
      const fromCdn:typeof fetch=async(input,init)=>{
        if(String(input)!==originalUrl)return fetch(input,init);
        assert.equal(new Headers(init?.headers).get('Authorization'),null);
        assert.equal(init?.credentials,'omit');
        return new Response('Signed artwork');
      };
      assert.equal(await (await fetchArtwork(fromCdn,round+'1/original',{headers:options.headers})).text(),'Signed artwork');
      await games.interruptMatch(ez.id);
      assert.equal(await (await fetch(round+'0/result-image?view=question',options)).text(),'EZ pixels');
      assert.deepEqual(await (await fetch(round+'0/result-image?view=question',resolved)).json(),{url:cdnUrl});
      assert.equal(await (await fetch(round+'0/result-original',options)).text(),'Original pixels');
      await signedOriginal(await fetch(round+'0/result-original',resolved));
      assert.equal(await signedOriginal(await fetch(round+'1/result-image',resolved)),originalUrl);
      assert.equal((await fetch(round+'0/result-original',{headers:{...headers,Accept:'application/json'}})).status,404);
    }finally{
      if(cdn===undefined)delete process.env.PHIGUESS_EZ_CDN;else process.env.PHIGUESS_EZ_CDN=cdn;
      if(originalCdn===undefined)delete process.env.PHIGUESS_ORIGINAL_CDN_FILE;else process.env.PHIGUESS_ORIGINAL_CDN_FILE=originalCdn;
    }
  }finally{
    Date.now=realNow;if(app)await app.close();await db.close();process.env.DATABASE_URL=url;
    if(assetDir===undefined)delete process.env.ASSET_DIR;else process.env.ASSET_DIR=assetDir;
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.close();
  }
});
