import 'reflect-metadata';
import express,{type ErrorRequestHandler} from 'express';
import helmet from 'helmet';
import {rateLimit} from 'express-rate-limit';
import {createHash,randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {z} from 'zod';
import {HttpException} from '@nestjs/common';
import {RoomCode} from '../../../../packages/contracts/src';
import {Db} from '../db';
import {AliasSubmissionBanInput,LiftSubmissionBanInput,liftSubmissionBan,listSubmissionBans,setSubmissionBan} from '../alias-submission-bans';
import {configuration} from '../config';
import {migrate} from '../../../../tools/migrate';
import {Control,AdminError} from './control';
import {monitor} from './metrics';
import {managementCollections} from './collections';
import {scheduleGuestRetirement} from '../guest-retirement';

export async function startAdmin(){
  const config=configuration(),origin=new URL(process.env.PHIGUESS_ADMIN_ORIGIN||config.PUBLIC_ORIGIN);
  if(origin.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(origin.hostname))throw Error('Admin requires HTTPS or loopback');
  const password=process.env.PHIGUESS_ADMIN_PASSWORD_FILE?(await readFile(process.env.PHIGUESS_ADMIN_PASSWORD_FILE,'utf8')).trim():process.env.PHIGUESS_ADMIN_PASSWORD;
  if(!password||password.length<16)throw Error('Configure a private admin password of at least 16 characters');
  const digest=(s:string)=>createHash('sha256').update(s).digest();
  const primaryAdmin=process.env.PHIGUESS_ADMIN_USER||'admin';
  const accounts=process.env.PHIGUESS_ADMIN_ACCOUNTS_FILE?z.array(z.object({name:z.string(),salt:z.string().regex(/^[a-f0-9]{32}$/),hash:z.string().regex(/^[a-f0-9]{64}$/),
    playerId:z.string().uuid().transform(id=>id.toLowerCase()).optional()})).parse(JSON.parse(await readFile(process.env.PHIGUESS_ADMIN_ACCOUNTS_FILE,'utf8'))):[];
  const gameAdmins=new Set<string>();
  const seenAdminNames=new Set([primaryAdmin]);
  for(const {name,playerId} of accounts){
    if(seenAdminNames.has(name))continue;
    seenAdminNames.add(name);
    if(playerId)gameAdmins.add(playerId);
  }
  const secret=digest(password),port=z.coerce.number().int().min(1).max(65535).parse(process.env.PHIGUESS_ADMIN_PORT??3020);
  const app=express(),db=new Db(),control=new Control(db,config.GENERATED_ASSET_DIR,gameAdmins);
  const sessions=new Map<string,number>(),sessionLife=8*3600_000;
  const cookie={path:'/admin',httpOnly:true,sameSite:'strict' as const,secure:origin.protocol==='https:'};
  const session=(header:string='')=>header.match(/(?:^|;\s*)phiguess_admin=([a-f0-9]{64})(?:;|$)/)?.[1]??'';
  const assets=resolve(process.env.PHIGUESS_ADMIN_ASSETS||'apps/web/dist/admin');
  let ready=false;
  app.disable('x-powered-by');app.use(helmet({contentSecurityPolicy:{directives:{'upgrade-insecure-requests':null,'frame-ancestors':["'none'"]}}}));
  app.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  app.use('/admin/api',(req,_res,next)=>{
    if(req.get('host')!==origin.host)return next(new AdminError(403,'管理入口域名不匹配'));
    if(!ready)return next(new AdminError(503,'管理服务正在启动'));
    if(req.method!=='GET'&&(req.get('origin')!==origin.origin||req.get('x-phiguess-admin')!=='1'||!req.is('application/json')))return next(new AdminError(403,'无效的管理请求来源'));
    next();
  });
  app.use(express.json({limit:'4kb',inflate:false}));
  app.post('/admin/api/login',rateLimit({windowMs:15*60000,limit:20,skipSuccessfulRequests:true,standardHeaders:'draft-8',legacyHeaders:false,message:{message:'尝试过多，请稍后重试'}}),(req,res)=>{
    const input=z.object({name:z.string().max(80),password:z.string().max(512)}).parse(req.body);
    const account=accounts.find(a=>a.name===input.name);
    const valid=input.name===primaryAdmin?timingSafeEqual(digest(input.password),secret):
      account&&timingSafeEqual(scryptSync(input.password,account.salt,32),Buffer.from(account.hash,'hex'));
    if(!valid)throw new AdminError(401,'管理员账号或密码错误');
    const token=randomBytes(32).toString('hex');sessions.delete(session(req.headers.cookie));
    for(const [key,expires] of sessions)if(expires<=Date.now())sessions.delete(key);
    sessions.set(token,Date.now()+sessionLife);res.cookie('phiguess_admin',token,{...cookie,maxAge:sessionLife}).json({ok:true});
  });
  app.use('/admin/api',(req,_res,next)=>{
    const token=session(req.headers.cookie);
    if((sessions.get(token)??0)<=Date.now()){sessions.delete(token);return next(new AdminError(401,'请登录管理后台'));}
    next();
  });
  app.post('/admin/api/logout',(req,res)=>{sessions.delete(session(req.headers.cookie));res.clearCookie('phiguess_admin',cookie).json({ok:true});});
  app.use('/admin/api/manage',managementCollections(db,control));
  const metrics=monitor();
  app.get('/admin/api/status',async(_req,res)=>{
    const start=performance.now();let databaseMs:number|null=null;
    try{await db.query('SELECT 1');databaseMs=performance.now()-start;}catch{/* Show system metrics while PostgreSQL is unavailable. */}
    res.json({...control.read(),host:metrics.read(),databaseMs,version:require('../../../../../package.json').version});
  });
  app.get('/admin/api/proposals',async(_req,res)=>res.json(await control.proposals()));
  app.post('/admin/api/proposals/:id',async(req,res)=>{
    const {action}=z.object({action:z.enum(['close','revoke','reopen','delete'])}).parse(req.body);
    const id=z.string().uuid().parse(req.params.id);await control.moderate(id,action);
    console.info('Admin proposal',action,id);res.json({ok:true});
  });
  app.post('/admin/api/proposals/:id/submission-ban',async(req,res)=>{
    const id=z.string().uuid().parse(req.params.id),input=AliasSubmissionBanInput.parse(req.body);
    const result=await setSubmissionBan(db,id,input);
    console.info('Admin alias submission ban',input.scope,input.blocked,id);
    res.json({ok:true,...result});
  });
  app.get('/admin/api/submission-bans',async(_req,res)=>res.json(await listSubmissionBans(db)));
  app.post('/admin/api/submission-bans/lift',async(req,res)=>{
    const input=LiftSubmissionBanInput.parse(req.body);await liftSubmissionBan(db,input);
    console.info('Admin lifted alias submission ban',input.scope,input.target);res.json({ok:true});
  });
  app.post('/admin/api/matches/:id/interrupt',async(req,res)=>{
    const id=z.string().uuid().parse(req.params.id);await control.interrupt(id);console.info('Admin interrupted match',id);res.json({ok:true});
  });
  app.post('/admin/api/rooms/:code/dissolve',async(req,res)=>{
    const code=RoomCode.parse(req.params.code);
    await control.dissolveRoom(code);
    console.info('Admin dissolved waiting room',code);res.json({ok:true});
  });
  app.post('/admin/api/mode',async(req,res)=>{
    const input=z.object({mode:z.enum(['running','maintenance','stopped']),reason:z.string().trim().max(160).optional(),estimatedRecoveryAt:z.string().datetime().nullable().optional()}).parse(req.body);
    await control.setMode(input.mode,input.reason||(input.mode==='maintenance'?'游戏正在维护':'游戏后端已停止'),input.estimatedRecoveryAt??null);
    console.info('Admin changed mode',input.mode);res.json({ok:true});
  });
  app.get(['/admin','/admin/'],(_req,res)=>res.sendFile(resolve(assets,'index.html')));
  app.use('/admin',express.static(assets,{index:false,dotfiles:'deny'}));
  const errors:ErrorRequestHandler=(err,_req,res,_next)=>{
    const status=err instanceof AdminError?err.status:err instanceof HttpException?err.getStatus():err instanceof z.ZodError?400:500;
    if(status===500)console.error(err);
    res.status(status).json({message:status===500?'操作失败，请检查服务日志':err instanceof z.ZodError?'输入无效':err.message});
  };
  app.use(errors);
  // Reserve the management port before taking ownership of the game instance.
  const listener=await new Promise<import('node:http').Server>((ok,fail)=>{
    const server=app.listen(port,'127.0.0.1',()=>ok(server));server.once('error',fail);
  });
  try{await migrate(db);await control.init();ready=true;}
  catch(error){listener.close();metrics.stop();await db.close();throw error;}
  const stopGuestRetirement=scheduleGuestRetirement(db);
  return async()=>{
    ready=false;
    await new Promise<void>((ok,fail)=>listener.close(error=>error?fail(error):ok()));
    metrics.stop();
    try{await stopGuestRetirement();await control.close();}finally{await db.close();}
  };
}
if(require.main===module)void startAdmin().then(close=>{
  let stopping=false;const stop=()=>{if(!stopping){stopping=true;void close().catch(e=>{console.error(e);process.exitCode=1;});}};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
}).catch(error=>{console.error(error);process.exit(1);});
