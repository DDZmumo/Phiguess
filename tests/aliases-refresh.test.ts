import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {Db} from '../apps/server/src/db';
import {AuthService} from '../apps/server/src/auth';
import {CatalogService} from '../apps/server/src/catalog';
import {GamesService} from '../apps/server/src/games';
import {Events} from '../apps/server/src/events';
import {LibraryService} from '../apps/server/src/library';
import {GameOptions,RoomOptions} from '../packages/contracts/src';
import {applyAliasSnapshot,refreshAliases,type AliasSnapshot} from '../tools/sync-aliases';
import {migrate} from '../tools/migrate';

test('automatic aliases publish without restarting or changing existing games',{timeout:60000},async t=>{
 const admin=new Db(),oldUrl=process.env.DATABASE_URL!,oldGenerated=process.env.GENERATED_ASSET_DIR!,schema='alias_refresh_'+randomUUID().replaceAll('-','');
 await admin.query('CREATE SCHEMA "'+schema+'"');
 const url=new URL(oldUrl);url.searchParams.set('options','-c search_path='+schema);process.env.DATABASE_URL=url.toString();
 const root=resolve(process.env.TEST_ROOT!,'alias-refresh'),stateRoot=resolve(root,'library'),overrides=resolve(root,'overrides.json');
 process.env.GENERATED_ASSET_DIR=resolve(root,'generated');await mkdir(root,{recursive:true});await writeFile(overrides,'{}');
 const db=new Db(),song=randomUUID(),other=randomUUID(),metadata=[{songId:song,providerId:'provider',title:'Alias fixture'}],options={stateRoot,localOverridesPath:overrides};
 const old:AliasSnapshot={raw:'provider:\n  - old answer\n',commit:'1'.repeat(40),sourceUpdatedAt:'2026-11-10T00:00:00Z'};
 const latest:AliasSnapshot={raw:'provider:\n  - new answer\n  - 时光机\n  - 銀河\n',commit:'2'.repeat(40),sourceUpdatedAt:'2026-11-11T00:00:00Z'};
 const latestAliases=['new answer','时光机','銀河','時光機','银河'];
 const aliases=async()=> (await db.query('SELECT aliases FROM songs WHERE id=$1',[song])).rows[0]!.aliases;
 const state=()=>readFile(resolve(stateRoot,'aliases-state.json'),'utf8');
 const upstream=(raw:string,date=latest.sourceUpdatedAt,validChecksum=true)=>async(input:Parameters<typeof fetch>[0])=>{
  const address=String(input);
  if(address.includes('/commits?'))return Response.json([{sha:latest.commit,commit:{committer:{date}}}]);
  if(address.includes('/contents/')){const bytes=Buffer.from(raw);return Response.json({encoding:'base64',size:bytes.length,content:bytes.toString('base64'),sha:validChecksum?createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'):'0'.repeat(40)});}
  return Response.json({default_branch:'main'});
 };
 try{
  await migrate(db);
  await db.query('INSERT INTO songs(id,title,aliases) VALUES($1,$2,$3),($4,$5,$6)',[song,'Alias fixture',JSON.stringify(['old answer']),other,'Other fixture',JSON.stringify(['other old'])]);
  for(const difficulty of ['hd','in'])await db.query('INSERT INTO artworks(id,song_id,version,difficulty,storage_key,mime,bytes) VALUES($1,$2,$3,$4,$5,$6,1)',[randomUUID(),song,'alias-fixture',difficulty,randomUUID()+'.svg','image/svg+xml']);
  await t.test('old solo games, infinite room cycles and new games use their own alias snapshots',async()=>{
   await applyAliasSnapshot(db,old,metadata,options);
   const auth=new AuthService(db),catalog=new CatalogService(db),games=new GamesService(db,catalog,new Events()),library=new LibraryService(db),realNow=Date.now;
   let clock=realNow();Date.now=()=>clock;
   try{
    const users=await Promise.all(Array.from({length:6},(_,i)=>auth.createGuest('Alias player '+i)));
    const soloOptions=GameOptions.parse({difficulty:'hd',rounds:1,healthCapacity:0}),roomOptions=RoomOptions.parse({difficulty:'in',rounds:0,matchSeconds:120});
    const solo=await games.createSolo(users[0]!.user,soloOptions),room=await games.createRoom([users[1]!.user,users[2]!.user],roomOptions);
    await applyAliasSnapshot(db,latest,metadata,options);
    const freshSolo=await games.createSolo(users[3]!.user,soloOptions),freshRoom=await games.createRoom([users[4]!.user,users[5]!.user],roomOptions);
    clock=Math.max(solo.startsAt,room.startsAt,freshSolo.startsAt,freshRoom.startsAt)+1;
    const guess=(id:string,user:number,round:number,answer:string)=>games.guess(id,users[user]!.user.id,{round,answer,requestId:randomUUID()});
    assert.equal((await guess(solo.id,0,0,'時光機')).correct,false);
    assert.equal((await guess(solo.id,0,0,'old answer')).correct,true);
    assert.equal((await guess(freshSolo.id,3,0,'old answer')).correct,false);
    assert.equal((await guess(freshSolo.id,3,0,'時光機')).correct,true);
    assert.equal((await guess(room.id,1,0,'new answer')).correct,false);
    assert.equal((await guess(room.id,1,0,'old answer')).correct,true);
    clock+=4000;const next=await games.snapshot(room.id,users[1]!.user.id);assert.equal(next.round,1);clock=Math.max(clock,next.startsAt+1);
    assert.equal((await guess(room.id,1,1,'時光機')).correct,false);
    assert.equal((await guess(room.id,1,1,'old answer')).correct,true);
    assert.equal((await guess(freshRoom.id,4,0,'old answer')).correct,false);
    assert.equal((await guess(freshRoom.id,4,0,'银河')).correct,true);
    for(const query of ['時光','银河'])assert.deepEqual((await catalog.search(query)).map(row=>row.id),[song]);
    const current=await library.catalog(),entry=current.songs.find(s=>s.id===song);
    assert.deepEqual(entry?.aliases,['new answer','时光机','银河']);
    assert.deepEqual(entry?.searchAliases,['銀河','時光機']);
    assert.equal(current.updatedAt,latest.sourceUpdatedAt.replace('Z','.000Z'));
   }finally{Date.now=realNow;await games.onModuleDestroy();}
  });
  await t.test('dry runs do not publish and identical revisions do not rewrite state',async()=>{
   await applyAliasSnapshot(db,old,metadata,options);const before=await state();
   const preview=await applyAliasSnapshot(db,latest,metadata,{...options,dryRun:true});assert.equal(preview.dryRun,true);assert.equal(preview.changed,1);
   assert.deepEqual(await aliases(),['Alias fixture','old answer']);assert.equal(await state(),before);
   const unchanged=await applyAliasSnapshot(db,old,metadata,options);assert.equal(unchanged.unchanged,true);assert.equal(unchanged.changed,0);assert.equal(await state(),before);
   await writeFile(overrides,JSON.stringify({provider:['private local nickname']}));
   const changed=await applyAliasSnapshot(db,old,metadata,options);assert.equal(changed.changed,1);assert((await aliases()).includes('private local nickname'));
   await writeFile(overrides,'{}');
  });
  await t.test('invalid later overrides and filesystem failures leave the old aliases intact',async()=>{
   await applyAliasSnapshot(db,old,metadata,options);const before=await state();
   await writeFile(overrides,JSON.stringify({other:{bad:true}}));
   await assert.rejects(applyAliasSnapshot(db,latest,[...metadata,{songId:other,providerId:'other',title:'Other fixture'}],options),/Invalid local/);
   await writeFile(overrides,'{}');
   const blocked=resolve(root,'blocked');await writeFile(blocked,'not a directory');
   await assert.rejects(applyAliasSnapshot(db,latest,metadata,{...options,snapshotRoot:blocked}));
   await assert.rejects(applyAliasSnapshot(db,{...latest,raw:'{}'},metadata,options),/Empty alias/);
   assert.deepEqual(await aliases(),['Alias fixture','old answer']);assert.equal(await state(),before);
  });
  await t.test('a transaction failure after publishing restores the old state file and rows',async()=>{
   await applyAliasSnapshot(db,old,metadata,options);const before=await state();
   const failing={transaction:<T>(fn:Parameters<Db['transaction']>[0])=>db.transaction(async sql=>{await fn(sql);throw new Error('simulated commit failure');})} as unknown as Db;
   await assert.rejects(applyAliasSnapshot(failing,latest,metadata,options),/simulated commit failure/);
   assert.deepEqual(await aliases(),['Alias fixture','old answer']);assert.equal(await state(),before);
  });
  await t.test('online sync verifies the blob and rejects outages, stale revisions and suspicious shrinkage',async()=>{
   await applyAliasSnapshot(db,old,metadata,options);const before=await state(),online={...options,metadata,baselineRaw:old.raw};
   await assert.rejects(refreshAliases(db,{...online,fetcher:async()=>new Response('outage',{status:503})}),/503/);
   await assert.rejects(refreshAliases(db,{...online,fetcher:upstream(latest.raw,latest.sourceUpdatedAt,false)}),/checksum/);
   await assert.rejects(refreshAliases(db,{...online,fetcher:upstream(latest.raw,'2026-11-09T00:00:00Z')}),/older/);
   await assert.rejects(refreshAliases(db,{...online,baselineRaw:'provider:\n  - old\nextra1:\n  - x\nextra2:\n  - y\n',fetcher:upstream(latest.raw)}),/shrank/);
   assert.deepEqual(await aliases(),['Alias fixture','old answer']);assert.equal(await state(),before);
   const result=await refreshAliases(db,{...online,fetcher:upstream(latest.raw)});assert.equal(result.commit,latest.commit);assert.deepEqual(await aliases(),['Alias fixture',...latestAliases]);
  });
 }finally{
  await db.close();process.env.DATABASE_URL=oldUrl;process.env.GENERATED_ASSET_DIR=oldGenerated;
  await admin.query('DROP SCHEMA "'+schema+'" CASCADE');await admin.close();
 }
});
