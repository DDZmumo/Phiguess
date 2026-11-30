import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {startServer} from '../main';
import {GamesService} from '../games';
import {AuthService} from '../auth';
import {RoomsService} from '../rooms';
import {Db} from '../db';
import {changeAliasProposalLifecycle,moderateAliasProposal} from '../alias-moderation';
import {closeOpenProposals} from '../alias-submission-bans';
import {banExpiresAt} from '../moderation-duration';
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
  constructor(private db:Db,private directory:string,private readonly gameAdmins:ReadonlySet<string>){this.marker=join(directory,'admin-offline.json');}
  async init(){
    await mkdir(this.directory,{recursive:true});
    try{this.notice=JSON.parse(await readFile(this.marker,'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    if(!this.notice){try{this.game=await startServer(this.gameAdmins);}catch{this.failure='游戏后端启动失败，请检查服务日志后重试。';}}
  }
  private async persist(value:Notice){
    await writeFile(this.marker+'.tmp',JSON.stringify(value),{mode:0o644,flush:true});
    await rename(this.marker+'.tmp',this.marker);this.notice=value;
  }
  read(){return {mode:this.notice?.mode??(this.game?'running':'stopped'),backend:!!this.game,busy:this.transition,error:this.failure,
    notice:this.notice,...this.activity()};}
  private activity(){
    if(!this.game)return {matches:[],rooms:[]};
    const {app}=this.game,auth=app.get(AuthService);
    const withAddress=<T extends {id:string}>(player:T)=>{
      const seen=auth.lastAddress(player.id);
      return {...player,ip:seen?.ip??null,seenAt:seen?.seenAt??null};
    };
    const matches=app.get(GamesService).adminMatches().map(match=>({...match,players:match.players.map(withAddress)}));
    const byId=new Map(matches.map(match=>[match.id,match]));
    // A match may already be visible while RoomsService is still preparing the room for play.
    const byCode=new Map(matches.map(match=>[match.room,match]));
    const rooms=app.get(RoomsService).adminRooms().map(room=>{
      const match=room.matchId?byId.get(room.matchId):room.starting?byCode.get(room.code):undefined;
      return {
        code:room.code,hostId:room.hostId,visibility:room.visibility,maxPlayers:room.options.maxPlayers??8,
        difficulty:room.options.difficulty,matchId:match?.id??null,round:match?.round??null,
        phase:match?.phase??(room.starting?'loading':'waiting'),
        players:room.players.map(({id,name,avatarUrl,accountType})=>withAddress({id,name,avatarUrl:avatarUrl??null,accountType:accountType??null})),
      };
    });
    return {matches,rooms};
  }
  interrupt(id:string){return this.queue.run(async()=>{
    if(!this.game)throw new AdminError(409,'游戏后端已停止');
    await this.game.app.get(GamesService).interruptMatch(id);
  });}
  dissolveRoom(code:string){return this.queue.run(async()=>{
    if(!this.game)throw new AdminError(409,'游戏后端已停止');
    await this.game.app.get(RoomsService).dissolveWaitingRoom(code);
  });}
  setPlayerSuspension(id:string,duration:Parameters<typeof banExpiresAt>[1]|null){return this.queue.run(async()=>{
    const {player,until}=await this.db.transaction(async sql=>{
      const until=duration===null?null:await banExpiresAt(sql,duration);
      const {rows:[player]}=await sql.query<{id:string;name:string}>(`UPDATE users SET suspended=$2,suspended_until=$3
        WHERE id=$1 AND deleted_at IS NULL RETURNING id,name`,[id,duration!==null,until]);
      if(!player)throw new AdminError(404,'玩家不存在');
      if(duration!==null)await sql.query('DELETE FROM sessions WHERE user_id=$1',[id]);
      if(duration==='permanent')await closeOpenProposals(sql,'author_id',id);
      return {player,until};
    });
    if(!this.game)return;
    if(duration===null)this.game.app.get(GamesService).setPlayerSuspension(id,false);
    else await this.game.app.get(RoomsService).enforcePlayerBan(player,until);
  });}
  setMode(mode:Mode,reason:string,recovery:string|null){return this.queue.run(async()=>{
    this.transition=true;
    try{
      if(mode==='running'){
        if(!this.game)this.game=await startServer(this.gameAdmins);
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
  async proposals(){return (await this.db.query(`SELECT p.id,s.title,p.alias,u.name AS author,p.author_id AS "authorId",
    host(source.author_ip) AS "authorIp",p.status,p.moderation,p.yes,p.no,p.expires_at AS "expiresAt",
    player_ban.player_id IS NOT NULL AS "playerBlocked",player_ban.expires_at AS "playerBlockedUntil",
    ip_ban.ip IS NOT NULL AS "ipBlocked",ip_ban.expires_at AS "ipBlockedUntil"
    FROM alias_proposal_results p JOIN alias_proposals source ON source.id=p.id JOIN songs s ON s.id=p.song_id
    JOIN users u ON u.id=p.author_id LEFT JOIN alias_submission_player_bans player_ban ON player_ban.player_id=p.author_id
      AND (player_ban.expires_at IS NULL OR player_ban.expires_at>statement_timestamp())
    LEFT JOIN alias_submission_ip_bans ip_ban ON ip_ban.ip=source.author_ip
      AND (ip_ban.expires_at IS NULL OR ip_ban.expires_at>statement_timestamp())
    ORDER BY p.created_at DESC,p.id`)).rows;}
  moderate(id:string,action:'close'|'revoke'|'reopen'|'delete'){
    return action==='reopen'||action==='delete'?changeAliasProposalLifecycle(this.db,id,action):moderateAliasProposal(this.db,id,action);
  }
}
