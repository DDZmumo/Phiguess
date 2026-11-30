import type { Sql } from './db';

// Keep anonymous references when existing matches or community votes still point at the player.
export async function removePlayers(sql:Sql,condition:string,params:unknown[]=[]):Promise<number>{
  const {rows}=await sql.query<{id:string}>(`UPDATE users SET name='已注销玩家',login_name=NULL,password_hash=NULL,email=NULL,
    avatar_key=NULL,suspended=true,suspended_until=NULL,deleted_at=now()
    WHERE deleted_at IS NULL AND (${condition}) RETURNING id`,params);
  if(!rows.length)return 0;
  const ids=rows.map(row=>row.id);
  await sql.query('DELETE FROM sessions WHERE user_id=ANY($1::uuid[])',[ids]);
  await sql.query('DELETE FROM email_verification_codes WHERE owner_id=ANY($1::uuid[])',[ids]);
  await sql.query('UPDATE match_players SET result_published=false,leaderboard_deleted=true WHERE user_id=ANY($1::uuid[])',[ids]);
  await sql.query(`DELETE FROM users u WHERE u.id=ANY($1::uuid[]) AND u.deleted_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM match_players WHERE user_id=u.id)
    AND NOT EXISTS (SELECT 1 FROM daily_attempts WHERE user_id=u.id)
    AND NOT EXISTS (SELECT 1 FROM alias_proposals WHERE author_id=u.id)
    AND NOT EXISTS (SELECT 1 FROM alias_votes WHERE voter_id=u.id)`,[ids]);
  return ids.length;
}
