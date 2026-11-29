import {Router,type Request} from 'express';
import {pipeline} from 'node:stream/promises';
import {z} from 'zod';
import {GuestInput,LoginInput,INFINITY_ROUNDS,UUID} from '../../../../packages/contracts/src';
import {toSimplifiedChinese} from '../../../../packages/game-core/src/simplified-chinese';
import {expandChineseAliases} from '../../../../tools/alias-data';
import {refreshAliases} from '../../../../tools/sync-aliases';
import {aliasKey,aliasText} from '../alias-proposals';
import {AuthService} from '../auth';
import {Db} from '../db';
import {MediaService} from '../media';
import {LibraryService} from '../library';
import {BanDuration,banExpiresAt} from '../moderation-duration';
import {AdminError} from './control';
import {syncViaWorker} from './sync-worker';

const PAGE_SIZES=[10,24,50,100];
const playerSuspended="(u.suspended AND (u.suspended_until IS NULL OR u.suspended_until>statement_timestamp()))";
const search=z.object({q:z.string().max(120).default(''),page:z.coerce.number().int().min(1).max(100000).default(1),filter:z.string().max(30).default(''),
  size:z.coerce.number().int().refine(n=>PAGE_SIZES.includes(n),'Unsupported page size').default(24),chapter:z.string().max(120).default('')});
