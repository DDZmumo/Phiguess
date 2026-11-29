import {ConflictException,NotFoundException} from '@nestjs/common';
import type {Db} from './db';
import {aliasKey} from './alias-proposals';

export async function moderateAliasProposal(db:Db,id:string,action:'approve'|'close'|'revoke',moderatorId:string|null=null){
  await db.transaction(async sql=>{
    const locked=await sql.query('SELECT id FROM alias_proposals WHERE id=$1 FOR UPDATE',[id]);
    if(!locked.rows.length)throw new NotFoundException('提案不存在');
    const {rows:[state]}=await sql.query('SELECT status,moderation FROM alias_proposal_results WHERE id=$1',[id]);
    if(state!.moderation===action)return;
    if(state!.status!==(action==='revoke'?'accepted':'open'))throw new ConflictException('提案状态已变化，请刷新');
    await sql.query(`INSERT INTO alias_moderation(proposal_id,action,moderator_id) VALUES($1,$2,$3)
      ON CONFLICT(proposal_id) DO UPDATE SET action=excluded.action,moderator_id=excluded.moderator_id,acted_at=excluded.acted_at`,[id,action,moderatorId]);
  });
}

export type ProposalLifecycleAction='reopen'|'delete';
/**
 * reopen: restarts voting on an accepted or closed/expired proposal. Votes are cleared (the author's own approval
 *   is restored, as on submission) and a fresh 7-day window starts; keeping old votes could re-accept it at once.
 * delete: permanently removes a closed/expired proposal. Its submission is kept in a ledger so the author's daily
 *   quota is not refunded.
 */
export async function changeAliasProposalLifecycle(db:Db,id:string,action:ProposalLifecycleAction){
  await db.transaction(async sql=>{
    const {rows:[proposal]}=await sql.query<{song_id:string;author_id:string;normalized:string;created_at:Date}>(
      'SELECT song_id,author_id,normalized,created_at FROM alias_proposals WHERE id=$1',[id]);
    if(!proposal)throw new NotFoundException('提案不存在');
    // Lock the song first, matching new submissions, so duplicate checks are serialized.
    const {rows:[song]}=await sql.query<{title:string;aliases:string[]}>('SELECT title,aliases FROM songs WHERE id=$1 FOR UPDATE',[proposal.song_id]);
    await sql.query('SELECT id FROM alias_proposals WHERE id=$1 FOR UPDATE',[id]);
    const {rows:[state]}=await sql.query<{status:string}>('SELECT status FROM alias_proposal_results WHERE id=$1',[id]);
    if(action==='delete'){
      if(state!.status!=='expired')throw new ConflictException('只能删除未通过或已关闭的提案');
      await sql.query('INSERT INTO alias_deleted_submissions(author_id,created_at) VALUES($1,$2)',[proposal.author_id,proposal.created_at]);
      await sql.query('DELETE FROM alias_proposals WHERE id=$1',[id]);
      return;
    }
    if(state!.status==='open')throw new ConflictException('提案仍在投票中');
    if(song&&[song.title,...song.aliases].some(name=>aliasKey(name)===proposal.normalized))throw new ConflictException('该名称已在正式曲名或同步库中');
    const duplicate=await sql.query(`SELECT id FROM alias_proposal_results WHERE song_id=$1 AND normalized=$2 AND id<>$3 AND status IN ('open','accepted')`,
      [proposal.song_id,proposal.normalized,id]);
    if(duplicate.rows.length)throw new ConflictException('这首歌已有相同的别名在投票中或已生效');
    await sql.query('DELETE FROM alias_moderation WHERE proposal_id=$1',[id]);
    await sql.query('DELETE FROM alias_votes WHERE proposal_id=$1',[id]);
    await sql.query('INSERT INTO alias_votes(proposal_id,voter_id,choice) VALUES($1,$2,1)',[id,proposal.author_id]);
    await sql.query("UPDATE alias_proposals SET expires_at=statement_timestamp()+interval '168 hours' WHERE id=$1",[id]);
  });
}
