import 'reflect-metadata';
import {seedRegisteredPlayer} from './fixtures/registered-player';
import assert from 'node:assert/strict';
import {spawn,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readFile,stat,writeFile} from 'node:fs/promises';
import {createServer,type AddressInfo} from 'node:net';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {deserialize} from 'node:v8';
import {test} from 'node:test';
import {io,type Socket} from 'socket.io-client';
import {Db} from '../apps/server/src/db';
import type {MatchView,RoomView} from '../packages/contracts/src';
import {scoreAnswer} from '../packages/game-core/src';
import {migrate} from '../tools/migrate';

const serverProcess = `
const {startServer}=require('./dist/apps/server/src/main.js');
startServer().then(server=>{
  process.once('message',command=>{
    if(command==='shutdown')server.shutdown().then(()=>process.disconnect()).catch(fail);
  });
  process.send('ready');
}).catch(fail);
function fail(error){console.error(error);process.exit(1);}
`;
type Guest={token:string;user:{id:string}};
type SavedMatch={id:string;round:number;deadline:number;artworks:{song_id:string}[]};

function nextSocketConnection(socket:Socket,timeout:number){
 return new Promise<void>((resolve,reject)=>{
  const connected=()=>{clearTimeout(timer);resolve();};
  const timer=setTimeout(()=>{socket.off('connect',connected);reject(new Error('Socket did not reconnect'));},timeout);
  socket.once('connect',connected);
 });
}

