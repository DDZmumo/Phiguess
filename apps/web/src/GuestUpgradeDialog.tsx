import {useState,type FormEvent} from 'react';
import {detectLoginMethod,PLAYER_NAME_RESERVED_MESSAGE} from '../../../packages/contracts/src';
import {AccountDialog,AccountDialogActions,AccountField,AccountStep} from './AccountDialog';
import {api,errorMessage} from './api';
import {EmailVerificationFields,useEmailProof} from './EmailVerificationFields';
import {playSound} from './sound';
import {useStore,type Session} from './store';

const deadlineFormat=new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai',year:'numeric',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});

export function GuestUpgradeDialog({session,deadline,onDismiss}:{session:Session;deadline:string;onDismiss:()=>void}){
  const guest=session.user.accountType==='guest';
  const [name,setName]=useState(session.user.name);
  const [password,setPassword]=useState(''),[confirmation,setConfirmation]=useState('');
  const [error,setError]=useState(''),[pending,setPending]=useState(false);
  const proof=useEmailProof();

  async function submit(event:FormEvent){
    event.preventDefault();
    if(pending||proof.sending||guest&&!name.trim())return;
    if(guest&&detectLoginMethod(name)!=='name'){setError(PLAYER_NAME_RESERVED_MESSAGE);return;}
    if(guest&&password!==confirmation){setError('两次密码不一致。');return;}
    setError('');setPending(true);
    const verified={email:proof.email,code:proof.code};
    try{
      const user=await api<Session['user']>(guest?'me/password':'me/email','POST',
        guest?{...verified,name:name.trim(),password}:verified);
      const state=useStore.getState();
      if(state.session?.token===session.token){
        state.setSession({...state.session,user});
        playSound('ui.confirm');
      }
    }catch(error){setError(errorMessage(error));}
    finally{setPending(false);}
  }

  const due=<time dateTime={deadline}>{deadlineFormat.format(new Date(deadline))}</time>;
  const description=guest
    ?'验证邮箱并设置密码后，游客资料和成绩会完整保留到正式账号中。'
    :'为账号绑定邮箱，用于找回密码和接收账号通知。';
  const busy=pending||proof.sending,submitLabel=guest?'保存密码并绑定':'绑定邮箱';
  return <AccountDialog title={guest?'保留游客账号':'绑定邮箱'} kicker={guest?'SECURE GUEST ACCOUNT':'BIND EMAIL'}
    description={description} busy={busy} onClose={onDismiss}
    aside={<dl className="account-dialog-facts">
      <div><dt>UUID</dt><dd><code>{session.user.id}</code></dd></div>
      <div data-tone={guest?'warn':undefined}><dt>{guest?'清理期限':'绑定期限'}</dt><dd>{due}<small>（北京时间）</small></dd></div>
      <p>{guest?'逾期未设置密码的游客账号会被删除。':'到期后完成邮箱验证即可继续游戏。'}</p>
    </dl>}>
    {(close,closing)=>{
      const disabled=busy||closing;
      return <form className="account-dialog-form" onSubmit={submit}>
        <AccountStep index={1} title="验证邮箱"><EmailVerificationFields proof={proof} disabled={disabled}/></AccountStep>
        {guest&&<AccountStep index={2} title="设置登录信息">
          <AccountField label="玩家名" hint="注册后用这个名字登录，不能是邮箱或 UUID 格式">
            <input className="player-id" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={name}
              onChange={event=>setName(event.target.value)} maxLength={24} required disabled={disabled}/>
          </AccountField>
          <div className="account-field-row">
            <AccountField label="新密码"><input name="password" type="password" autoComplete="new-password" placeholder="8–128 个字符" value={password}
              onChange={event=>setPassword(event.target.value)} minLength={8} maxLength={128} required disabled={disabled}/></AccountField>
            <AccountField label="确认新密码"><input name="confirmation" type="password" autoComplete="new-password" placeholder="再输入一次" value={confirmation}
              onChange={event=>setConfirmation(event.target.value)} minLength={8} maxLength={128} required disabled={disabled}/></AccountField>
          </div>
        </AccountStep>}
        <AccountDialogActions cancel="稍后设置" onClose={close}
          submit={pending?'保存中…':submitLabel} disabled={disabled} error={error}/>
      </form>;
    }}
  </AccountDialog>;
}
