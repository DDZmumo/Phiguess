import {useEffect,useState} from 'react';
import {GuestUpgradeDialog} from './GuestUpgradeDialog';
import type {Session} from './store';

const reminderInterval=6*60*60*1000;
const localReminders=new Map<string,number>();

function nextReminder(key:string){
  const local=localReminders.get(key)??0;
  try{
    const saved=Number(localStorage.getItem(key));
    return Number.isFinite(saved)?Math.max(saved,local):local;
  }catch{return local;}
}

function postpone(key:string,now:number){
  const next=now+reminderInterval;
  localReminders.set(key,next);
  try{localStorage.setItem(key,String(next));}catch{/* Keep the reminder for this page if storage is unavailable. */}
}

function remainingText(deadline:number,now:number){
  const seconds=Math.max(0,Math.ceil((deadline-now)/1000));
  const days=Math.floor(seconds/86400);
  const clock=[Math.floor(seconds/3600)%24,Math.floor(seconds/60)%60,seconds%60]
    .map(value=>String(value).padStart(2,'0')).join(':');
  return days?`${days} 天 ${clock}`:clock;
}

export function GuestUpgradeReminder({session,deadline,autoEnabled,entryDelay}:{
  session:Session; deadline:string; autoEnabled:boolean; entryDelay:number;
}){
  const guest=session.user.accountType==='guest';
  const key=`${guest?'phiguess-guest-password-reminder':'phiguess-email-binding-reminder'}:${session.user.id}`;
  const expiresAt=Date.parse(deadline);
  const [now,setNow]=useState(Date.now);
  const [open,setOpen]=useState(false);

  useEffect(()=>{
    if(!Number.isFinite(expiresAt))return;
    const timer=window.setInterval(()=>{
      const current=Date.now();
      setNow(current);
      if(current>=expiresAt)window.clearInterval(timer);
    },1000);
    return()=>window.clearInterval(timer);
  },[expiresAt]);

  useEffect(()=>{
    if(!autoEnabled||open||!Number.isFinite(expiresAt))return;
    const enteredAt=Date.now()+entryDelay;
    let timer:number|undefined;
    function check(){
      window.clearTimeout(timer);
      const current=Date.now();
      const next=Math.max(enteredAt,nextReminder(key));
      if(document.hidden||guest&&(current>=expiresAt||next>=expiresAt))return;
      if(next>current){
        timer=window.setTimeout(check,next-current);
        return;
      }
      postpone(key,current);
      setOpen(true);
    }
    const sync=(event:StorageEvent)=>{if(event.key===key||event.key===null)check();};
    check();
    window.addEventListener('storage',sync);
    document.addEventListener('visibilitychange',check);
    return()=>{
      window.clearTimeout(timer);
      window.removeEventListener('storage',sync);
      document.removeEventListener('visibilitychange',check);
    };
  },[autoEnabled,entryDelay,expiresAt,guest,key,open]);

  if(!Number.isFinite(expiresAt))return null;
  const canUpgrade=!guest||now<expiresAt;
  return <div className="hub-guest-password">
    <div className="hub-guest-countdown">
      <span>{guest?'账号清理倒计时':'邮箱绑定倒计时'}</span>
      <strong role="timer">{now>=expiresAt&&!guest?'已到期':remainingText(expiresAt,now)}</strong>
    </div>
    <button type="button" className="slant white small" disabled={!canUpgrade} onClick={()=>{
      const current=Date.now();
      if(guest&&current>=expiresAt)return;
      postpone(key,current);
      setOpen(true);
    }}><span>{guest?'设置密码':'绑定邮箱'}</span></button>
    {open&&canUpgrade&&<GuestUpgradeDialog session={session} deadline={deadline} onDismiss={()=>{
      const current=Date.now();
      if(nextReminder(key)<=current)postpone(key,current);
      setOpen(false);
    }}/>}
  </div>;
}
