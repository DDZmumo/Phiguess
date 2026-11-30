import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Get,Header,HttpException,HttpStatus,Inject,NotFoundException,Optional,Param,Post,Req,UnauthorizedException,UseGuards} from '@nestjs/common';
import type {Request} from 'express';
import {z} from 'zod';
import {ALIAS_DAILY_SUBMISSION_LIMIT as DAILY_LIMIT,type AliasProposal,type AliasProposalAccess,type AliasSubmissionQuota,UUID} from '../../../packages/contracts/src';
import {toSimplifiedChinese} from '../../../packages/game-core/src/simplified-chinese';
import {expandChineseAliases} from '../../../tools/alias-data';
import {AuthGuard,type AuthRequest,AuthService} from './auth';
import {Db,type Sql} from './db';
import {parse} from './http';
import {changeAliasProposalLifecycle,moderateAliasProposal} from './alias-moderation';
import {activeSubmissionBan,lockSubmissionIp,submissionIp} from './alias-submission-bans';
import {assertAllowedText} from './blocked-text';
import {GAME_ADMINS} from './game-admins';

export const aliasKey=(name:string)=>toSimplifiedChinese(name.normalize('NFKC')).trim().toLowerCase().replace(/\s+/g,' ');
export const aliasText=z.string().trim().min(1).max(40).regex(/^[^\p{Cc}\p{Cf}]+$/u);
function registered(req:AuthRequest){
  if(req.user.accountType!=='account')throw new ForbiddenException('请先登录注册账号。');
  return req.user.id;
}
async function submissionQuota(sql:Sql,author:string):Promise<{createdAt:Date;quota:AliasSubmissionQuota}>{
  const {rows}=await sql.query<{createdAt:Date;resetAt:Date;used:number}>(`WITH bounds AS (
    SELECT date_trunc('day',statement_timestamp() AT TIME ZONE 'Asia/Shanghai') AS start_at
  ) SELECT statement_timestamp() AS "createdAt", (start_at+interval '1 day') AT TIME ZONE 'Asia/Shanghai' AS "resetAt",
    (SELECT count(*)::int FROM (
      SELECT created_at FROM alias_proposals WHERE author_id=$1
      UNION ALL SELECT created_at FROM alias_deleted_submissions WHERE author_id=$1
    ) submitted WHERE created_at>=start_at AT TIME ZONE 'Asia/Shanghai'
      AND created_at<(start_at+interval '1 day') AT TIME ZONE 'Asia/Shanghai') AS used
  FROM bounds`,[author]);
  const {createdAt,resetAt,used}=rows[0]!;
  return {createdAt,quota:{limit:DAILY_LIMIT,remaining:Math.max(0,DAILY_LIMIT-used),serverNow:createdAt.getTime(),resetsAt:resetAt.getTime()}};
}
@Controller('api/alias-proposals')
export class AliasProposalsController {
  constructor(private readonly db:Db,private readonly auth:AuthService,
    @Optional() @Inject(GAME_ADMINS) private readonly moderators:ReadonlySet<string>=new Set()){}
  @Get() @Header('Cache-Control','private, no-store')
  async list(@Req() req:Request){
    const user=await this.auth.authenticateOptional(req.headers.authorization);
    return (await this.db.query<AliasProposal>(`SELECT p.id,p.song_id AS "songId",p.alias,p.author_id AS "authorId",
      u.name AS author,p.expires_at AS "expiresAt",p.status,p.moderation,p.yes,p.no,COALESCE(v.choice,0) AS "myVote"
      FROM alias_proposal_results p JOIN users u ON u.id=p.author_id JOIN songs s ON s.id=p.song_id
      LEFT JOIN alias_votes v ON v.proposal_id=p.id AND v.voter_id=$1
      WHERE s.enabled ORDER BY (p.status='open') DESC,p.created_at DESC,p.id`,[user?.id??null])).rows;
  }
  @Get('access') @Header('Cache-Control','private, no-store') @UseGuards(AuthGuard)
  async access(@Req() req:AuthRequest):Promise<AliasProposalAccess>{
    const user=registered(req);
    const [{quota},ban]=await Promise.all([submissionQuota(this.db,user),activeSubmissionBan(this.db,user,submissionIp(req.ip))]);
    return {quota,ban,canModerate:this.moderators.has(user)};
  }
  @Post() @UseGuards(AuthGuard)
  async submit(@Req() req:AuthRequest,@Body() body:unknown){
    const author=registered(req);
    const ip=submissionIp(req.ip);
    const {songId,alias}=parse(z.object({songId:UUID,alias:aliasText}),body);
    assertAllowedText(alias,'alias');
    const key=aliasKey(alias);
    if(!key)throw new BadRequestException('请输入别名。');
    return this.db.transaction(async sql=>{
      // Serialize this account's submissions across songs without blocking foreign-key checks on votes.
      const account=await sql.query(`SELECT id FROM users WHERE id=$1 AND password_hash IS NOT NULL
        AND (NOT suspended OR suspended_until<=statement_timestamp()) AND deleted_at IS NULL FOR NO KEY UPDATE`,[author]);
      if(!account.rows.length)throw new UnauthorizedException();
      await lockSubmissionIp(sql,ip);
      const ban=await activeSubmissionBan(sql,author,ip);
      if(ban)throw new ForbiddenException({code:'ALIAS_SUBMISSION_BANNED',message:'当前账号或网络已被暂停投稿。',ban});
      const song=(await sql.query('SELECT title,aliases FROM songs WHERE id=$1 AND enabled FOR UPDATE',[songId])).rows[0];
      if(!song)throw new NotFoundException('歌曲不存在。');
      if([song.title,...song.aliases].some(a=>aliasKey(a)===key))throw new ConflictException('这个名称已收录。');
      const existing=(await sql.query("SELECT status FROM alias_proposal_results WHERE song_id=$1 AND normalized=$2 AND status IN ('open','accepted') LIMIT 1",[songId,key])).rows[0];
      if(existing)throw new ConflictException(existing.status==='accepted'?'这个名称已收录。':'这首歌已有相同的别名提案。');
      const {createdAt,quota}=await submissionQuota(sql,author);
      if(!quota.remaining)throw new HttpException({code:'ALIAS_SUBMISSION_LIMIT',message:`今日投稿次数已用完（每天最多 ${DAILY_LIMIT} 次）。`,quota},HttpStatus.TOO_MANY_REQUESTS);
      const spellings=expandChineseAliases(alias,[alias]);
      const result=await sql.query<{id:string}>(`INSERT INTO alias_proposals(song_id,author_id,alias,normalized,spellings,created_at,expires_at,author_ip)
        VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$6::timestamptz+interval '168 hours',$7) RETURNING id`,[songId,author,alias,key,JSON.stringify(spellings),createdAt,ip]);
      const proposal=result.rows[0]!;
      await sql.query('INSERT INTO alias_votes(proposal_id,voter_id,choice) VALUES ($1,$2,1)',[proposal.id,author]);
      return proposal;
    });
  }
  @Post(':id/moderate') @UseGuards(AuthGuard)
  async moderate(@Req() req:AuthRequest,@Param('id') proposalId:string,@Body() body:unknown){
    const moderator=registered(req);
    if(!this.moderators.has(moderator))throw new ForbiddenException('没有别名审核权限。');
    const id=parse(UUID,proposalId);
    const {action}=parse(z.object({action:z.enum(['approve','close','revoke','reopen','delete'])}).strict(),body);
    if(action==='reopen'||action==='delete')await changeAliasProposalLifecycle(this.db,id,action);
    else await moderateAliasProposal(this.db,id,action,moderator);
    return {ok:true};
  }
  @Post(':id/vote') @UseGuards(AuthGuard)
  async vote(@Req() req:AuthRequest,@Param('id') proposalId:string,@Body() body:unknown){
    const voter=registered(req),id=parse(UUID,proposalId);
    const {choice}=parse(z.object({choice:z.union([z.literal(-1),z.literal(0),z.literal(1)])}),body);
    return this.db.transaction(async sql=>{
      const user=await sql.query(`SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL
        AND (NOT suspended OR suspended_until<=statement_timestamp()) FOR NO KEY UPDATE`,[voter]);
      if(!user.rows.length)throw new UnauthorizedException();
      const locked=(await sql.query('SELECT author_id FROM alias_proposals WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!locked)throw new NotFoundException('提案不存在。');
      const state=(await sql.query('SELECT status FROM alias_proposal_results WHERE id=$1',[id])).rows[0]!;
      if(state.status!=='open')throw new ConflictException('投票已结束。');
      if(choice===0)await sql.query('DELETE FROM alias_votes WHERE proposal_id=$1 AND voter_id=$2',[id,voter]);
      else await sql.query(`INSERT INTO alias_votes(proposal_id,voter_id,choice) VALUES($1,$2,$3)
        ON CONFLICT(proposal_id,voter_id) DO UPDATE SET choice=excluded.choice`,[id,voter,choice]);
      return {ok:true};
    });
  }
}
