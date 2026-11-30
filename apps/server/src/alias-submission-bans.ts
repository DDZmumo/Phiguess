import {ConflictException,NotFoundException} from '@nestjs/common';
import {isIP} from 'node:net';
import {z} from 'zod';
import type {AliasSubmissionBan} from '../../../packages/contracts/src';
import type {Db,Sql} from './db';
import {BanDuration,banExpiresAt} from './moderation-duration';

const scope=z.enum(['player','ip']);
export const AliasSubmissionBanInput=z.discriminatedUnion('blocked',[
  z.object({scope,blocked:z.literal(true),duration:BanDuration}).strict(),
  z.object({scope,blocked:z.literal(false)}).strict(),
]);

export function submissionIp(value:string|undefined){
  const ip=value?.split('%',1)[0];
  if(!ip||!isIP(ip))return null;
  return ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1]??ip;
}

export async function lockSubmissionIp(sql:Sql,ip:string|null){
  if(ip)await sql.query('SELECT pg_advisory_xact_lock(8060641,hashtext(host($1::inet)))',[ip]);
}

export async function activeSubmissionBan(sql:Sql,author:string,ip:string|null):Promise<AliasSubmissionBan|null>{
  const {rows}=await sql.query<{count:number;permanent:boolean|null;expiresAt:Date|null}>(`SELECT count(*)::int AS count,
    bool_or(expires_at IS NULL) AS permanent, max(expires_at) AS "expiresAt"
    FROM (
      SELECT expires_at FROM alias_submission_player_bans WHERE player_id=$1
      UNION ALL
      SELECT expires_at FROM alias_submission_ip_bans WHERE ip=$2::inet
    ) bans WHERE expires_at IS NULL OR expires_at>statement_timestamp()`,[author,ip]);
  const ban=rows[0]!;
  return ban.count?{expiresAt:ban.permanent?null:ban.expiresAt!.getTime()}:null;
}

export async function closeOpenProposals(sql:Sql,matching:'author_id'|'author_ip',target:string){
  const pending=await sql.query<{id:string}>(`SELECT p.id FROM alias_proposals p JOIN alias_proposal_results result USING(id)
    WHERE p.${matching}=$1 AND result.status='open' ORDER BY p.id FOR UPDATE OF p`,[target]);
  if(!pending.rows.length)return 0;
  // Votes and quick reviews also take this row lock. Recheck the status after acquiring it.
  const closed=await sql.query(`INSERT INTO alias_moderation(proposal_id,action)
    SELECT id,'close' FROM alias_proposal_results WHERE id=ANY($1::uuid[]) AND status='open'
    ON CONFLICT (proposal_id) DO NOTHING RETURNING proposal_id`,[pending.rows.map(row=>row.id)]);
  return closed.rows.length;
}

export async function setSubmissionBan(db:Db,id:string,input:z.infer<typeof AliasSubmissionBanInput>){
  return db.transaction(async sql=>{
    const source=(await sql.query<{author:string;ip:string|null}>(`SELECT author_id AS author,host(author_ip) AS ip
      FROM alias_proposals WHERE id=$1`,[id])).rows[0];
    if(!source)throw new NotFoundException('提案不存在');
    const byPlayer=input.scope==='player';
    const target=byPlayer?source.author:source.ip;
    if(target===null)throw new ConflictException('这条提案没有提交 IP 记录');
    if(byPlayer){
      const player=await sql.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE',[target]);
      if(!player.rows.length)throw new NotFoundException('玩家不存在');
    }else await lockSubmissionIp(sql,target);
    const table=byPlayer?'alias_submission_player_bans':'alias_submission_ip_bans';
    const column=byPlayer?'player_id':'ip';
    if(!input.blocked){
      await sql.query(`DELETE FROM ${table} WHERE ${column}=$1`,[target]);
      return {closed:0};
    }
    const expiresAt=await banExpiresAt(sql,input.duration);
    await sql.query(`INSERT INTO ${table}(${column},expires_at) VALUES ($1,$2)
      ON CONFLICT (${column}) DO UPDATE SET expires_at=excluded.expires_at`,[target,expiresAt]);
    return {closed:await closeOpenProposals(sql,byPlayer?'author_id':'author_ip',target)};
  });
}

const active='(b.expires_at IS NULL OR b.expires_at>statement_timestamp())';
/**
 * Active submission bans for the admin console. IP bans list every player who has submitted a proposal from
 * that address, so moderators can see which accounts an IP ban affects.
 */
export async function listSubmissionBans(db:Db){
  const [players,ips]=await Promise.all([
    db.query(`SELECT b.player_id AS id,u.name,b.expires_at AS "expiresAt",
        (SELECT count(*)::int FROM alias_proposals p WHERE p.author_id=b.player_id) AS proposals
      FROM alias_submission_player_bans b JOIN users u ON u.id=b.player_id
      WHERE ${active} ORDER BY b.expires_at DESC NULLS FIRST,u.name,b.player_id`),
    db.query(`SELECT host(b.ip) AS ip,b.expires_at AS "expiresAt",
        COALESCE(json_agg(json_build_object('id',u.id,'name',u.name,'proposals',used.proposals,'lastAt',used.last_at)
          ORDER BY used.last_at DESC) FILTER (WHERE u.id IS NOT NULL),'[]'::json) AS players
      FROM alias_submission_ip_bans b
      LEFT JOIN LATERAL (SELECT author_id,count(*)::int AS proposals,max(created_at) AS last_at
        FROM alias_proposals WHERE author_ip=b.ip GROUP BY author_id) used ON true
      LEFT JOIN users u ON u.id=used.author_id
      WHERE ${active} GROUP BY b.ip,b.expires_at ORDER BY b.expires_at DESC NULLS FIRST,b.ip`)]);
  return {players:players.rows,ips:ips.rows};
}

export const LiftSubmissionBanInput=z.discriminatedUnion('scope',[
  z.object({scope:z.literal('player'),target:z.string().uuid()}).strict(),
  z.object({scope:z.literal('ip'),target:z.string().refine(value=>submissionIp(value)!==null,'Invalid IP')}).strict(),
]);
/** Lifts a ban directly from the ban list, without going through a proposal. */
export async function liftSubmissionBan(db:Db,input:z.infer<typeof LiftSubmissionBanInput>){
  return db.transaction(async sql=>{
    const ip=input.scope==='ip'?submissionIp(input.target):null;
    if(ip)await lockSubmissionIp(sql,ip);
    const result=input.scope==='player'
      ?await sql.query('DELETE FROM alias_submission_player_bans WHERE player_id=$1 RETURNING player_id',[input.target])
      :await sql.query('DELETE FROM alias_submission_ip_bans WHERE ip=$1::inet RETURNING ip',[ip]);
    if(!result.rows.length)throw new NotFoundException('封禁记录不存在或已解除');
  });
}
