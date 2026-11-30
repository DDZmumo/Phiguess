import {useEffect,useState} from 'react';
import {EmailAddress} from '../../../packages/contracts/src';
import {api,errorMessage} from './api';
import {AccountField} from './AccountDialog';

export function useEmailProof(purpose?:'register'|'password-reset'){
  const [email,setEmail]=useState(''),[code,setCode]=useState('');
  const [sending,setSending]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const [cooldown,setCooldown]=useState<{email:string;until:number}|null>(null),[now,setNow]=useState(Date.now);
  useEffect(()=>{
    if(!cooldown)return;
    const timer=window.setInterval(()=>{
      const current=Date.now();
      setNow(current);
      if(current>=cooldown.until)window.clearInterval(timer);
    },1000);
    return()=>window.clearInterval(timer);
  },[cooldown]);
  const parsed=EmailAddress.safeParse(email);
  const seconds=parsed.success&&cooldown?.email===parsed.data?Math.max(0,Math.ceil((cooldown.until-now)/1000)):0;
  async function send(){
    if(sending||seconds||!parsed.success)return;
    const address=parsed.data;
    setSending(true);setCode('');setError('');setNotice('');
    try{
      const {retryAfter}=await api<{retryAfter:number}>(purpose?'auth/email-code':'me/email-code','POST',
        purpose?{email:address,purpose}:{email:address});
      const timestamp=Date.now();
      setNow(timestamp);setCooldown({email:address,until:timestamp+retryAfter*1000});
      setNotice('验证码请求已受理，请检查邮箱。');
    }catch(error){setError(errorMessage(error));}
    finally{setSending(false);}
  }
  const reset=()=>{setCode('');setError('');setNotice('');};
  return {
    email,code,setCode,send,sending,notice,error,seconds,canSend:parsed.success,
    reset,
    changeEmail:(value:string)=>{setEmail(value);reset();},
  };
}

export function EmailVerificationFields({proof,disabled}:{proof:ReturnType<typeof useEmailProof>;disabled:boolean}){
  return <div className="account-email-fields">
    <AccountField label="邮箱">
      <span className="account-inline">
        <input type="email" autoComplete="email" maxLength={254} required placeholder="name@example.com" value={proof.email}
          onChange={event=>proof.changeEmail(event.target.value)} disabled={disabled||proof.sending}/>
        <button className="account-code-button" type="button" onClick={()=>void proof.send()}
          disabled={disabled||proof.sending||!proof.canSend||proof.seconds>0}>
          <span>{proof.sending?'正在发送…':proof.seconds>0?`${proof.seconds} 秒后重发`:'发送验证码'}</span>
        </button>
      </span>
    </AccountField>
    <AccountField label="验证码" hint={proof.error?undefined:proof.notice||'6 位数字，发送后请查收邮箱'}>
      <input className="account-code-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required
        placeholder="······" value={proof.code} onChange={event=>proof.setCode(event.target.value.replace(/[^0-9]/g,''))} disabled={disabled}/>
    </AccountField>
    {proof.error&&<p className="account-dialog-error" role="alert">{proof.error}</p>}
  </div>;
}
