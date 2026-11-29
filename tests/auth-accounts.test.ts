import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Test} from '@nestjs/testing';
import type {INestApplication} from '@nestjs/common';
import {AppModule,configureApp} from '../apps/server/src/app';
import {AuthService} from '../apps/server/src/auth';
import {GamesService} from '../apps/server/src/games';
import {Db} from '../apps/server/src/db';
import {migrate} from '../tools/migrate';
import {RULES_VERSION} from '../packages/contracts/src';

test('password accounts and guest leaderboard compatibility',{timeout:60000},async()=>{
 const admin=new Db(),url=process.env.DATABASE_URL!,schema=`accounts_${randomUUID().replaceAll('-','')}`;
 await admin.query(`CREATE SCHEMA "${schema}"`);const isolated=new URL(url);isolated.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=isolated.toString();
 const db=new Db();let app:INestApplication|undefined;
 try{
  await migrate(db);const module=await Test.createTestingModule({imports:[AppModule]}).compile();app=module.createNestApplication({logger:false,bodyParser:false});configureApp(app);await app.listen(0,'127.0.0.1');
  const auth=app.get(AuthService),games=app.get(GamesService),base=await app.getUrl();
  const login=(name:string,password:string)=>fetch(`${base}/api/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,password})});
  async function blocked(response:Promise<Response>){
    const result=await response;
    assert.equal(result.status,400);
    assert.equal((await result.json()).code,'BLOCKED_TEXT');
  }
  await blocked(fetch(`${base}/api/auth/guest`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'草 · 泥馬'})}));
  await blocked(login('Ｆ.Ｕ.Ｃ.Ｋ１２３','FixturePass123'));
  await blocked(login('Ｄ１ｐＳＨＩＴ 09','FixturePass123'));
  assert.equal((await login('Scunthorpe','FixturePass123')).status,201);
  const guest=await auth.createGuest('Shared name');assert.equal((await auth.authenticate(guest.token)).accountType,'guest');
  const created=await login('Shared name','FixturePass123');assert.equal(created.status,201);const account=await created.json();assert.notEqual(account.user.id,guest.user.id);assert.equal(account.user.accountType,'account');assert(!JSON.stringify(account).includes('password_hash'));
  const again=await login('SHARED NAME','FixturePass123');assert.equal(again.status,201);const session=await again.json();assert.equal(session.user.id,account.user.id);assert.notEqual(session.token,account.token);
  assert.equal((await login('Shared name','Incorrect123')).status,401);assert.equal((await login('New name','short')).status,400);
  const users=(await db.query('SELECT password_hash FROM users WHERE login_name=$1',['shared name'])).rows;assert.equal(users.length,1);assert(users[0]!.password_hash.startsWith('scrypt$'));assert(!users[0]!.password_hash.includes('FixturePass123'));
  const oldName='旧名他媽的';
  const legacy=(await db.query<{id:string}>('INSERT INTO users(id,name,login_name,password_hash) VALUES($1,$2,$3,$4) RETURNING id',
    [randomUUID(),oldName,oldName,users[0]!.password_hash])).rows[0]!;
  const legacyLogin=await login(oldName,'FixturePass123');assert.equal(legacyLogin.status,201);assert.equal((await legacyLogin.json()).user.id,legacy.id);
  await blocked(fetch(`${base}/api/me/name`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${session.token}`},body:JSON.stringify({name:'艹\u200b你媽'})}));
  assert.equal((await auth.authenticate(session.token)).name,'Shared name');
  await auth.logout(account.token);await assert.rejects(auth.authenticate(account.token));assert.equal((await auth.authenticate(session.token)).id,account.user.id);assert.equal((await auth.authenticate(guest.token)).id,guest.user.id);
  const concurrent=await Promise.all([auth.login('Race','ParallelPass123'),auth.login('Race','ParallelPass123')]);assert.equal(concurrent[0]!.user.id,concurrent[1]!.user.id);
  const conflicting=await Promise.allSettled([auth.login('Race 2','PasswordOne123'),auth.login('Race 2','PasswordTwo123')]);assert.equal(conflicting.filter(r=>r.status==='fulfilled').length,1);
  const renamed=await auth.rename(account.user.id,'Renamed');assert.equal(renamed!.accountType,'account');assert.equal((await auth.login('Renamed','FixturePass123')).user.id,account.user.id);await assert.rejects(auth.rename(account.user.id,'Race'));
  const id=randomUUID();await db.query("INSERT INTO matches(id,mode,difficulty,status,rules_version,round_count,round_seconds,health_enabled,health_capacity) VALUES($1,'practice','in','finished',$2,0,30,true,20)",[id,RULES_VERSION]);await db.query('INSERT INTO match_players(match_id,user_id,score,correct,health,result_published) VALUES($1,$2,1900,1,0,true)',[id,guest.user.id]);
  const guestEntry=(await games.leaderboard({difficulty:'in',healthCapacity:20,roundSeconds:30})).find(p=>p.id===guest.user.id);assert.equal(guestEntry?.isGuest,true);
 }finally{if(app)await app.close();await db.close();process.env.DATABASE_URL=url;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.close();}
});
