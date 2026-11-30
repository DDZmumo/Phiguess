import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Test} from '@nestjs/testing';
import type {INestApplication} from '@nestjs/common';
import {AppModule,configureApp} from '../apps/server/src/app';
import {AuthService} from '../apps/server/src/auth';
import {AliyunDirectMail} from '../apps/server/src/aliyun-direct-mail';
import {GamesService} from '../apps/server/src/games';
import {retireExpiredGuests,scheduleGuestRetirement} from '../apps/server/src/guest-retirement';
import {Db} from '../apps/server/src/db';
import {seedLegacyGuest} from './fixtures/legacy-guest';
import {seedRegisteredPlayer} from './fixtures/registered-player';
import {migrate} from '../tools/migrate';
import {RULES_VERSION} from '../packages/contracts/src';

test('verified accounts, login methods, password recovery and guest transition',{timeout:60000},async()=>{
 const admin=new Db(),url=process.env.DATABASE_URL!,schema=`accounts_${randomUUID().replaceAll('-','')}`;
 await admin.query(`CREATE SCHEMA "${schema}"`);const isolated=new URL(url);isolated.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=isolated.toString();
 const db=new Db();let app:INestApplication|undefined;
 const oldSecret=process.env.PHIGUESS_EMAIL_CODE_SECRET;
 process.env.PHIGUESS_EMAIL_CODE_SECRET='isolated-auth-tests-verification-secret';
 const delivered=new Map<string,string>();
 const mail={ready:true,async sendCode(email:string,code:string){delivered.set(email,code);}};
 try{
  await migrate(db);
  await db.query('DROP TABLE guest_login_retirement');
  await db.query("DELETE FROM schema_migrations WHERE name='026_retire_guest_login.sql'");
  const [guest,expired]=await Promise.all([seedLegacyGuest(db,'Shared name'),seedLegacyGuest(db,'Expired guest')]);
  await db.query("UPDATE sessions SET expires_at=statement_timestamp()+interval '1 hour' WHERE user_id=$1",[guest.user.id]);
  await db.query("UPDATE sessions SET expires_at=statement_timestamp()-interval '1 hour' WHERE user_id=$1",[expired.user.id]);
  await migrate(db);
  const module=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(AliyunDirectMail).useValue(mail).compile();
  app=module.createNestApplication({logger:false,bodyParser:false});configureApp(app);await app.listen(0,'127.0.0.1');
  const auth=app.get(AuthService),games=app.get(GamesService),base=await app.getUrl();
  const post=(path:string,data:unknown,token?:string)=>fetch(`${base}/api/${path}`,{
    method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},
    body:JSON.stringify(data),
  });
  const login=(name:string,password:string)=>post('auth/login',{name,password});
  const send=async(email:string,purpose:'register'|'password-reset',token?:string)=>{
    const response=await (token?post('me/email-code',{email},token):post('auth/email-code',{email,purpose}));
    assert.equal(response.status,200);
    const code=delivered.get(email.toLowerCase());
    assert.match(code??'',/^\d{6}$/);
    return code!;
  };
  async function blocked(response:Promise<Response>){
    const result=await response;
    assert.equal(result.status,400);
    assert.equal((await result.json()).code,'BLOCKED_TEXT');
  }
  assert.equal((await fetch(`${base}/api/auth/guest`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'New guest'})})).status,404);
  await blocked(post('auth/register',{name:'Ｆ.Ｕ.Ｃ.Ｋ１２３',password:'FixturePass123',email:'words@example.test',code:'000000'}));
  await blocked(post('auth/register',{name:'Ｄ１ｐＳＨＩＴ 09',password:'FixturePass123',email:'words@example.test',code:'000000'}));
  assert.equal((await login('Scunthorpe','FixturePass123')).status,401);
  assert.equal((await post('auth/register',{name:'Scunthorpe',password:'FixturePass123',email:'words@example.test'})).status,400);
  const me=await auth.authenticate(guest.token);
  assert.equal(me.accountType,'guest');
  const policy=(await db.query<{deadline:Date;now:Date}>('SELECT deadline,statement_timestamp() AS now FROM guest_login_retirement')).rows[0]!;
  assert.equal(me.guestUpgradeDeadline,policy.deadline.toISOString());
  assert(Math.abs(policy.deadline.getTime()-policy.now.getTime()-72*3600_000)<30_000);
  assert.equal((await db.query<{expires_at:Date}>('SELECT expires_at FROM sessions WHERE user_id=$1',[guest.user.id])).rows[0]?.expires_at.toISOString(),
    me.guestUpgradeDeadline);
  await assert.rejects(auth.authenticate(expired.token));
  const email='shared@example.test',registrationCode=await send(email,'register');
  assert.equal((await post('auth/email-code',{email,purpose:'register'})).status,429);
  const wrongCode=String((Number(registrationCode)+1)%1_000_000).padStart(6,'0');
  assert.equal((await post('auth/register',{name:'Shared name',password:'FixturePass123',email,code:wrongCode})).status,400);
  const register={name:'Shared name',password:'FixturePass123',email:'Shared@Example.TEST',code:registrationCode};
  const attempts=await Promise.all([post('auth/register',register),post('auth/register',register)]);
  assert.deepEqual(attempts.map(result=>result.status).sort(),[201,400]);
  const account=await attempts.find(result=>result.ok)!.json();
  assert.notEqual(account.user.id,guest.user.id);assert.equal(account.user.accountType,'account');assert.equal(account.user.emailVerified,true);
  assert(!JSON.stringify(account).includes(email));
  for(const [method,identifier] of [['email','SHARED@EXAMPLE.TEST'],['uuid',account.user.id.toUpperCase()]]){
    const signedIn=await post('auth/login',{method,identifier,password:'FixturePass123'});
    assert.equal(signedIn.status,201);assert.equal((await signedIn.json()).user.id,account.user.id);
  }
  const again=await login('SHARED NAME','FixturePass123');assert.equal(again.status,201);const session=await again.json();assert.equal(session.user.id,account.user.id);assert.notEqual(session.token,account.token);
  assert.equal((await login('sHaReD nAmE','Incorrect123')).status,401);assert.equal((await login('New name','short')).status,400);
  const users=(await db.query('SELECT password_hash FROM users WHERE login_name=$1',['shared name'])).rows;assert.equal(users.length,1);assert(users[0]!.password_hash.startsWith('scrypt$'));assert(!users[0]!.password_hash.includes('FixturePass123'));
  const oldName='旧名他媽的';
  const legacy=(await db.query<{id:string}>('INSERT INTO users(id,name,login_name,password_hash) VALUES($1,$2,$3,$4) RETURNING id',
    [randomUUID(),oldName,oldName,users[0]!.password_hash])).rows[0]!;
  const legacyLogin=await login(oldName,'FixturePass123');assert.equal(legacyLogin.status,201);assert.equal((await legacyLogin.json()).user.id,legacy.id);
  await blocked(fetch(`${base}/api/me/name`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${session.token}`},body:JSON.stringify({name:'艹\u200b你媽'})}));
  assert.equal((await auth.authenticate(session.token)).name,'Shared name');
  // One identifier field: UUID, email and player name are detected without a method.
  for(const identifier of ['shared@example.test',account.user.id,'Shared Name']){
    const auto=await post('auth/login',{identifier,password:'FixturePass123'});
    assert.equal(auto.status,201,identifier);assert.equal((await auto.json()).user.id,account.user.id);
  }
  assert.equal((await post('auth/login',{identifier:'shared@example.test',password:'Incorrect123'})).status,401);
  // New names may not look like an email or UUID, so detection stays unambiguous.
  const rename=(name:string)=>fetch(`${base}/api/me/name`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${session.token}`},body:JSON.stringify({name})});
  for(const name of ['someone@example.test','Ｘ＠ｙ',randomUUID(),randomUUID().toUpperCase()]){
    const rejected=await rename(name);assert.equal(rejected.status,400,name);
    assert.ok(JSON.stringify(await rejected.json()).includes('玩家名不能是邮箱或 UUID 格式'));
  }
  assert.equal((await post('auth/register',{name:'mail@example.test',password:'FixturePass123',email:'x@example.test',code:'000000'})).status,400);
  // Older accounts whose names already look like an email still sign in by name through the fallback.
  const emailShaped='legacy@name';
  const shaped=(await db.query<{id:string}>('INSERT INTO users(id,name,login_name,password_hash) VALUES($1,$2,$3,$4) RETURNING id',
    [randomUUID(),emailShaped,emailShaped,users[0]!.password_hash])).rows[0]!;
  const shapedLogin=await post('auth/login',{identifier:emailShaped,password:'FixturePass123'});
  assert.equal(shapedLogin.status,201);assert.equal((await shapedLogin.json()).user.id,shaped.id);
  await auth.logout(account.token);await assert.rejects(auth.authenticate(account.token));assert.equal((await auth.authenticate(session.token)).id,account.user.id);assert.equal((await auth.authenticate(guest.token)).id,guest.user.id);
  const raceId=await seedRegisteredPlayer(db,'Race','ParallelPass123');
  const concurrent=await Promise.all([auth.login('Race','ParallelPass123'),auth.login('rAcE','ParallelPass123')]);
  assert(concurrent.every(result=>result.user.id===raceId));
  await assert.rejects(db.query('UPDATE users SET email=$2 WHERE id=$1',[raceId,email]),{code:'23505'});
  const renamed=await auth.rename(account.user.id,'Renamed');
  assert.equal(renamed.accountType,'account');
  assert.equal((await auth.login('rEnAmEd','FixturePass123')).user.id,account.user.id);
  await assert.rejects(auth.rename(account.user.id,'rAcE'),{message:'Player name already registered'});
  const id=randomUUID();await db.query("INSERT INTO matches(id,mode,difficulty,status,rules_version,round_count,round_seconds,health_enabled,health_capacity) VALUES($1,'practice','in','finished',$2,0,30,true,20)",[id,RULES_VERSION]);await db.query('INSERT INTO match_players(match_id,user_id,score,correct,health,result_published) VALUES($1,$2,1900,1,0,true)',[id,guest.user.id]);
  const guestEntry=(await games.leaderboard({difficulty:'in',healthCapacity:20,roundSeconds:30})).find(p=>p.id===guest.user.id);assert.equal(guestEntry?.isGuest,true);

  const guestEmail='guest@example.test',guestCode=await send(guestEmail,'register',guest.token);
  const upgrade=(name:string,password:string,token?:string)=>post('me/password',{name,password,email:guestEmail,code:guestCode},token);
  assert.equal((await upgrade('Open name','NewPass123')).status,401);
  assert.equal((await post('me/password',{name:'Open name',password:'NewPass123'},guest.token)).status,400);
  assert.equal((await post('auth/register',{name:'Open name',password:'NewPass123',email:guestEmail,code:guestCode})).status,400);
  assert.equal((await upgrade('RENAMED','NewPass123',guest.token)).status,409);
  assert.equal((await upgrade('Open name','short',guest.token)).status,400);
  await blocked(upgrade('Ｆ.Ｕ.Ｃ.Ｋ１２３','FixturePass123',guest.token));
  assert.equal((await auth.rename(guest.user.id,'Guest rename')).guestUpgradeDeadline,me.guestUpgradeDeadline);
  const avatar=randomUUID();
  await db.query('UPDATE users SET avatar_key=$2 WHERE id=$1',[guest.user.id,avatar]);
  const upgraded=await upgrade('Guest rename','NewPass123',guest.token);assert.equal(upgraded.status,200);
  assert.deepEqual(await upgraded.json(),{id:guest.user.id,name:'Guest rename',accountType:'account',emailVerified:true,avatarUrl:`/api/users/${guest.user.id}/avatar?v=${avatar}`});
  assert.equal((await auth.authenticate(guest.token)).accountType,'account');
  assert.equal((await (await login('GUEST RENAME','NewPass123')).json()).user.id,guest.user.id);
  assert.equal((await upgrade('Extra name','NewPass123',guest.token)).status,400);
  const convertedEntry=(await games.leaderboard({difficulty:'in',healthCapacity:20,roundSeconds:30})).find(p=>p.id===guest.user.id);
  assert.equal(convertedEntry?.isGuest,false);

  await db.query("UPDATE email_verification_codes SET sent_at=statement_timestamp()-interval '61 seconds' WHERE email=$1",[email]);
  const resetCode=await send(email,'password-reset');
  assert.equal((await post('auth/register',{...register,code:resetCode})).status,400);
  const reset={email,code:resetCode,password:'UpdatedPassword123'};
  assert.equal((await post('auth/password-reset',reset)).status,200);
  assert.equal((await post('auth/password-reset',reset)).status,400);
  await assert.rejects(auth.authenticate(session.token));
  assert.equal((await login('RENAMED','FixturePass123')).status,401);
  const recovered=await post('auth/login',{identifier:email,method:'email',password:reset.password});
  assert.equal(recovered.status,201);assert.equal((await recovered.json()).user.id,account.user.id);

  const existing=await auth.login('Race','ParallelPass123');
  await db.query("UPDATE account_email_requirement SET deadline=statement_timestamp()+interval '24 hours'");
  assert((await auth.authenticate(existing.token)).emailBindingDeadline);
  const room=await post('rooms',{difficulty:'ez'},existing.token);
  assert.equal(room.status,201);
  await db.query('UPDATE account_email_requirement SET deadline=statement_timestamp()');
  assert.equal((await auth.authenticate(existing.token)).gameRestricted,true);
  const denied=await post('matches/practice',{difficulty:'ez'},existing.token);
  assert.equal(denied.status,403);assert.equal((await denied.json()).code,'EMAIL_BIND_REQUIRED');
  assert.equal((await post('rooms',{difficulty:'ez'},existing.token)).status,403);
  const bindEmail='existing@example.test',bindCode=await send(bindEmail,'register',existing.token);
  assert.equal((await post('me/email',{email:bindEmail,code:bindCode},guest.token)).status,400);
  const bound=await post('me/email',{email:bindEmail,code:bindCode},existing.token);
  assert.equal(bound.status,200);
  const verified=await auth.authenticate(existing.token);
  assert.equal(verified.id,raceId);assert.equal(verified.emailVerified,true);assert.equal(verified.gameRestricted,undefined);
  const {code}=await room.json();
  assert.equal((await post(`rooms/${code}/ready`,{ready:true},existing.token)).status,201);

  const [unlinked,linked]=await Promise.all([seedLegacyGuest(db,'Unused guest'),seedLegacyGuest(db,'Historical guest')]);
  await db.query('INSERT INTO match_players(match_id,user_id,score,correct,health,result_published) VALUES($1,$2,1850,1,0,true)',[id,linked.user.id]);
  assert.equal(await retireExpiredGuests(db),0);
  await db.query('UPDATE guest_login_retirement SET deadline=statement_timestamp()');
  await assert.rejects(auth.authenticate(unlinked.token));
  assert.equal((await upgrade('Too late','NewPass123',linked.token)).status,401);
  const stop=scheduleGuestRetirement(db);
  try{
    const waitUntil=Date.now()+4000;
    while((await db.query('SELECT 1 FROM users WHERE id=$1',[unlinked.user.id])).rows.length&&Date.now()<waitUntil){
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal((await db.query('SELECT 1 FROM users WHERE id=$1',[unlinked.user.id])).rows.length,0);
    const historical=(await db.query('SELECT name,deleted_at FROM users WHERE id=$1',[linked.user.id])).rows[0];
    assert.equal(historical?.name,'已注销玩家');
    assert(historical?.deleted_at instanceof Date);
    assert.deepEqual((await db.query('SELECT result_published,leaderboard_deleted FROM match_players WHERE match_id=$1 AND user_id=$2',[id,linked.user.id])).rows,
      [{result_published:false,leaderboard_deleted:true}]);
    assert.equal((await db.query('SELECT 1 FROM sessions WHERE user_id=ANY($1::uuid[])',[[unlinked.user.id,linked.user.id]])).rows.length,0);
    assert.equal((await auth.authenticate(guest.token)).id,guest.user.id);
    assert.equal(await retireExpiredGuests(db),0);
  }finally{await stop();}
 }finally{
  if(app)await app.close();await db.close();process.env.DATABASE_URL=url;
  if(oldSecret===undefined)delete process.env.PHIGUESS_EMAIL_CODE_SECRET;
  else process.env.PHIGUESS_EMAIL_CODE_SECRET=oldSecret;
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.close();
 }
});