test('a planned process restart resumes solo progress, independent room rounds and room loading', {timeout:90000},async()=>{
 const schema='restart_'+randomUUID().replaceAll('-','');
 const testDb=new URL(process.env.DATABASE_URL!);
 testDb.searchParams.set('options','-c search_path='+schema);
 const assetDir=resolve(process.env.TEST_ROOT!,'restart-generated');
 const checkpointPath=resolve(assetDir,'.restart-checkpoint');
 const admin=new Db(),oldDatabase=process.env.DATABASE_URL!;
 await admin.query('CREATE SCHEMA "'+schema+'"');
 process.env.DATABASE_URL=testDb.toString();
 const db=new Db();
 process.env.DATABASE_URL=oldDatabase;
 const children:ChildProcess[]=[],sockets:Socket[]=[];
 const reservation=createServer();
 await new Promise<void>(resolve=>reservation.listen(0,'127.0.0.1',resolve));
 const port=(reservation.address() as AddressInfo).port;
 await new Promise<void>((resolve,reject)=>reservation.close(error=>error?reject(error):resolve()));
 const origin='http://127.0.0.1:'+port;

 async function start(){
  const child=spawn(process.execPath,['-e',serverProcess],{
   env:{...process.env,DATABASE_URL:testDb.toString(),GENERATED_ASSET_DIR:assetDir,PORT:String(port)},
   stdio:['ignore','ignore','pipe','ipc'],
  });
  children.push(child);
  let errors='';
  child.stderr?.on('data',data=>{errors+=String(data);});
  try{
   const [message]=await once(child,'message',{signal:AbortSignal.timeout(12000)});
   assert.equal(message,'ready');
   return child;
  }catch(error){throw new Error('Backend did not initialize: '+errors,{cause:error});}
 }
 async function stop(child:ChildProcess){
  const exited=once(child,'exit',{signal:AbortSignal.timeout(12000)});
  child.send('shutdown');
  const [code]=await exited;
  assert.equal(code,0);
 }
 async function request<T>(path:string,token?:string,body?:unknown,wait=false):Promise<T>{
  const response=await fetch(origin+'/api/'+path,{
   method:body===undefined?'GET':'POST',
   headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...(wait?{'X-Artwork-Ready':'1'}:{})},
   body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(6000)
  });
  const answer=await response.json() as T;
  assert.equal(response.status,body===undefined?200:201,JSON.stringify(answer));
  return answer;
 }
 async function playRoom(host:Guest,guest:Guest,endless:boolean){
  const room=await request<RoomView>('rooms',host.token,{difficulty:endless?'in':'hd',rounds:endless?0:1,roundSeconds:30,matchSeconds:120});
  await request('rooms/'+room.code+'/join',guest.token,{});
  for(const user of [host,guest])await request('rooms/'+room.code+'/ready',user.token,{ready:true});
  const match=await request<MatchView>('rooms/'+room.code+'/start',host.token,{},true);
  return {room,match};
 }
 const ready=(match:MatchView,guest:Guest)=>request<MatchView>('matches/'+match.id+'/ready',guest.token,{});
 const view=(match:MatchView,guest:Guest)=>request<MatchView>('matches/'+match.id,guest.token);
 const guess=(match:MatchView,guest:Guest,answer:string)=>request<{correct:boolean;score:number;elapsedMs:number}>(
  'matches/'+match.id+'/guesses',guest.token,{answer,round:match.round,requestId:randomUUID()});
 try{
  await migrate(db);
  for(let index=0;index<5;index++){
   const songId=randomUUID();
   await db.query('INSERT INTO songs(id,title,aliases) VALUES ($1,$2,$3)',[songId,'Restart fixture '+index,JSON.stringify(['旧写法','舊寫法'])]);
   for(const difficulty of ['hd','in'])await db.query(
    "INSERT INTO artworks(id,song_id,version,difficulty,storage_key,mime,bytes) VALUES ($1,$2,'restart-fixture',$3,$4,'image/svg+xml',1)",
    [randomUUID(),songId,difficulty,randomUUID()+'.svg']);
  }
  const first=await start();
  const [soloPlayer,host,guest,fixedHost,fixedGuest]=await Promise.all(
   Array.from({length:5},async(_,index)=>{
    const name='Restart player '+index;
    await seedRegisteredPlayer(db,name);
    return request<Guest>('auth/login',undefined,{name,password:'fixture-password'});
   }));
  const solo=await request<MatchView>('matches/practice',soloPlayer!.token,{difficulty:'hd',rounds:5,roundSeconds:30,healthCapacity:20},true);
  const infinite=await playRoom(host!,guest!,true),fixed=await playRoom(fixedHost!,fixedGuest!,false);
  const soloReady=await ready(solo,soloPlayer!);
  await ready(infinite.match,host!);
  const infiniteReady=await ready(infinite.match,guest!);
  await ready(fixed.match,fixedHost!);
  await delay(Math.max(0,Math.max(soloReady.startsAt,infiniteReady.startsAt)-Date.now()+30));
  assert.equal((await guess(soloReady,soloPlayer!,'wrong answer')).correct,false);
  const roomScore=await guess(infiniteReady,host!,'舊寫法');
  assert.equal(roomScore.correct,true);
  await delay(2300);
  const soloBefore=await view(solo,soloPlayer!),hostBefore=await view(infinite.match,host!);
  assert.equal(soloBefore.players[0]?.health,19);
  assert.equal(hostBefore.round,1);
  assert.equal((await view(infinite.match,guest!)).round,0);

  const socket=io(origin,{auth:{token:host!.token},transports:['websocket'],reconnectionDelay:100,reconnectionDelayMax:300});
  sockets.push(socket);
  await nextSocketConnection(socket,6000);
  const reconnect=nextSocketConnection(socket,15000);
  void reconnect.catch(()=>{});
  await stop(first);
  const saved=deserialize(await readFile(checkpointPath)) as {savedAt:number;matches:SavedMatch[]};
  const savedSolo=saved.matches.find(match=>match.id===solo.id)!;
  assert.equal(saved.matches.length,3);
  await assert.rejects(stat(checkpointPath+'.tmp'),{code:'ENOENT'});
  await writeFile(checkpointPath+'.tmp','incomplete write');
  await db.query('UPDATE songs SET aliases=$1',[JSON.stringify(['new import alias'])]);
  await delay(900);
  const second=await start();
  await reconnect;

  const soloAfter=await view(solo,soloPlayer!),hostAfter=await view(infinite.match,host!);
  const savedRemaining=savedSolo.deadline-saved.savedAt;
  const resumedRemaining=soloAfter.deadline-soloAfter.serverNow;
  assert.ok(resumedRemaining>savedRemaining-1000&&resumedRemaining<=savedRemaining);
  assert.equal(soloAfter.round,0);
  assert.equal(soloAfter.players[0]?.health,19);
  const answer=await guess(soloAfter,soloPlayer!,'舊寫法');
  assert.equal(answer.correct,true);
  assert.equal(answer.score,scoreAnswer('hd',answer.elapsedMs,30000,1));
  assert.ok(answer.score<1000);
  assert.equal(hostAfter.round,1);
  assert.equal((await view(infinite.match,guest!)).round,0);
  assert.equal(hostAfter.players.find(player=>player.id===host!.user.id)?.score,roomScore.score);
  const subscription=await socket.timeout(5000).emitWithAck('match:subscribe',{id:infinite.match.id});
  assert.ok(subscription.ok);
  assert.equal(subscription.data.id,infinite.match.id);
  assert.equal(subscription.data.round,1);
  const restoredRoom=await request<RoomView>('rooms/'+infinite.room.code,guest!.token);
  assert.equal(restoredRoom.hostId,host!.user.id);
  assert.deepEqual(restoredRoom.players.map(player=>player.id),[host!.user.id,guest!.user.id]);
  assert.equal(restoredRoom.matchId,infinite.match.id);

  const loading=await view(fixed.match,fixedHost!);
  assert.equal(loading.awaitingReady,true);
  assert.equal(loading.loadedPlayers,1);
  assert.equal((await ready(fixed.match,fixedGuest!)).awaitingReady,false);
  await assert.rejects(stat(checkpointPath),{code:'ENOENT'});
  await assert.rejects(stat(checkpointPath+'.tmp'),{code:'ENOENT'});

  await delay(2200);
  assert.equal((await view(solo,soloPlayer!)).round,1);
  const round=(await db.query('SELECT a.song_id FROM match_rounds r JOIN artworks a ON a.id=r.artwork_id WHERE r.match_id=$1 AND r.round=1',[solo.id])).rows[0];
  assert.equal(round?.song_id,savedSolo.artworks[1]!.song_id);
  await request('matches/'+solo.id+'/return',soloPlayer!.token,{});
  await stop(second);
  const nextCheckpoint=deserialize(await readFile(checkpointPath)) as {matches:SavedMatch[]};
  assert.equal(nextCheckpoint.matches.some(match=>match.id===solo.id),false);
 }finally{
  for(const socket of sockets)socket.disconnect();
  for(const child of children)if(child.exitCode===null&&child.signalCode===null){
   const exited=once(child,'exit');
   child.kill();
   await exited;
  }
  await db.close();
  await admin.query('DROP SCHEMA "'+schema+'" CASCADE');
  await admin.close();
 }
});
