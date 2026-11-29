import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {HttpException} from '@nestjs/common';
import {Db} from '../apps/server/src/db';
import {AuthService,type AuthRequest} from '../apps/server/src/auth';
import {AliasProposalsController} from '../apps/server/src/alias-proposals';
import {LibraryService} from '../apps/server/src/library';
import {CatalogService} from '../apps/server/src/catalog';
import {GamesService} from '../apps/server/src/games';
import {Events} from '../apps/server/src/events';
import {GameOptions} from '../packages/contracts/src';
import {migrate} from '../tools/migrate';

test('community votes, expiry and accepted answers share one durable result',async()=>{
 const admin=new Db(),previous=process.env.DATABASE_URL!,schema='votes_'+randomUUID().replaceAll('-','');
 await admin.query('CREATE SCHEMA '+schema);
 const url=new URL(previous);url.searchParams.set('options','-c search_path='+schema);process.env.DATABASE_URL=url.toString();
 const db=new Db(),auth=new AuthService(db),controller=new AliasProposalsController(db,auth);
 const catalog=new CatalogService(db),games=new GamesService(db,catalog,new Events()),originalNow=Date.now;
 try{
  await migrate(db);
  const song=randomUUID();await db.query('INSERT INTO songs(id,title) VALUES($1,$2)',[song,'Fixture']);
  await db.query("INSERT INTO artworks(id,song_id,version,difficulty,storage_key,mime,bytes) VALUES($1,$2,'v','hd','test.svg','image/svg+xml',1)",[randomUUID(),song]);
  const accounts=await db.query<{id:string}>(`INSERT INTO users(id,name,login_name,password_hash)
    SELECT gen_random_uuid(),'v'||n,'v'||n,'test' FROM generate_series(1,105) n RETURNING id`);
  const users=accounts.rows.map(({id},i)=>({user:{id,name:'v'+i,accountType:'account'},headers:{}} as AuthRequest));
  const submit=async(alias:string,author=0)=>(await controller.submit(users[author]!,{songId:song,alias})).id;
  const vote=(id:string,i:number,choice:number)=>controller.vote(users[i]!,id,{choice});
  const result=async(id:string)=>(await db.query('SELECT status,yes,no FROM alias_proposal_results WHERE id=$1',[id])).rows[0];
  const expire=(id:string)=>db.query("UPDATE alias_proposals SET expires_at=now()-interval '1 second' WHERE id=$1",[id]);
  for(const label of ['傻·逼','Ｆ u.cＫ','滾回·娘胎','博彩·帶單','ＳＥＮＤ．ＮＵＤＥＳ','C.a.s.i.n.o bonus code']){
    await assert.rejects(()=>submit(label),error=>{
      assert(error instanceof HttpException);assert.equal(error.getStatus(),400);
      return (error.getResponse() as {code:string}).code==='BLOCKED_TEXT';
    });
  }
  assert.equal((await controller.access(users[0]!)).quota.remaining,3);
  const id=await submit('新答案');
  await assert.rejects(()=>submit(' 新答案 '),/相同/);
  assert.deepEqual(await result(id),{status:'open',yes:1,no:0});
  await vote(id,0,-1);assert.deepEqual(await result(id),{status:'open',yes:0,no:1});
  await vote(id,0,0);
  await assert.rejects(()=>controller.submit({user:{accountType:'guest'}} as AuthRequest,{songId:song,alias:'Guest'}),/登录/);
  await Promise.all(Array.from({length:9},(_,i)=>vote(id,i+1,1)));
  await Promise.all([vote(id,1,1),vote(id,1,1)]);
  assert.deepEqual(await result(id),{status:'open',yes:9,no:0});
  await vote(id,1,-1);await vote(id,1,0);await vote(id,1,1);
  const opts=GameOptions.parse({difficulty:'hd',rounds:1,healthCapacity:0});
  const old=await games.createSolo(users[1]!.user,opts);
  await vote(id,10,1);assert.equal((await result(id))!.status,'accepted');
  await assert.rejects(()=>vote(id,10,0),/结束/);
  await db.query('UPDATE songs SET aliases=$2 WHERE id=$1',[song,JSON.stringify(['同步别名'])]);
  const row=(await new LibraryService(db).catalog()).songs[0]!;
  assert.deepEqual(row.communityAliases,['新答案']);assert.deepEqual(row.syncedAliases,['同步别名']);
  const fresh=await games.createSolo(users[2]!.user,opts);
  Date.now=()=>Math.max(old.startsAt,fresh.startsAt)+1;
  assert.equal((await games.guess(old.id,users[1]!.user.id,{round:0,answer:'新答案',requestId:randomUUID()})).correct,false);
  assert.equal((await games.guess(fresh.id,users[2]!.user.id,{round:0,answer:'新答案',requestId:randomUUID()})).correct,true);
  const contested=await submit('争议');await vote(contested,1,-1);
  await Promise.all([2,3,4].map(i=>vote(contested,i,1)));
  assert.equal((await result(contested))!.status,'open');await expire(contested);
  assert.equal((await result(contested))!.status,'accepted');
  // 2 yes (author + one voter) / 1 no is 66.67%, which rounds to 67% and passes.
  const rounded=await submit('二比一');await vote(rounded,1,1);await vote(rounded,2,-1);
  assert.deepEqual(await result(rounded),{status:'open',yes:2,no:1});await expire(rounded);
  assert.equal((await result(rounded))!.status,'accepted');
  const equal=await submit('边界',101);
  await vote(equal,101,0);
  // 66 yes / 34 no rounds to 66%, below the 67% threshold.
  for(let i=1;i<=100;i++)await vote(equal,i,i<=34?-1:1);
  await expire(equal);assert.equal((await result(equal))!.status,'expired');await assert.rejects(()=>vote(equal,101,1),/结束/);
  await assert.rejects(()=>submit('新答案',101),/已收录/);
  const attempts=await Promise.allSettled([submit('边界',101),submit('边界',101),submit('另一别名',101)]);
  assert.equal(attempts.filter(a=>a.status==='fulfilled').length,2);

  const author=users[102]!;
  const {quota}=await controller.access(author);
  const midnight=new Date(quota.resetsAt-86_400_000);
  assert.equal(new Date(quota.resetsAt).toISOString().slice(11),'16:00:00.000Z');
  await db.query(`INSERT INTO alias_proposals(song_id,author_id,alias,normalized,spellings,created_at)
    VALUES($1,$2,'旧提案','旧提案','["旧提案"]',$3),($1,$2,'今天已有提案','今天已有提案','["今天已有提案"]',$4)`,
    [song,author.user.id,new Date(midnight.getTime()-1),midnight]);
  assert.equal((await controller.access(author)).quota.remaining,2);
  const otherSongs=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
  await db.query(`INSERT INTO songs(id,title) SELECT id,'Quota fixture '||id FROM unnest($1::uuid[]) id`,[otherSongs]);
  const acrossSongs=await Promise.allSettled(otherSongs.map(songId=>controller.submit(author,{songId,alias:'并发配额测试'})));
  assert.equal(acrossSongs.filter(a=>a.status==='fulfilled').length,2);
  for(const result of acrossSongs){
    if(result.status!=='rejected')continue;
    assert(result.reason instanceof HttpException);
    assert.equal(result.reason.getStatus(),429);
    assert.equal((result.reason.getResponse() as {code:string}).code,'ALIAS_SUBMISSION_LIMIT');
  }
  assert.equal((await controller.access(author)).quota.remaining,0);
  await db.query('UPDATE alias_proposals SET created_at=$2 WHERE author_id=$1',[author.user.id,new Date(midnight.getTime()-1)]);
  assert.equal((await controller.access(author)).quota.remaining,3);
 }finally{Date.now=originalNow;await games.onModuleDestroy();await db.close();process.env.DATABASE_URL=previous;
  await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.close();}
});
