import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {Db} from '../../apps/server/src/db';

export async function seedLegacyGuest(db:Db,name:string){
  const id=randomUUID(),token=randomBytes(32).toString('base64url');
  const expiresAt=new Date(Date.now()+30*86400_000);
  await db.transaction(async sql=>{
    await sql.query('INSERT INTO users(id,name) VALUES($1,$2)',[id,name]);
    await sql.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',
      [createHash('sha256').update(token).digest('hex'),id,expiresAt]);
  });
  return {token,expiresAt:expiresAt.toISOString(),user:{id,name,avatarUrl:null,accountType:'guest' as const}};
}
