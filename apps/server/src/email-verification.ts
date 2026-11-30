import {BadRequestException,ForbiddenException,HttpException,HttpStatus,Injectable,ServiceUnavailableException} from '@nestjs/common';
import {createHmac,randomInt,randomUUID,timingSafeEqual} from 'node:crypto';
import type {PlayerIdentity} from '../../../packages/contracts/src';
import {AliyunDirectMail} from './aliyun-direct-mail';
import {Db,type Sql} from './db';

export const emailDeadlineSql='(SELECT deadline FROM account_email_requirement)';
const resendAfterSeconds=60;
const mailPurposes={register:'注册',bind:'绑定邮箱','password-reset':'重设密码'};
type EmailPurpose=keyof typeof mailPurposes;

export function requireEmailForPlay(user:PlayerIdentity){
  if(user.gameRestricted)throw new ForbiddenException({code:'EMAIL_BIND_REQUIRED',message:'请绑定邮箱后继续游戏。'});
}

function unavailable(){
  return new ServiceUnavailableException({code:'EMAIL_DELIVERY_UNAVAILABLE',message:'暂时无法发送邮箱验证码，请稍后重试。'});
}

@Injectable()
export class EmailVerification {
  constructor(private readonly db:Db,private readonly mail:AliyunDirectMail){}

  private digest(generation:string,ownerId:string|null,email:string,purpose:EmailPurpose,code:string){
    const secret=process.env.PHIGUESS_EMAIL_CODE_SECRET;
    if(!secret||Buffer.byteLength(secret)<32)throw unavailable();
    return createHmac('sha256',secret).update(JSON.stringify([generation,ownerId,email,purpose,code])).digest();
  }

  async send(email:string,purpose:EmailPurpose,ownerId:string|null){
    if(!this.mail.ready)throw unavailable();
    const code=String(randomInt(1_000_000)).padStart(6,'0'),generation=randomUUID();
    const digest=this.digest(generation,ownerId,email,purpose,code);
    const claimed=await this.db.transaction(async sql=>{
      await sql.query("DELETE FROM email_verification_codes WHERE sent_at<statement_timestamp()-interval '2 days'");
      const exists=(await sql.query('SELECT 1 FROM users WHERE email=$1 AND deleted_at IS NULL',[email])).rows.length>0;
      const send=purpose==='password-reset'?exists:!exists;
      const {rows}=await sql.query(`INSERT INTO email_verification_codes(email,owner_id,purpose,generation,digest)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(email) DO UPDATE SET owner_id=$2,purpose=$3,generation=$4,digest=$5,attempts=0,sent_at=EXCLUDED.sent_at,
          window_started_at=CASE WHEN email_verification_codes.window_started_at<=EXCLUDED.sent_at-interval '24 hours'
            THEN EXCLUDED.sent_at ELSE email_verification_codes.window_started_at END,
          sends=CASE WHEN email_verification_codes.window_started_at<=EXCLUDED.sent_at-interval '24 hours'
            THEN 1 ELSE email_verification_codes.sends+1 END
        WHERE email_verification_codes.sent_at<=EXCLUDED.sent_at-interval '60 seconds'
          AND (email_verification_codes.sends<12 OR email_verification_codes.window_started_at<=EXCLUDED.sent_at-interval '24 hours')
        RETURNING generation`,[email,ownerId,purpose,generation,send?digest:null]);
      return rows.length?{send}:null;
    });
    if(!claimed)throw new HttpException({code:'EMAIL_CODE_RATE_LIMIT',message:'验证码请求过于频繁，请稍后再试。'},HttpStatus.TOO_MANY_REQUESTS);
    if(claimed.send)try{
      await this.mail.sendCode(email,code,mailPurposes[purpose]);
    }catch{
      await this.db.query('UPDATE email_verification_codes SET digest=NULL WHERE email=$1 AND generation=$2',[email,generation]);
      throw unavailable();
    }
    return {retryAfter:resendAfterSeconds};
  }

  async consume<T>(email:string,purpose:EmailPurpose,ownerId:string|null,code:string,action:(sql:Sql)=>Promise<T>):Promise<T>{
    const result=await this.db.transaction(async sql=>{
      const {rows:[row]}=await sql.query<{generation:string;digest:Buffer}>(`SELECT generation,digest FROM email_verification_codes
        WHERE email=$1 AND owner_id IS NOT DISTINCT FROM $2::uuid AND purpose=$3 AND digest IS NOT NULL AND attempts<5
          AND sent_at>statement_timestamp()-interval '10 minutes' FOR UPDATE`,[email,ownerId,purpose]);
      if(!row)return {valid:false} as const;
      const expected=this.digest(row.generation,ownerId,email,purpose,code);
      if(!timingSafeEqual(row.digest,expected)){
        await sql.query('UPDATE email_verification_codes SET attempts=attempts+1 WHERE email=$1',[email]);
        return {valid:false} as const;
      }
      const value=await action(sql);
      await sql.query('UPDATE email_verification_codes SET digest=NULL WHERE email=$1',[email]);
      return {valid:true,value} as const;
    });
    if(!result.valid)throw new BadRequestException({code:'EMAIL_CODE_INVALID',message:'验证码错误或已过期，请重新获取。'});
    return result.value;
  }
}
