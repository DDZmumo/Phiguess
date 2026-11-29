import { CanActivate, ConflictException, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import {promisify} from 'node:util';
import type { Request } from 'express';
import { Db } from './db';
import {assertAllowedText} from './blocked-text';

export interface User { id: string; name: string; avatarUrl?:string|null; accountType?:'guest'|'account' }
const derivePassword=promisify(scrypt);
async function passwordHash(password:string){
  const salt=randomBytes(16).toString('hex');
  const key=await derivePassword(password,salt,64) as Buffer;
  return `scrypt$${salt}$${key.toString('hex')}`;
}
const userColumns=`id,name,CASE WHEN password_hash IS NULL THEN 'guest' ELSE 'account' END AS "accountType",CASE WHEN avatar_key IS NOT NULL THEN '/api/users/'||id||'/avatar?v='||avatar_key END AS "avatarUrl"`;
export type AuthRequest = Request & { user: User };
@Injectable()
export class AuthService {
  constructor(private readonly db: Db) {}
  async createGuest(name: string) {
    assertAllowedText(name,'name');
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 30 * 86400_000);
    await this.db.transaction(async sql => {
      await sql.query('INSERT INTO users(id,name) VALUES($1,$2)', [id, name]);
      await sql.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)', [this.hash(token), id, expiresAt]);
    });
    return { token, expiresAt: expiresAt.toISOString(), user: { id, name, avatarUrl:null,accountType:'guest' as const } };
  }
  async login(name:string,password:string){
    name=name.normalize('NFKC').trim();const loginName=name.toLowerCase();
    let row=(await this.db.query('SELECT id,password_hash FROM users WHERE login_name=$1',[loginName])).rows[0];
    let candidate:string|undefined;
    if(!row){
      assertAllowedText(name,'name');
      candidate=await passwordHash(password);
    }
    return this.db.transaction(async sql=>{
      if(!row){
        const inserted=(await sql.query('INSERT INTO users(id,name,login_name,password_hash) VALUES($1,$2,$3,$4) ON CONFLICT(login_name) DO NOTHING RETURNING id,password_hash',[randomUUID(),name,loginName,candidate])).rows[0];
        row=inserted??(await sql.query('SELECT id,password_hash FROM users WHERE login_name=$1',[loginName])).rows[0];
        if(!row)throw new ConflictException('Please retry login');
      }
      const [format,salt,stored]=String(row.password_hash).split('$');
      if(format!=='scrypt'||!salt||!stored||stored.length!==128)throw new UnauthorizedException('Invalid player name or password');
      const key=await derivePassword(password,salt,64) as Buffer;
      if(!timingSafeEqual(key,Buffer.from(stored,'hex')))throw new UnauthorizedException('Invalid player name or password');
      const account=(await sql.query(`SELECT suspended AND (suspended_until IS NULL OR suspended_until>statement_timestamp()) AS suspended,
        login_name,password_hash FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`,[row.id])).rows[0];
      if(!account||account.password_hash!==row.password_hash||account.login_name!==loginName)throw new UnauthorizedException('Invalid player name or password');
      if(account.suspended)throw new UnauthorizedException('账号已封禁');
      const token=randomBytes(32).toString('base64url'),expiresAt=new Date(Date.now()+30*86400_000);
      await sql.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',[this.hash(token),row.id,expiresAt]);
      const user=(await sql.query<User>(`SELECT ${userColumns} FROM users WHERE id=$1`,[row.id])).rows[0]!;
      return {token,expiresAt:expiresAt.toISOString(),user};
    });
  }
  private hash(token: string) { return createHash('sha256').update(token).digest('hex'); }
  // Last client address per player, kept in memory only so the admin console can show who is playing.
  private readonly addresses=new Map<string,{ip:string;seenAt:string}>();
  noteAddress(userId:string,ip:string|undefined){
    if(!ip)return;
    // Re-insert so iteration order tracks recency, then evict the least recently seen player.
    this.addresses.delete(userId);
    this.addresses.set(userId,{ip:ip.replace(/^::ffff:/,''),seenAt:new Date().toISOString()});
    if(this.addresses.size>20_000)this.addresses.delete(this.addresses.keys().next().value!);
  }
  lastAddress(userId:string){return this.addresses.get(userId)??null;}
  async authenticate(token: unknown): Promise<User> {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new UnauthorizedException();
    const { rows } = await this.db.query<User>(
      `SELECT u.id,u.name,CASE WHEN u.password_hash IS NULL THEN 'guest' ELSE 'account' END AS "accountType",CASE WHEN u.avatar_key IS NOT NULL THEN '/api/users/'||u.id||'/avatar?v='||u.avatar_key END AS "avatarUrl"
        FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.deleted_at IS NULL
        AND (NOT u.suspended OR u.suspended_until<=statement_timestamp())`, [this.hash(token)]);
    if (!rows[0]) throw new UnauthorizedException();
    return rows[0];
  }
  async logout(token: string) { await this.db.query('DELETE FROM sessions WHERE token_hash=$1', [this.hash(token)]); }
  async resetPassword(id:string,password:string){
    const hash=await passwordHash(password);
    return this.db.transaction(async sql=>{
      const changed=await sql.query('UPDATE users SET password_hash=$2 WHERE id=$1 AND login_name IS NOT NULL AND deleted_at IS NULL RETURNING id',[id,hash]);
      if(!changed.rows.length)throw new ConflictException('仅可重置已注册玩家的密码');
      await sql.query('DELETE FROM sessions WHERE user_id=$1',[id]);
    });
  }
  async rename(id:string,name:string) {
    name=name.normalize('NFKC').trim();
    assertAllowedText(name,'name');
    try{const r=await this.db.query('UPDATE users SET name=$2,login_name=CASE WHEN login_name IS NULL THEN NULL ELSE $3 END WHERE id=$1 AND deleted_at IS NULL RETURNING id',[id,name,name.toLowerCase()]);if(!r.rows.length)throw new ConflictException('玩家不存在');}
    catch(error){if((error as {code?:string}).code==='23505')throw new ConflictException('Player name already registered');throw error;}
    return (await this.db.query(`SELECT ${userColumns} FROM users WHERE id=$1`,[id])).rows[0];
  }
}
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    const value = req.headers.authorization;
    req.user = await this.auth.authenticate(value?.startsWith('Bearer ') ? value.slice(7) : undefined);
    // req.ip honours the TRUST_PROXY setting, so proxied deployments record the client address.
    this.auth.noteAddress(req.user.id,req.ip);
    return true;
  }
}
