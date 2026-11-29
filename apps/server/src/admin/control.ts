import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {startServer} from '../main';
import {GamesService} from '../games';
import {AuthService} from '../auth';
import {Db} from '../db';
import {SerialQueue} from '../../../../packages/game-core/src';
export type Mode='running'|'maintenance'|'stopped';
export class AdminError extends Error{constructor(public status:number,message:string){super(message);}}
interface Notice {mode:Exclude<Mode,'running'>;reason:string;startsAt:string;progressSaved:boolean;estimatedRecoveryAt:string|null}
export class Control {
  private game:Awaited<ReturnType<typeof startServer>>|null=null;
  private notice:Notice|null=null;
  private queue=new SerialQueue();
  private transition=false;
  private failure:string|null=null;
  readonly marker:string;
  constructor(private db:Db,private directory:string){this.marker=join(directory,'admin-offline.json');}
  async init(){
    await mkdir(this.directory,{recursive:true});
    try{this.notice=JSON.parse(await readFile(this.marker,'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    if(!this.notice){try{this.game=await startServer();}catch{this.failure='游戏后端启动失败，请检查服务日志后重试。';}}
  }
  private async persist(value:Notice){
    await writeFile(this.marker+'.tmp',JSON.stringify(value),{mode:0o644,flush:true});
    await rename(this.marker+'.tmp',this.marker);this.notice=value;
  }
  read(){return {mode:this.notice?.mode??(this.game?'running':'stopped'),backend:!!this.game,busy:this.transition,error:this.failure,
    notice:this.notice,matches:this.matches()};}
  private matches(){
    if(!this.game)return [];
    const auth=this.game.app.get(AuthService);
    return this.game.app.get(GamesService).adminMatches().map(match=>({...match,
      players:match.players.map(player=>{const seen=auth.lastAddress(player.id);return {...player,ip:seen?.ip??null,seenAt:seen?.seenAt??null};})}));
  }
  interrupt(id:string){return this.queue.run(async()=>{
    if(!this.game)throw new AdminError(409,'游戏后端已停止');
    await this.game.app.get(GamesService).interruptMatch(id);
  });}
  setMode(mode:Mode,reason:string,recovery:string|null){return this.queue.run(async()=>{
    this.transition=true;
    try{
      if(mode==='running'){
        if(!this.game)this.game=await startServer();
        await rm(this.marker,{force:true});this.notice=null;
      }else{
        const notice:Notice={mode,reason,estimatedRecoveryAt:recovery,startsAt:new Date().toISOString(),progressSaved:this.notice?.progressSaved??false};
        await this.persist(notice);
        if(this.game){const game=this.game;this.game=null;await game.shutdown();await this.persist({...notice,progressSaved:true});}
      }
      this.failure=null;
    }catch(error){this.failure='切换未完成，请检查服务日志。';throw error;}finally{this.transition=false;}
  });}
  close(){return this.queue.run(async()=>{if(this.game){const game=this.game;this.game=null;await game.shutdown();}});}
  async proposals(){return (await this.db.query(`SELECT p.id,s.title,p.alias,u.name AS author,p.status,p.moderation,p.yes,p.no,p.expires_at AS "expiresAt"
    FROM alias_proposal_results p JOIN songs s ON p.song_id=s.id JOIN users u ON p.author_id=u.id ORDER BY p.created_at DESC,p.id`)).rows;}
  moderate(id:string,action:'close'|'revoke'){return this.db.transaction(async sql=>{
    const lock=await sql.query('SELECT id FROM alias_proposals WHERE id=$1 FOR UPDATE',[id]);
    if(!lock.rows.length)throw new AdminError(404,'提案不存在');
    const state=(await sql.query('SELECT status,moderation FROM alias_proposal_results WHERE id=$1',[id])).rows[0]!;
    if(state.moderation===action)return;
    if(state.status!==(action==='close'?'open':'accepted'))throw new AdminError(409,'提案状态已变化，请刷新');
    await sql.query('INSERT INTO alias_moderation(proposal_id,action) VALUES($1,$2)',[id,action]);
  });}
}
