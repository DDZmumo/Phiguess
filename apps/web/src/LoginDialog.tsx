import {useState,type FormEvent} from 'react';
import {detectLoginMethod,PLAYER_NAME_RESERVED_MESSAGE} from '../../../packages/contracts/src';
import {AccountDialog,AccountDialogActions,AccountField,AccountStep} from './AccountDialog';
import {api,errorMessage} from './api';
import {EmailVerificationFields,useEmailProof} from './EmailVerificationFields';
import {playSound} from './sound';
import {useStore,type Session} from './store';

type Mode='login'|'register'|'reset';
const methodLabels={email:'邮箱',uuid:'UUID',name:'玩家名'};
const titles={login:'登录',register:'注册',reset:'找回密码'};
const kickers={login:'SIGN IN',register:'CREATE ACCOUNT',reset:'RESET PASSWORD'};
const descriptions={
  login:'在同一个输入框里填写玩家名、绑定的邮箱或 UUID，系统会自动识别。',
  register:'验证邮箱后即可创建账号，成绩、头像和别名投稿都会保存在账号中。',
  reset:'验证账号绑定的邮箱后设置新密码，其他登录中的设备需要重新登录。',
};

export function LoginDialog({onClose}:{onClose:()=>void}){
  const [mode,setMode]=useState<Mode>('login');
  const [identifier,setIdentifier]=useState(''),[name,setName]=useState('');
  const [password,setPassword]=useState(''),[confirmation,setConfirmation]=useState('');
  const [pending,setPending]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
  const proof=useEmailProof(mode==='reset'?'password-reset':'register');
  function changeMode(next:Mode){
    setMode(next);setError('');setNote('');setPassword('');setConfirmation('');proof.reset();
  }
  async function submit(event:FormEvent){
    event.preventDefault();
    if(pending||proof.sending)return;
    if(mode==='register'&&detectLoginMethod(name)!=='name'){setError(PLAYER_NAME_RESERVED_MESSAGE);return;}
    if(mode!=='login'&&password!==confirmation){setError('两次密码不一致。');return;}
    setError('');setNote('');setPending(true);
    try{
      if(mode==='reset'){
        await api('auth/password-reset','POST',{email:proof.email,code:proof.code,password});
        changeMode('login');setIdentifier(proof.email.trim());
        setNote('密码已更新，请用新密码登录。');
      }else{
        const session=mode==='login'
          ?await api<Session>('auth/login','POST',{identifier,password})
          :await api<Session>('auth/register','POST',{name,email:proof.email,code:proof.code,password});
        useStore.getState().setSession(session);
        playSound('ui.confirm');
        onClose();
      }
    }catch(error){setError(errorMessage(error));}
    finally{setPending(false);}
  }
  const detected=detectLoginMethod(identifier);
  const busy=pending||proof.sending,title=mode==='reset'?'重设密码':mode==='register'?'注册':'登录';
  return <AccountDialog title={titles[mode]} kicker={kickers[mode]} description={descriptions[mode]} busy={busy} onClose={onClose}
    aside={mode!=='reset'&&<div className="account-auth-tabs" role="group" aria-label="账号操作">
      <button type="button" disabled={busy} aria-pressed={mode==='login'} onClick={()=>changeMode('login')}><span><b>登录</b><small>已有账号</small></span></button>
      <button type="button" disabled={busy} aria-pressed={mode==='register'} onClick={()=>changeMode('register')}><span><b>注册</b><small>创建新账号</small></span></button>
    </div>}>
    {(close,closing)=>{
      const disabled=busy||closing;
      return <form onSubmit={submit} className="account-dialog-form">
        {mode==='login'?<>
          <AccountField label="账号" hint={identifier.trim()?<span className="account-detected">已识别为 <b>{methodLabels[detected]}</b></span>:'可输入玩家名、绑定的邮箱或 UUID'}>
            <input className={detected==='email'?undefined:'player-id'} type="text" autoComplete="username" inputMode={detected==='email'?'email':'text'}
              placeholder="玩家名 / 邮箱 / UUID" maxLength={254} required spellCheck={false} autoCapitalize="none" value={identifier}
              onChange={event=>{setIdentifier(event.target.value);setError('');}} disabled={disabled}/>
          </AccountField>
          <AccountField label="密码" extra={<button type="button" className="account-dialog-link" disabled={disabled}
            onClick={()=>{if(detected==='email')proof.changeEmail(identifier);changeMode('reset');}}>忘记密码？</button>}>
            <input type="password" autoComplete="current-password" minLength={8} maxLength={128} required placeholder="8–128 个字符"
              value={password} onChange={event=>setPassword(event.target.value)} disabled={disabled}/>
          </AccountField>
        </>:<>
          <AccountStep index={1} title="验证邮箱"><EmailVerificationFields proof={proof} disabled={disabled}/></AccountStep>
          <AccountStep index={2} title={mode==='register'?'账号信息':'设置新密码'}>
            {mode==='register'&&<AccountField label="玩家名" hint="最多 24 个字符，不能是邮箱或 UUID 格式">
              <input className="player-id" autoComplete="username" maxLength={24} required placeholder="你的玩家名"
                value={name} disabled={disabled} onChange={event=>setName(event.target.value)}/>
            </AccountField>}
            <div className="account-field-row">
              <AccountField label="新密码"><input type="password" autoComplete="new-password" minLength={8} maxLength={128} required
                placeholder="8–128 个字符" value={password} onChange={event=>setPassword(event.target.value)} disabled={disabled}/></AccountField>
              <AccountField label="确认新密码"><input type="password" autoComplete="new-password" minLength={8} maxLength={128} required
                placeholder="再输入一次" value={confirmation} onChange={event=>setConfirmation(event.target.value)} disabled={disabled}/></AccountField>
            </div>
          </AccountStep>
        </>}
        <AccountDialogActions cancel={mode==='reset'?'返回登录':'取消'} onClose={mode==='reset'?()=>changeMode('login'):close}
          submit={pending?'请稍候…':title} disabled={disabled} error={error} note={note}/>
      </form>;
    }}
  </AccountDialog>;
}
