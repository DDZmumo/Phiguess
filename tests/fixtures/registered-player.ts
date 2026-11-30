import {randomBytes,randomUUID,scryptSync} from 'node:crypto';
import type {Db} from '../../apps/server/src/db';

export async function seedRegisteredPlayer(db:Db,name:string,password='fixture-password',email:string|null=null){
  const id=randomUUID(),salt=randomBytes(16).toString('hex');
  const hash=`scrypt$${salt}$${scryptSync(password,salt,64).toString('hex')}`;
  name=name.normalize('NFKC').trim();
  await db.query('INSERT INTO users(id,name,login_name,password_hash,email) VALUES($1,$2,$3,$4,$5)',
    [id,name,name.toLowerCase(),hash,email?.toLowerCase()??null]);
  return id;
}
