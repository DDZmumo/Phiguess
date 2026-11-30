import {Injectable} from '@nestjs/common';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import nodemailer from 'nodemailer';

const entities:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const smtpHost='smtpdm.aliyun.com';
const wordmarkCid='phiguess-wordmark@notify.phiguess.cn';
const wordmarkPath=resolve('apps/server/assets/mail-wordmark.png');

export function verificationEmail(code:string,purpose:string){
  const escape=(value:string)=>value.replace(/[&<>"']/g,character=>entities[character]!);
  const subject='Phiguess 邮箱验证码';
  const text=`你正在申请 Phiguess ${purpose}。验证码为 ${code}，10 分钟内有效。
请在 Phiguess 页面输入验证码。若未发起该操作，可以忽略这封邮件。`;
  const html=`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Phiguess 邮箱验证码</title></head>
<body style="margin:0;background:#eaf0f5;color:#f1f6fa;font-family:-apple-system,BlinkMacSystemFont,'Microsoft YaHei',Arial,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#eaf0f5">
    <tr><td align="center" style="padding:32px 16px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#182431"
        style="max-width:480px;border-collapse:separate;border-top:4px solid #66cee8">
        <tr><td style="padding:20px 23px 0;color:#f7ffff;font-size:18px;font-weight:bold">
          <img src="cid:${wordmarkCid}" alt="Phiguess" width="137" height="40" style="display:block;border:0;width:137px;height:40px;color:#f7ffff">
        </td></tr>
        <tr><td style="padding:16px 28px 0">
          <h1 style="margin:0;color:#f1f6fa;font-size:26px;font-weight:bold;line-height:1.3">邮箱验证码</h1>
          <p style="margin:10px 0 18px;color:#d0dde7;font-size:15px;line-height:1.6">你正在申请 Phiguess ${escape(purpose)}。请在页面输入下方验证码。</p>
        </td></tr>
        <tr><td style="padding:0 28px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#0e1924">
            <tr><td align="center" style="padding:17px 10px;border:1px solid #436477;color:#c8f2ff;font-family:Consolas,Menlo,monospace;font-size:34px;font-weight:bold;line-height:1.2;letter-spacing:5px">${escape(code)}</td></tr>
          </table>
          <p style="margin:12px 0 0;color:#d0dde7;font-size:14px">验证码在 <strong style="color:#f1f6fa">10 分钟</strong>内有效。</p>
        </td></tr>
        <tr><td style="padding:20px 28px 24px;color:#b6c6d3;font-size:13px;line-height:1.55">若未发起该操作，可以忽略这封邮件。</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  return {subject,text,html};
}

@Injectable()
export class AliyunDirectMail {
  private readonly sender=process.env.PHIGUESS_MAIL_SENDER?.trim();
  private readonly password=process.env.PHIGUESS_MAIL_SMTP_PASSWORD;
  private readonly loopback=process.env.PHIGUESS_MAIL_LOOPBACK==='1';
  private readonly transport=this.sender&&this.password?nodemailer.createTransport({
    host:this.loopback?'127.0.0.1':smtpHost,port:this.loopback?1465:465,secure:true,
    tls:{servername:smtpHost},
    auth:{user:this.sender,pass:this.password},
    connectionTimeout:5000,greetingTimeout:5000,socketTimeout:10_000,
    disableFileAccess:true,disableUrlAccess:true,
  }):undefined;

  get ready(){return Boolean(this.transport);}
  async verify(){return this.transport?.verify()??false;}

  async sendCode(email:string,code:string,purpose:string){
    if(!this.transport||!this.sender)throw new Error('Direct Mail is not configured');
    const result=await this.transport.sendMail({
      from:{name:'Phiguess',address:this.sender},
      to:{name:'',address:email},
      ...verificationEmail(code,purpose),
      attachments:[{filename:'phiguess.png',content:await readFile(wordmarkPath),cid:wordmarkCid,contentType:'image/png'}],
    });
    if(result.accepted.length!==1)throw new Error('Direct Mail did not accept the recipient');
  }
}
