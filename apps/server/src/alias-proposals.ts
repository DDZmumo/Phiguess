import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Get,Header,NotFoundException,Param,Post,Req,UseGuards} from '@nestjs/common';
import type {Request} from 'express';
import {z} from 'zod';
import {type AliasProposal,UUID} from '../../../packages/contracts/src';
import {toSimplifiedChinese} from '../../../packages/game-core/src/simplified-chinese';
import {expandChineseAliases} from '../../../tools/alias-data';
import {AuthGuard,type AuthRequest,AuthService} from './auth';
import {Db} from './db';
import {parse} from './http';

export const aliasKey=(name:string)=>toSimplifiedChinese(name.normalize('NFKC')).trim().toLowerCase().replace(/\s+/g,' ');
export const aliasText=z.string().trim().min(1).max(40).regex(/^[^\p{Cc}\p{Cf}]+$/u);
function registered(req:AuthRequest){
  if(req.user.accountType!=='account')throw new ForbiddenException('请先登录注册账号。');
  return req.user.id;
}
@Controller('api/alias-proposals')
export class AliasProposalsController {
  constructor(private readonly db:Db,private readonly auth:AuthService){}
  @Get() @Header('Cache-Control','private, no-store')
  async list(@Req() req:Request){
    const user=req.headers.authorization?await this.auth.authenticate(req.headers.authorization.replace(/^Bearer /,'')):null;
    return (await this.db.query<AliasProposal>(`SELECT p.id,p.song_id AS "songId",p.alias,p.author_id AS "authorId",
      u.name AS author,p.expires_at AS "expiresAt",p.status,p.moderation,p.yes,p.no,COALESCE(v.choice,0) AS "myVote"
      FROM alias_proposal_results p JOIN users u ON u.id=p.author_id JOIN songs s ON s.id=p.song_id
      LEFT JOIN alias_votes v ON v.proposal_id=p.id AND v.voter_id=$1
      WHERE s.enabled ORDER BY (p.status='open') DESC,p.created_at DESC,p.id`,[user?.id??null])).rows;
  }
  @Post() @UseGuards(AuthGuard)
  async submit(@Req() req:AuthRequest,@Body() body:unknown){
    const author=registered(req);
    const {songId,alias}=parse(z.object({songId:UUID,alias:aliasText}),body);
    const key=aliasKey(alias);
    if(!key)throw new BadRequestException('请输入别名。');
    return this.db.transaction(async sql=>{
      const song=(await sql.query('SELECT title,aliases FROM songs WHERE id=$1 AND enabled FOR UPDATE',[songId])).rows[0];
      if(!song)throw new NotFoundException('歌曲不存在。');
      if([song.title,...song.aliases].some(a=>aliasKey(a)===key))throw new ConflictException('这个名称已收录。');
      const existing=(await sql.query("SELECT status FROM alias_proposal_results WHERE song_id=$1 AND normalized=$2 AND status IN ('open','accepted') LIMIT 1",[songId,key])).rows[0];
      if(existing)throw new ConflictException(existing.status==='accepted'?'这个名称已收录。':'这首歌已有相同的别名提案。');
      const spellings=expandChineseAliases(alias,[alias]);
      const result=await sql.query(`INSERT INTO alias_proposals(song_id,author_id,alias,normalized,spellings)
        VALUES ($1,$2,$3,$4,$5) RETURNING id`,[songId,author,alias,key,JSON.stringify(spellings)]);
      const proposal=result.rows[0]!;
      await sql.query('INSERT INTO alias_votes(proposal_id,voter_id,choice) VALUES ($1,$2,1)',[proposal.id,author]);
      return proposal;
    });
  }
  @Post(':id/vote') @UseGuards(AuthGuard)
  async vote(@Req() req:AuthRequest,@Param('id') proposalId:string,@Body() body:unknown){
    const voter=registered(req),id=parse(UUID,proposalId);
    const {choice}=parse(z.object({choice:z.union([z.literal(-1),z.literal(0),z.literal(1)])}),body);
    return this.db.transaction(async sql=>{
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
