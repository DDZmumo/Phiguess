import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {Db} from '../apps/server/src/db';
import {AuthService} from '../apps/server/src/auth';
import {startAdmin} from '../apps/server/src/admin/main';
import {migrate} from '../tools/migrate';

async function port(){
 const server=createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const address=server.address() as {port:number};await new Promise<void>(r=>server.close(()=>r()));return address.port;
}
test('admin access, lifecycle, interruption and community moderation',{timeout:90000},async()=>{
 const owner=new Db(),schema='admin_'+randomUUID().replaceAll('-',''),original={...process.env};
 await owner.query('CREATE SCHEMA '+schema);
 const url=new URL(process.env.DATABASE_URL!);url.searchParams.set('options','-c search_path='+schema);
 const apiPort=await port(),adminPort=await port(),origin='http://127.0.0.1:'+adminPort,game='http://127.0.0.1:'+apiPort+'/api/';
 const password=randomUUID();
 Object.assign(process.env,{PORT:String(apiPort),PHIGUESS_ADMIN_PORT:String(adminPort),PUBLIC_ORIGIN:origin,PHIGUESS_ADMIN_ORIGIN:origin,
  PHIGUESS_ADMIN_PASSWORD:password,PHIGUESS_ADMIN_USER:'admin',DATABASE_URL:url.toString(),GENERATED_ASSET_DIR:resolve(process.env.TEST_ROOT!,'admin-generated')});
 delete process.env.PHIGUESS_ADMIN_PASSWORD_FILE;
 const db=new Db();let close:(()=>Promise<void>)|undefined,cookie='';
 async function request(url:string,body?:object,headers:Record<string,string>={}){
  const r=await fetch(url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined});
  if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie')!.split(';')[0]!;
  return {status:r.status,body:await r.json() as any};
 }
 const admin=(path:string,body?:object)=>request(origin+'/admin/api/'+path,body,{Origin:origin,'X-Phiguess-Admin':'1',Cookie:cookie});
 const play=(path:string,token:string,body?:object)=>request(game+path,body,{Authorization:'Bearer '+token});
 async function ok(p:ReturnType<typeof request>){const r=await p;assert(r.status<300,JSON.stringify(r));return r.body;}
 try{
  await migrate(db);
  const moderator=await new AuthService(db).login('linked-player',randomUUID());
  const linkedAccounts=resolve(process.env.TEST_ROOT!,'linked-admins.json');
  await writeFile(linkedAccounts,JSON.stringify([{name:'linked-admin',salt:'a'.repeat(32),hash:'b'.repeat(64),playerId:moderator.user.id}]));
  process.env.PHIGUESS_ADMIN_ACCOUNTS_FILE=linkedAccounts;
  close=await startAdmin();
  assert.equal((await admin('status')).status,401);
  assert.equal((await admin('login',{name:'admin',password:'invalid'})).status,401);
  await ok(admin('login',{name:'admin',password}));
  assert.equal((await request(origin+'/admin/api/mode',{mode:'stopped'},{Origin:'https://other.test',Cookie:cookie})).status,403);
  const song=randomUUID();await db.query('INSERT INTO songs(id,title,aliases) VALUES($1,$2,$3)',[song,'Admin fixture','["upstream"]']);
  await db.query("INSERT INTO artworks(id,song_id,version,difficulty,storage_key,mime,bytes) VALUES($1,$2,'v','hd','admin.svg','image/svg+xml',1)",[randomUUID(),song]);
  const users=[];for(let i=0;i<3;i++)users.push(await ok(request(game+'auth/login',{name:'admin-test-'+i,password:randomUUID()})));
  const [a,b,c]=users.map(u=>u.token as string) as [string,string,string];
  const options={difficulty:'hd',rounds:1,roundSeconds:90,healthCapacity:0};
  const solo=await ok(play('matches/practice',a,options)),room=await ok(play('rooms',b,options));
  await ok(play('rooms/'+room.code+'/join',c,{}));
  for(const token of [b,c])await ok(play('rooms/'+room.code+'/ready',token,{ready:true}));
  const multiplayer=await ok(play('rooms/'+room.code+'/start',b,{}));
  const before=await ok(admin('status'));assert.equal(before.matches.length,2);assert(before.host.totalMemory>0);
  // Each player exposes the UUID, avatar field and the last address seen by the game API.
  const seen=before.matches.flatMap((m:{players:{id:string;name:string;ip:string|null;avatarUrl:string|null}[]})=>m.players);
  assert.equal(seen.length,3);
  for(const p of seen){assert.match(p.id,/^[0-9a-f-]{36}$/);assert.match(p.ip??'',/127\.0\.0\.1|::1/);assert.ok('avatarUrl' in p);}
  await ok(admin('matches/'+multiplayer.id+'/interrupt',{}));
  assert.equal((await ok(play('matches/'+multiplayer.id+'/result',b))).status,'interrupted');
  assert.equal((await ok(play('rooms/'+room.code,b))).matchId,null);
  await ok(admin('mode',{mode:'maintenance',reason:'测试维护'}));
  const offline=await ok(admin('status'));assert.equal(offline.mode,'maintenance');assert.equal(offline.backend,false);assert.equal(offline.notice.progressSaved,true);
  await assert.rejects(fetch(game+'health/ready'));
  await close();close=undefined;close=await startAdmin();cookie='';
  await ok(admin('login',{name:'admin',password}));assert.equal((await ok(admin('status'))).mode,'maintenance');
  await ok(admin('mode',{mode:'running'}));assert.equal((await ok(admin('status'))).matches[0].id,solo.id);
  await ok(admin('matches/'+solo.id+'/interrupt',{}));assert.equal((await ok(play('matches/'+solo.id+'/result',a))).status,'interrupted');
  const post=(alias:string)=>ok(play('alias-proposals',a,{songId:song,alias}));
  const first=await post('候选'),other=await post('社区别名');
  await ok(admin('proposals/'+first.id,{action:'close'}));
  assert.equal((await play('alias-proposals/'+first.id+'/vote',b,{choice:1})).status,409);
  await ok(play('alias-proposals/'+other.id+'/vote',b,{choice:1}));
  await ok(play('alias-proposals/'+other.id+'/vote',c,{choice:-1}));
  await db.query('INSERT INTO users(id,name) VALUES ($1,$2)',[song,'voter']);
  await db.query('INSERT INTO alias_votes VALUES($1,$2,1)',[other.id,song]);
  await db.query("UPDATE alias_proposals SET expires_at=now()-interval '1 day' WHERE id=$1",[other.id]);
  assert.deepEqual((await ok(play('library',a))).songs[0].communityAliases,['社区别名']);
  assert.equal((await admin('manage/aliases/community/'+other.id,{alias:'upstream',previous:'社区别名'})).status,409);
  await ok(admin('manage/aliases/community/'+other.id,{alias:'修订别名',previous:'社区别名'}));
  assert.equal((await admin('manage/aliases/community/'+other.id,{alias:'覆盖',previous:'社区别名'})).status,409);
  assert.deepEqual((await ok(play('library',a))).songs[0].communityAliases,['修订别名']);
  assert.equal((await ok(admin('manage/aliases/community'))).rows[0].submitted_alias,'社区别名');
  assert.deepEqual((await ok(admin('manage/aliases/synced?q=upstream'))).rows[0].aliases,['upstream']);
  // Listings report totals for page jumping, accept a page size and filter by library chapter.
  const paged=await ok(admin('manage/aliases/synced?size=10&page=1'));
  assert.equal(paged.size,10);assert.equal(paged.total,1);assert.equal(paged.pages,1);assert.equal(paged.more,false);
  assert.equal((await admin('manage/aliases/synced?size=7')).status,400);
  const chapters=await ok(admin('manage/chapters'));
  assert.ok(Array.isArray(chapters)&&chapters.length>0);
  assert.equal((await ok(admin('manage/aliases/synced?chapter='+encodeURIComponent(chapters[0].id)))).total,1);
  assert.equal((await ok(admin('manage/aliases/synced?chapter=no-such-chapter'))).total,0);
  assert.equal((await fetch(origin+'/admin/api/manage/aliases/synced/'+song,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json','X-Phiguess-Admin':'1'},body:'{"alias":"changed"}'})).status,404);
  const upstreamSong=JSON.parse(await readFile('data/catalog/songs.json','utf8'))[0];
  await db.query('INSERT INTO songs(id,title) VALUES($1,$2)',[upstreamSong.songId,upstreamSong.title]);
  const snapshot=await readFile('data/providers/phi-plugin/nicklist.yaml'),fetchOriginal=globalThis.fetch;
  try{
    const revision='b'.repeat(40);
    globalThis.fetch=(input,init)=>{
      const url=String(input);
      if(!url.startsWith('https://api.github.com/repos/Catrong/phi-plugin'))return fetchOriginal(input,init);
      if(url.includes('/commits?'))return Promise.resolve(Response.json([{sha:revision,commit:{committer:{date:'2026-11-01T00:00:00Z'}}}]));
      if(url.includes('/contents/'))return Promise.resolve(Response.json({encoding:'base64',content:snapshot.toString('base64'),size:snapshot.length,
        sha:createHash('sha1').update('blob '+snapshot.length+'\0').update(snapshot).digest('hex')}));
      return Promise.resolve(Response.json({default_branch:'main'}));
    };
    assert.equal((await ok(admin('manage/aliases/sync',{}))).changed,1);
    assert.deepEqual((await ok(play('library',a))).songs.find((s:{id:string})=>s.id===song).communityAliases,['修订别名']);
  }finally{globalThis.fetch=fetchOriginal;}
  const ez=randomUUID();await db.query("INSERT INTO artworks(id,song_id,version,difficulty,storage_key,mime,bytes) VALUES($1,$2,'v','ez','admin.webp','image/webp',1)",[ez,song]);
  assert.equal((await ok(admin('manage/artworks'))).rows[0].id,ez);
  await ok(admin('manage/artworks/'+ez,{illustrator:'画师修订'}));
  assert.equal((await ok(play('library',a))).songs.find((s:{id:string})=>s.id===song).illustrator,'画师修订');
  await ok(admin('manage/artworks/'+ez,{in_pool:false}));
  assert.equal((await play('matches/practice',a,options)).status,503);
  await ok(admin('manage/artworks/'+ez,{in_pool:true}));
  const published=randomUUID(),player=users[0]!.user.id;
  await db.query(`INSERT INTO matches(id,mode,difficulty,status,rules_version,round_count,round_seconds,health_capacity,health_enabled,finished_at)
    VALUES($1,'practice','in','finished','v5-hint85',0,30,20,true,now())`,[published]);
  await db.query('INSERT INTO match_players(match_id,user_id,score,correct,result_published) VALUES($1,$2,900,1,true)',[published,player]);
  const board='leaderboards?difficulty=in&roundSeconds=30&healthCapacity=20';
  assert((await ok(play(board,a))).some((r:{id:string})=>r.id===player));
  await ok(admin('manage/scores/'+published+'/'+player,{hidden:true}));
  assert(!(await ok(play(board,a))).some((r:{id:string})=>r.id===player));
  assert.equal((await ok(admin('manage/scores?filter=hidden'))).rows[0].id,published);
  await ok(admin('manage/scores/'+published+'/'+player,{hidden:false}));
  assert((await ok(play(board,a))).some((r:{id:string})=>r.id===player));
  await ok(admin('manage/scores/'+published+'/'+player,{score:1234}));
  assert.equal((await ok(play(board,a))).find((r:{id:string})=>r.id===player).score,1234);
  await ok(admin('manage/scores/'+published+'/'+player,{action:'delete'}));
  assert.equal((await ok(admin('manage/scores'))).rows.length,0);
  assert.equal((await play('matches/'+published+'/publication',a,{published:true})).status,409);
  const managed=await ok(request(game+'auth/login',{name:'managed',password:'example-password'}));
  await ok(admin('manage/players/'+managed.user.id,{name:'renamed'}));
  assert.equal((await ok(admin('manage/players?q=renamed'))).rows[0].id,managed.user.id);
  await ok(admin('manage/players/'+managed.user.id,{suspended:true,duration:'15d'}));
  const playerBans=await ok(admin('manage/player-bans'));
  assert.deepEqual(playerBans.map((p:{id:string})=>p.id),[managed.user.id]);assert.ok(Date.parse(playerBans[0].expiresAt)>Date.now()+14*86_400_000);
  assert.equal((await play('me',managed.token)).status,401);
  assert.equal((await request(game+'auth/login',{name:'renamed',password:'example-password'})).status,401);
  const suspended=(await ok(admin('manage/players?filter=suspended'))).rows.find((row:{id:string})=>row.id===managed.user.id);
  assert(suspended.suspended&&Date.parse(suspended.suspended_until)>Date.now()+14*86_400_000);
  await db.query("UPDATE users SET suspended_until=now()-interval '1 second' WHERE id=$1",[managed.user.id]);
  assert.equal((await ok(admin('manage/players?filter=suspended&q='+managed.user.id))).rows.length,0);
  const login=await ok(request(game+'auth/login',{name:'renamed',password:'example-password'}));
  const reset=await ok(admin('manage/players/'+managed.user.id,{password:'new-test-password'}));
  assert.deepEqual(reset,{ok:true});assert.equal((await play('me',login.token)).status,401);
  assert.equal((await request(game+'auth/login',{name:'renamed',password:'example-password'})).status,401);
  const newLogin=await ok(request(game+'auth/login',{name:'renamed',password:'new-test-password'}));
  const guest=await ok(request(game+'auth/guest',{name:'Guest managed'}));
  assert.equal((await admin('manage/players/'+guest.user.id,{password:'guest-cannot-have-password'})).status,409);
  for(const u of [guest,newLogin]){
    assert.equal((await admin('manage/players/'+u.user.id,{action:'delete',expectedName:'stale-name'})).status,409);
    await ok(admin('manage/players/'+u.user.id,{action:'delete',expectedName:u.user.name}));
    assert.equal((await ok(admin('manage/players?q='+u.user.id))).rows.length,0);
    assert.equal((await play('me',u.token)).status,401);
    assert.equal((await db.query('SELECT id FROM users WHERE id=$1',[u.user.id])).rows.length,0);
  }
  await ok(admin('proposals/'+other.id,{action:'revoke'}));
  assert.deepEqual((await ok(play('library',a))).songs.find((s:{id:string})=>s.id===song).aliases,['upstream']);
  assert((await ok(admin('proposals'))).some((p:{moderation:string})=>p.moderation==='revoke'));
  const approve=await ok(play('alias-proposals',b,{songId:song,alias:'直接收录'}));
  const reject=await ok(play('alias-proposals',b,{songId:song,alias:'直接驳回'}));
  assert.equal((await ok(play('alias-proposals/access',b))).quota.remaining,1);
  assert.equal((await ok(play('alias-proposals/access',b))).canModerate,false);
  assert.equal((await ok(play('alias-proposals/access',moderator.token))).canModerate,true);
  assert.equal((await request(game+'alias-proposals/'+approve.id+'/moderate',{action:'approve'})).status,401);
  assert.equal((await play('alias-proposals/'+approve.id+'/moderate',b,{action:'approve'})).status,403);
  // Moderators may revoke only accepted proposals; an open one is a state conflict.
  assert.equal((await play('alias-proposals/'+approve.id+'/moderate',moderator.token,{action:'revoke'})).status,409);
  await ok(play('alias-proposals/'+approve.id+'/moderate',moderator.token,{action:'approve'}));
  await ok(play('alias-proposals/'+reject.id+'/moderate',moderator.token,{action:'close'}));
  assert.equal((await play('alias-proposals/'+reject.id+'/moderate',moderator.token,{action:'approve'})).status,409);
  assert.equal((await play('alias-proposals/'+approve.id+'/vote',b,{choice:-1})).status,409);
  assert.equal((await db.query('SELECT moderator_id FROM alias_moderation WHERE proposal_id=$1',[approve.id])).rows[0]!.moderator_id,moderator.user.id);
  assert.deepEqual((await ok(play('library',b))).songs.find((s:{id:string})=>s.id===song).communityAliases,['直接收录']);
  const reviewed=await ok(play('alias-proposals',b));
  assert.equal(reviewed.find((p:{id:string})=>p.id===reject.id).status,'expired');
  assert.equal(reviewed.find((p:{id:string})=>p.id===approve.id).yes,1);

  const playerPending=await ok(play('alias-proposals',b,{songId:song,alias:'玩家封禁待审'}));
  const ipPending=await ok(play('alias-proposals',c,{songId:song,alias:'同地址待审'}));
  const secondIpPending=await ok(play('alias-proposals',a,{songId:song,alias:'同地址另一条待审'}));
  const legacy=(await db.query(`INSERT INTO alias_proposals(song_id,author_id,alias,normalized,spellings,created_at)
    VALUES($1,$2,'旧稿','旧稿','["旧稿"]',now()-interval '1 day') RETURNING id`,[song,users[1]!.user.id])).rows[0]!;
  const banPath=(id:string)=>'proposals/'+id+'/submission-ban';
  assert.equal((await admin(banPath(legacy.id),{scope:'ip',blocked:true,duration:'1d'})).status,409);
  const recorded=(await ok(admin('proposals'))).find((p:{id:string})=>p.id===playerPending.id);
  assert.equal(recorded.authorId,users[1]!.user.id);assert.equal(recorded.authorIp,'127.0.0.1');
  assert.equal((await ok(play('alias-proposals',b))).find((p:{id:string})=>p.id===playerPending.id).authorIp,undefined);

  assert.deepEqual(await ok(admin(banPath(playerPending.id),{scope:'player',blocked:true,duration:'7d'})),{ok:true,closed:2});
  const denied=await play('alias-proposals',b,{songId:song,alias:'封禁后投稿'});
  assert.equal(denied.status,403);assert.equal(denied.body.code,'ALIAS_SUBMISSION_BANNED');
  assert(denied.body.ban.expiresAt>Date.now()+6*86_400_000);
  assert.equal((await ok(play('alias-proposals/access',c))).ban,null);
  await ok(play('alias-proposals/'+ipPending.id+'/vote',b,{choice:1}));
  await ok(admin(banPath(playerPending.id),{scope:'player',blocked:false}));
  assert.equal((await ok(play('alias-proposals/access',b))).ban,null);

  assert.deepEqual(await ok(admin(banPath(ipPending.id),{scope:'ip',blocked:true,duration:'1mo'})),{ok:true,closed:2});
  const nowReviewed=await ok(admin('proposals'));
  assert.equal(nowReviewed.find((p:{id:string})=>p.id===approve.id).status,'accepted');
  for(const id of [legacy.id,playerPending.id,ipPending.id,secondIpPending.id]){
    assert.equal(nowReviewed.find((p:{id:string})=>p.id===id).status,'expired');
  }
  const ipBlocked=await play('alias-proposals',moderator.token,{songId:song,alias:'跨账号同 IP'});
  assert.equal(ipBlocked.status,403);assert.equal(ipBlocked.body.code,'ALIAS_SUBMISSION_BANNED');
  await db.query("UPDATE alias_submission_ip_bans SET expires_at=now()-interval '1 second'");
  assert.equal((await ok(play('alias-proposals/access',moderator.token))).ban,null);
  assert.deepEqual(await ok(admin(banPath(ipPending.id),{scope:'ip',blocked:true,duration:'permanent'})),{ok:true,closed:0});
  assert.deepEqual((await ok(play('alias-proposals/access',moderator.token))).ban,{expiresAt:null});
  // The ban list shows the permanent IP ban with every player who submitted from it, and lifts bans directly.
  await ok(admin(banPath(playerPending.id),{scope:'player',blocked:true,duration:'15d'}));
  const bans=await ok(admin('submission-bans'));
  assert.deepEqual(bans.players.map((p:{id:string})=>p.id),[users[1]!.user.id]);
  const ipBan=bans.ips.find((entry:{ip:string})=>entry.ip==='127.0.0.1');
  assert.equal(ipBan.expiresAt,null);
  const involved=ipBan.players.map((p:{id:string})=>p.id);
  for(const user of [users[0]!,users[2]!])assert.ok(involved.includes(user.user.id));
  assert.ok(ipBan.players.every((p:{proposals:number})=>p.proposals>0));
  assert.equal((await admin('submission-bans/lift',{scope:'ip',target:'not-an-ip'})).status,400);
  await ok(admin('submission-bans/lift',{scope:'player',target:users[1]!.user.id}));
  await ok(admin('submission-bans/lift',{scope:'ip',target:'127.0.0.1'}));
  assert.equal((await admin('submission-bans/lift',{scope:'ip',target:'127.0.0.1'})).status,404);
  assert.deepEqual(await ok(admin('submission-bans')),{players:[],ips:[]});
  assert.equal((await ok(play('alias-proposals/access',moderator.token))).ban,null);

  await ok(admin('proposals/'+approve.id,{action:'revoke'}));
  // Lifecycle: revoked → reopened with fresh votes → approved → voting restarted → closed → deleted.
  const lifecycle=async()=>(await ok(admin('proposals'))).find((p:{id:string})=>p.id===approve.id);
  assert.equal((await admin('proposals/'+approve.id,{action:'delete'})).status,200);
  assert.equal(await lifecycle(),undefined);
  assert.equal((await db.query<{n:number}>('SELECT count(*)::int AS n FROM alias_deleted_submissions')).rows[0]!.n,1);
  // Insert directly: the authors in this test have already used today's submission quota.
  const again=(await db.query<{id:string}>(`INSERT INTO alias_proposals(song_id,author_id,alias,normalized,spellings)
    VALUES($1,$2,'重开测试','重开测试','["重开测试"]') RETURNING id`,[song,users[2]!.user.id])).rows[0]!;
  await db.query('INSERT INTO alias_votes(proposal_id,voter_id,choice) VALUES($1,$2,1)',[again.id,users[2]!.user.id]);
  await ok(admin('proposals/'+again.id,{action:'close'}));
  assert.equal((await play('alias-proposals/'+again.id+'/moderate',b,{action:'reopen'})).status,403);
  await ok(play('alias-proposals/'+again.id+'/moderate',moderator.token,{action:'reopen'}));
  let reopened=(await ok(admin('proposals'))).find((p:{id:string})=>p.id===again.id);
  assert.equal(reopened.status,'open');assert.equal(reopened.yes,1);assert.equal(reopened.no,0);assert.equal(reopened.moderation,null);
  assert.ok(Date.parse(reopened.expiresAt)>Date.now()+6.9*86_400_000);
  assert.equal((await admin('proposals/'+again.id,{action:'reopen'})).status,409);
  await ok(play('alias-proposals/'+again.id+'/moderate',moderator.token,{action:'approve'}));
  await ok(admin('proposals/'+again.id,{action:'reopen'}));
  reopened=(await ok(admin('proposals'))).find((p:{id:string})=>p.id===again.id);
  assert.equal(reopened.status,'open');assert.equal(reopened.yes,1);
  assert.equal((await play('alias-proposals/'+again.id+'/moderate',moderator.token,{action:'delete'})).status,409);
  await ok(play('alias-proposals/'+again.id+'/moderate',moderator.token,{action:'close'}));
  await ok(play('alias-proposals/'+again.id+'/moderate',moderator.token,{action:'delete'}));
  assert.equal((await ok(admin('proposals'))).find((p:{id:string})=>p.id===again.id),undefined);
  assert.deepEqual((await ok(play('library',b))).songs.find((s:{id:string})=>s.id===song).aliases,['upstream']);
  await ok(admin('mode',{mode:'stopped'}));assert.equal((await ok(admin('status'))).mode,'stopped');
  await ok(admin('logout',{}));assert.equal((await admin('status')).status,401);
 }finally{await close?.();await db.close();for(const key of Object.keys(process.env))if(!(key in original))delete process.env[key];Object.assign(process.env,original);await owner.query('DROP SCHEMA '+schema+' CASCADE');await owner.close();}
});