export function managementCollections(db:Db){
  const router=Router(),auth=new AuthService(db),media=new MediaService(db),library=new LibraryService(db);
  // Chapters come from the player-facing library so the admin groups songs exactly like the in-game collection.
  async function chapterSongs(chapter:string){
    if(!chapter)return null;
    return (await library.catalog()).songs.filter(song=>song.chapter===chapter).map(song=>song.id);
  }
  /**
   * Runs a listing query with $1 = search text, $2 = filter and, when byChapter is set, $3 = song ids of the chosen chapter
   * (NULL for all chapters). Returns one page plus the total so the console can jump to any page.
   */
  async function page(req:Request,sql:string,byChapter=false){
    const {q,page,filter,size,chapter}=search.parse(req.query);
    const params:unknown[]=[q.trim(),filter];
    if(byChapter)params.push(await chapterSongs(chapter));
    const n=params.length;
    const [{rows},count]=await Promise.all([
      db.query(`${sql} LIMIT $${n+1} OFFSET $${n+2}`,[...params,size,(page-1)*size]),
      db.query<{total:number}>(`SELECT count(*)::int AS total FROM (${sql}) counted`,params)]);
    const total=count.rows[0]?.total??0;
    return {rows,page,size,total,pages:Math.max(1,Math.ceil(total/size)),more:page*size<total};
  }
  const inChapter=`($3::uuid[] IS NULL OR s.id=ANY($3::uuid[]))`;
  router.get('/chapters',async(_req,res)=>{
    const {chapters}=await library.catalog();
    res.json(chapters.map(({id,name,group,count})=>({id,name,group,count})));
  });
  router.get('/players',async(req,res)=>res.json(await page(req,`
    SELECT u.id,u.name,u.login_name IS NULL AS guest,${playerSuspended} AS suspended,u.suspended_until,u.created_at,
      (SELECT count(*)::int FROM match_players p WHERE p.user_id=u.id) AS games,
      (SELECT count(*)::int FROM sessions s WHERE s.user_id=u.id AND s.expires_at>now()) AS sessions
    FROM users u WHERE u.deleted_at IS NULL AND (strpos(lower(u.name),lower($1))>0 OR strpos(u.id::text,lower($1))>0)
      AND ($2='' OR ($2='guest' AND u.login_name IS NULL) OR ($2='account' AND u.login_name IS NOT NULL) OR ($2='suspended' AND ${playerSuspended}))
    ORDER BY u.created_at DESC,u.id`)));
  // Every account under an active ban, for the ban list on the players tab.
  router.get('/player-bans',async(_req,res)=>res.json((await db.query(`
    SELECT u.id,u.name,u.login_name IS NULL AS guest,u.suspended_until AS "expiresAt",u.created_at AS "createdAt",
      (SELECT count(*)::int FROM match_players p WHERE p.user_id=u.id) AS games
    FROM users u WHERE u.deleted_at IS NULL AND ${playerSuspended}
    ORDER BY u.suspended_until DESC NULLS FIRST,u.name,u.id`)).rows));
  router.post('/players/:id',async(req,res)=>{
    const id=UUID.parse(req.params.id),input=z.union([GuestInput,z.object({suspended:z.literal(true),duration:BanDuration.default('permanent')}).strict(),z.object({suspended:z.literal(false)}).strict(),
      z.object({password:LoginInput.shape.password}).strict(),z.object({action:z.literal('delete'),expectedName:z.string()}).strict()]).parse(req.body);
    if('name' in input){
      const {name}=GuestInput.parse({name:input.name.normalize('NFKC')});
      if(!await auth.rename(id,name))throw new AdminError(404,'玩家不存在');
    }else if('password' in input)await auth.resetPassword(id,input.password);
    else if('action' in input)await db.transaction(async sql=>{
      const removed=await sql.query(`UPDATE users SET name='已注销玩家',login_name=NULL,password_hash=NULL,
        avatar_key=NULL,suspended=true,suspended_until=NULL,deleted_at=now() WHERE id=$1 AND name=$2 AND deleted_at IS NULL RETURNING id`,[id,input.expectedName]);
      if(!removed.rows.length)throw new AdminError(409,'玩家已变化，请刷新后重试');
      await sql.query('DELETE FROM sessions WHERE user_id=$1',[id]);
      await sql.query('UPDATE match_players SET result_published=false,leaderboard_deleted=true WHERE user_id=$1',[id]);
      await sql.query(`DELETE FROM users u WHERE u.id=$1 AND u.deleted_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM match_players WHERE user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM daily_attempts WHERE user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM alias_proposals WHERE author_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM alias_votes WHERE voter_id=u.id)`,[id]);
    });
    else await db.transaction(async sql=>{
      const until=input.suspended?await banExpiresAt(sql,input.duration):null;
      if(!(await sql.query('UPDATE users SET suspended=$2,suspended_until=$3 WHERE id=$1 AND deleted_at IS NULL RETURNING id',[id,input.suspended,until])).rows.length)throw new AdminError(404,'玩家不存在');
      if(input.suspended)await sql.query('DELETE FROM sessions WHERE user_id=$1',[id]);
    });
    res.json({ok:true});
  });

  // Include each published result so a moderator can also inspect a player's fallback scores.
  const eligible=`m.status='finished' AND m.mode='practice' AND m.round_count=${INFINITY_ROUNDS}
    AND m.health_enabled AND m.difficulty IN ('in','at') AND p.result_published`;
  router.get('/scores',async(req,res)=>res.json(await page(req,`
    SELECT p.match_id AS id,p.user_id,u.name,p.score,p.correct,p.leaderboard_hidden AS hidden,
      m.difficulty,m.round_seconds,m.health_capacity,m.finished_at,m.rules_version
    FROM match_players p JOIN matches m ON m.id=p.match_id JOIN users u ON u.id=p.user_id
    WHERE ${eligible} AND (strpos(lower(u.name),lower($1))>0 OR strpos(m.id::text,lower($1))>0)
      AND ($2='' OR m.difficulty=$2 OR ($2='hidden' AND p.leaderboard_hidden))
    ORDER BY p.score DESC,p.correct DESC,m.created_at DESC,m.id,u.id`)));
  router.post('/scores/:id/:user',async(req,res)=>{
    const change=z.union([z.object({hidden:z.boolean()}).strict(),z.object({score:z.number().int().min(0).max(2147483647)}).strict(),z.object({action:z.literal('delete')}).strict()]).parse(req.body);
    const fields='score' in change?'score=$3':'hidden' in change?'leaderboard_hidden=$3':'leaderboard_deleted=true,result_published=false';
    const params:unknown[]=[UUID.parse(req.params.id),UUID.parse(req.params.user)];
    if('score' in change)params.push(change.score);else if('hidden' in change)params.push(change.hidden);
    const result=await db.query(`UPDATE match_players p SET ${fields} FROM matches m
      WHERE p.match_id=m.id AND p.match_id=$1 AND p.user_id=$2 AND ${eligible} RETURNING p.match_id`,
      params);
    if(!result.rows.length)throw new AdminError(409,'这条成绩已不在公开记录中');
    res.json({ok:true});
  });
  router.get('/artworks',async(req,res)=>res.json(await page(req,`
    SELECT a.id,s.title,a.variant,a.version,s.chapter_name,a.original_preview_key IS NOT NULL AS preview,
      COALESCE(t.illustrator,a.illustrator,'') AS illustrator,COALESCE(t.in_pool,true) AS in_pool
    FROM artworks a JOIN songs s ON s.id=a.song_id LEFT JOIN artwork_settings t USING(song_id,variant)
    WHERE a.active AND a.difficulty='ez' AND s.enabled
      AND strpos(lower(concat_ws(' ',s.title,s.chapter_name,COALESCE(t.illustrator,a.illustrator),a.variant)),lower($1))>0
      AND ($2='' OR ($2='enabled' AND COALESCE(t.in_pool,true)) OR ($2='disabled' AND t.in_pool=false)) AND ${inChapter}
    ORDER BY s.title,s.id,a.variant`,true)));
  router.get('/artworks/:id/image',async(req,res)=>{
    const stream=await media.stream('showcase',UUID.parse(req.params.id));
    if(res.destroyed){stream.destroy();return;}
    res.type('image/webp');
    try{await pipeline(stream,res);}catch(error){
      if(!(res.destroyed&&(error as NodeJS.ErrnoException).code==='ERR_STREAM_PREMATURE_CLOSE'))throw error;
    }
  });
  router.post('/artworks/:id',async(req,res)=>{
    const id=UUID.parse(req.params.id);
    const change=z.union([z.object({illustrator:z.string().trim().max(160)}).strict(),z.object({in_pool:z.boolean()}).strict()]).parse(req.body);
    const credit='illustrator' in change;
    const field=credit?'illustrator':'in_pool';
    const result=await db.query(`INSERT INTO artwork_settings(song_id,variant,${field})
      SELECT song_id,variant,$2 FROM artworks WHERE id=$1 AND difficulty='ez' AND active
      ON CONFLICT(song_id,variant) DO UPDATE SET ${field}=excluded.${field} RETURNING song_id`,
      [id,credit?(change.illustrator||null):change.in_pool]);
    if(!result.rows.length)throw new AdminError(409,'曲绘版本已变化，请刷新');
    res.json({ok:true});
  });
  router.get('/aliases/synced',async(req,res)=>{
    const result=await page(req,`SELECT s.id,s.title,s.aliases,s.composer FROM songs s WHERE s.enabled AND $2=''
      AND (strpos(lower(s.title),lower($1))>0 OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(s.aliases) a WHERE strpos(lower(a),lower($1))>0))
      AND ${inChapter} ORDER BY s.title,s.id`,true);
    for(const row of result.rows)row.aliases=[...new Set<string>(row.aliases)].filter(a=>a!==row.title&&toSimplifiedChinese(a)===a);
    res.json(result);
  });
  let syncing=false;
  router.post('/aliases/sync',async(req,res)=>{
    z.object({}).strict().parse(req.body);
    if(syncing)throw new AdminError(409,'别名同步正在进行');
    syncing=true;
    try{const result=process.env.PHIGUESS_ALIAS_SYNC_WORKER==='1'?await syncViaWorker():await refreshAliases(db);res.json({changed:result.changed,updated:result.updated,commit:result.commit});}
    catch(error){console.error('Phi-Plugin alias sync failed',error);throw new AdminError(502,'上游同步失败，请检查网络及服务端同步日志');}
    finally{syncing=false;}
  });
  router.get('/aliases/community',async(req,res)=>res.json(await page(req,`
    SELECT p.id,s.title,p.alias,u.name AS author,source.submitted_alias FROM alias_proposal_results p
    JOIN alias_proposals source ON source.id=p.id JOIN users u ON u.id=p.author_id JOIN songs s ON s.id=p.song_id
    WHERE p.status='accepted' AND $2='' AND strpos(lower(concat_ws(' ',p.alias,s.title,u.name)),lower($1))>0 AND ${inChapter}
    ORDER BY s.title,p.alias,p.id`,true)));
  router.post('/aliases/community/:id',async(req,res)=>{
    const id=UUID.parse(req.params.id),{alias,previous}=z.object({alias:aliasText,previous:aliasText}).strict().parse(req.body);
    const key=aliasKey(alias);
    if(!key)throw new AdminError(400,'请输入有效别名');
    await db.transaction(async sql=>{
      // Take the song lock in the same order as a new submission to serialize duplicate checks.
      const song=(await sql.query(`SELECT s.id,s.title,s.aliases FROM songs s JOIN alias_proposals p ON s.id=p.song_id
        WHERE p.id=$1 FOR UPDATE OF s`,[id])).rows[0];
      if(!song)throw new AdminError(404,'社区别名不存在');
      await sql.query('SELECT id FROM alias_proposals WHERE id=$1 FOR UPDATE',[id]);
      const row=(await sql.query('SELECT alias,status FROM alias_proposal_results WHERE id=$1',[id])).rows[0]!;
      if(row.status!=='accepted'||row.alias!==previous)throw new AdminError(409,'别名已变化，请刷新后重试');
      if(row.alias===alias)return;
      if([song.title,...song.aliases].some(name=>aliasKey(name)===key))throw new AdminError(409,'该名称已在正式曲名或同步库中');
      if((await sql.query("SELECT id FROM alias_proposal_results WHERE song_id=$1 AND normalized=$2 AND id<>$3 AND status IN ('open','accepted')",[song.id,key,id])).rows.length)
        throw new AdminError(409,'已有相同的社区别名或待投票提案');
      await sql.query('UPDATE alias_proposals SET submitted_alias=COALESCE(submitted_alias,alias),alias=$2,normalized=$3,spellings=$4 WHERE id=$1',
        [id,alias,key,JSON.stringify(expandChineseAliases(alias,[alias]))]);
    });
    res.json({ok:true});
  });
  return router;
}
