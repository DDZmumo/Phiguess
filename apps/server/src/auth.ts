import { CanActivate, ConflictException, ExecutionContext, Injectable, Optional, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import {promisify} from 'node:util';
import type { Request } from 'express';
import type { LoginMethod, PlayerIdentity } from '../../../packages/contracts/src';
import { detectLoginMethod } from '../../../packages/contracts/src';
import { Db, type Sql } from './db';
import {assertAllowedText} from './blocked-text';
import { guestDeadlineSql } from './guest-retirement';
import { EmailVerification, emailDeadlineSql, requireEmailForPlay } from './email-verification';

export type User = PlayerIdentity;
const derivePassword=promisify(scrypt);
async function passwordHash(password:string){
  const salt=randomBytes(16).toString('hex');
  const key=await derivePassword(password,salt,64) as Buffer;
  return `scrypt$${salt}$${key.toString('hex')}`;
}
const userColumns=`id,name,CASE WHEN password_hash IS NULL THEN 'guest' ELSE 'account' END AS "accountType",CASE WHEN avatar_key IS NOT NULL THEN '/api/users/'||id||'/avatar?v='||avatar_key END AS "avatarUrl"`;
const unbound='password_hash IS NOT NULL AND email IS NULL';
const sessionUserColumns=`${userColumns},CASE WHEN password_hash IS NULL THEN ${guestDeadlineSql} END AS deadline,
  CASE WHEN ${unbound} THEN ${emailDeadlineSql} END AS "emailDeadline",
  email IS NOT NULL AS "emailVerified",
  (${unbound} AND COALESCE(${emailDeadlineSql}<=statement_timestamp(),false)) AS "gameRestricted"`;
type SessionUserRow=User & {deadline:Date|null;emailDeadline:Date|null};
type EmailProof={email:string;code:string};
type Registration=EmailProof & {name:string;password:string};
const loginFields={name:'login_name',uuid:'id',email:'email'};
const passwordPattern=/^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/;
const invalidCredentials=()=>new UnauthorizedException({code:'INVALID_CREDENTIALS',message:'账号或密码不正确。'});
function sessionUser({deadline,emailDeadline,emailVerified,gameRestricted,...user}:SessionUserRow):User {
  if(deadline)return {...user,guestUpgradeDeadline:deadline.toISOString()};
  return {...user,emailVerified:Boolean(emailVerified),
    ...(emailDeadline?{emailBindingDeadline:emailDeadline.toISOString()}:{}),
    ...(gameRestricted?{gameRestricted:true}:{})};
}
function accountConflict(error:unknown):never {
  const pg=error as {code?:string;constraint?:string};
  if(pg.code==='23505'&&pg.constraint==='users_email_key'){
    throw new ConflictException({code:'EMAIL_ALREADY_BOUND',message:'此邮箱已绑定其他账号。'});
  }
  if(pg.code==='23505'&&pg.constraint==='users_login_name_key')throw new ConflictException('Player name already registered');
  throw error;
}
export type AuthRequest = Request & { user: User };
@Injectable()
export class AuthService {
  constructor(private readonly db: Db,@Optional() private readonly emails?:EmailVerification) {}
  private verification(){
    if(!this.emails)throw new ServiceUnavailableException('邮箱验证暂时不可用。');
    return this.emails;
  }
  /**
   * Without an explicit method the identifier is classified as a UUID, an email or a player name. Older accounts
   * may still have names shaped like an email or UUID, so those fall back to a player-name lookup.
   */
  async login(identifier:string,password:string,method?:LoginMethod){
    if(method)return this.loginWith(identifier,password,method);
    const detected=detectLoginMethod(identifier);
    try{return await this.loginWith(identifier,password,detected);}
    catch(error){
      if(detected==='name'||!(error instanceof UnauthorizedException)||(error.getResponse() as {code?:string})?.code!=='INVALID_CREDENTIALS')throw error;
      return this.loginWith(identifier,password,'name');
    }
  }
  private async loginWith(identifier:string,password:string,method:LoginMethod){
    const column=loginFields[method];
    const value=(method==='name'?identifier.normalize('NFKC'):identifier).trim().toLowerCase();
    const {rows:[row]}=await this.db.query<{id:string;password_hash:string}>(`SELECT id,password_hash FROM users
      WHERE ${column}=$1 AND password_hash IS NOT NULL AND deleted_at IS NULL`,[value]);
    const parsed=passwordPattern.exec(row?.password_hash??'');
    const key=await derivePassword(password,parsed?.[1]??'phiguess-login-default-salt',64) as Buffer;
    if(!row||!parsed?.[2]||!timingSafeEqual(key,Buffer.from(parsed[2],'hex')))throw invalidCredentials();
    return this.db.transaction(async sql=>{
      const {rows:[account]}=await sql.query<{suspended:boolean;password_hash:string}>(`SELECT
        suspended AND (suspended_until IS NULL OR suspended_until>statement_timestamp()) AS suspended,password_hash
        FROM users WHERE id=$1 AND ${column}=$2 AND deleted_at IS NULL FOR UPDATE`,[row.id,value]);
      if(!account||account.password_hash!==row.password_hash)throw invalidCredentials();
      if(account.suspended)throw new UnauthorizedException('账号已封禁');
      return this.issueSession(sql,row.id);
    });
  }
  private async issueSession(sql:Sql,id:string){
    const token=randomBytes(32).toString('base64url'),expiresAt=new Date(Date.now()+30*86400_000);
    await sql.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',[this.hash(token),id,expiresAt]);
    const user=(await sql.query<SessionUserRow>(`SELECT ${sessionUserColumns} FROM users WHERE id=$1`,[id])).rows[0]!;
    return {token,expiresAt:expiresAt.toISOString(),user:sessionUser(user)};
  }
  requestEmailCode(email:string,purpose:'register'|'password-reset'|'bind',user?:User){
    if(user?.emailVerified)throw new ConflictException('当前账号已绑定邮箱。');
    return this.verification().send(email,purpose,user?.id??null);
  }
  async register({name,password,email,code}:Registration){
    name=name.normalize('NFKC').trim();
    assertAllowedText(name,'name');
    try{
      return await this.verification().consume(email,'register',null,code,async sql=>{
        const id=randomUUID(),hash=await passwordHash(password);
        await sql.query('INSERT INTO users(id,name,login_name,password_hash,email) VALUES($1,$2,$3,$4,$5)',
          [id,name,name.toLowerCase(),hash,email]);
        return this.issueSession(sql,id);
      });
    }catch(error){return accountConflict(error);}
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
  async authenticateOptional(authorization:string|undefined):Promise<User|null>{
    if(!authorization?.startsWith('Bearer '))return null;
    try{return await this.authenticate(authorization.slice(7));}
    catch(error){if(error instanceof UnauthorizedException)return null;throw error;}
  }
  async authenticate(token: unknown): Promise<User> {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new UnauthorizedException();
    const { rows } = await this.db.query<SessionUserRow>(
      `SELECT ${sessionUserColumns}
        FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.deleted_at IS NULL
        AND (NOT u.suspended OR u.suspended_until<=statement_timestamp())
        AND (u.password_hash IS NOT NULL OR statement_timestamp()<${guestDeadlineSql})`, [this.hash(token)]);
    if (!rows[0]) throw new UnauthorizedException();
    return sessionUser(rows[0]);
  }
  async upgradeGuest(id:string,{name,password,email,code}:Registration):Promise<User> {
    name=name.normalize('NFKC').trim();
    assertAllowedText(name,'name');
    try{
      return await this.verification().consume(email,'bind',id,code,async sql=>{
        const hash=await passwordHash(password);
        const {rows:[user]}=await sql.query<SessionUserRow>(`UPDATE users SET name=$2,login_name=$3,password_hash=$4,email=$5
          WHERE id=$1 AND password_hash IS NULL AND deleted_at IS NULL
          AND (NOT suspended OR suspended_until<=statement_timestamp())
          AND statement_timestamp()<${guestDeadlineSql}
          RETURNING ${sessionUserColumns}`,[id,name,name.toLowerCase(),hash,email]);
        if(!user)throw new ConflictException('当前游客账号无法设置密码，请刷新页面。');
        return sessionUser(user);
      });
    }catch(error){return accountConflict(error);}
  }
  async bindEmail(id:string,{email,code}:EmailProof):Promise<User>{
    try{
      return await this.verification().consume(email,'bind',id,code,async sql=>{
        const {rows:[user]}=await sql.query<SessionUserRow>(`UPDATE users SET email=$2
          WHERE id=$1 AND password_hash IS NOT NULL AND email IS NULL AND deleted_at IS NULL
          AND (NOT suspended OR suspended_until<=statement_timestamp())
          RETURNING ${sessionUserColumns}`,[id,email]);
        if(!user)throw new ConflictException('当前账号无法绑定邮箱，请刷新页面。');
        return sessionUser(user);
      });
    }catch(error){return accountConflict(error);}
  }
  async resetForgottenPassword({email,code,password}:EmailProof & {password:string}){
    return this.verification().consume(email,'password-reset',null,code,async sql=>{
      const hash=await passwordHash(password);
      const {rows:[account]}=await sql.query<{id:string}>(`UPDATE users SET password_hash=$2
        WHERE email=$1 AND deleted_at IS NULL RETURNING id`,[email,hash]);
      if(!account)throw invalidCredentials();
      await sql.query('DELETE FROM sessions WHERE user_id=$1',[account.id]);
      return {ok:true};
    });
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
    try{
      const {rows}=await this.db.query<SessionUserRow>(`UPDATE users SET name=$2,login_name=CASE WHEN login_name IS NULL THEN NULL ELSE $3 END
        WHERE id=$1 AND deleted_at IS NULL RETURNING ${sessionUserColumns}`,[id,name,name.toLowerCase()]);
      if(!rows[0])throw new ConflictException('玩家不存在');
      return sessionUser(rows[0]);
    }
    catch(error){if((error as {code?:string}).code==='23505')throw new ConflictException('Player name already registered');throw error;}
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

@Injectable()
export class GameEmailGuard implements CanActivate {
  canActivate(context:ExecutionContext){
    requireEmailForPlay(context.switchToHttp().getRequest<AuthRequest>().user);
    return true;
  }
}
