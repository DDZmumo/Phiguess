import {useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {useReducedMotion} from './hooks';
import {playSound} from './sound';
import './account-dialog.css';

/**
 * Shared shell for sign-in, registration, password reset and account upgrades: a Phigros-style band with
 * an explanatory aside on the left and the form on the right.
 */
export function AccountDialog({title,kicker,detail,description,aside,busy,onClose,children}:{
  title:string; kicker?:string; detail?:ReactNode; description?:ReactNode; aside?:ReactNode; busy:boolean; onClose:()=>void;
  children:(close:()=>void,closing:boolean)=>ReactNode;
}){
  const ref=useRef<HTMLDialogElement>(null),closeTimer=useRef<number|undefined>(undefined);
  const [closing,setClosing]=useState(false),reduce=useReducedMotion(),titleId=useId(),descriptionId=useId();
  useEffect(()=>{
    const dialog=ref.current;
    if(dialog&&!dialog.open){dialog.showModal();playSound('panel.open');}
    return()=>window.clearTimeout(closeTimer.current);
  },[]);
  function close(){
    if(busy||closing)return;
    setClosing(true);playSound('panel.close');
    closeTimer.current=window.setTimeout(()=>{ref.current?.close();onClose();},reduce?0:260);
  }
  return createPortal(<dialog ref={ref} className="alias-notice account-dialog" data-closing={closing} data-reduced={reduce}
    aria-labelledby={titleId} aria-describedby={description?descriptionId:undefined} onCancel={event=>{event.preventDefault();close();}}>
    <div className="alias-notice-band"><div className="alias-notice-inner account-dialog-inner">
      <aside className="account-dialog-aside">
        {kicker&&<p className="alias-notice-eyebrow">{kicker}</p>}
        <h2 id={titleId}>{title}</h2>
        {description&&<p id={descriptionId} className="account-dialog-description">{description}</p>}
        {aside}
        {detail}
      </aside>
      <div className="account-dialog-main">{children(close,closing)}</div>
    </div></div>
  </dialog>,document.body);
}

/** Label above a large underlined control; `extra` sits at the right of the label row (e.g. 忘记密码). */
export function AccountField({label,extra,hint,children}:{label:string;extra?:ReactNode;hint?:ReactNode;children:ReactNode}){
  const field=<label className="account-field">
    <span className="account-field-label"><span>{label}</span></span>
    {children}
    {hint&&<small className="account-field-hint">{hint}</small>}
  </label>;
  // Keep extra controls outside the <label> so clicking the label text never activates them.
  return extra?<div className="account-field-wrap">{field}<span className="account-field-extra">{extra}</span></div>:field;
}

/** Numbered group of fields, e.g. “01 验证邮箱”. */
export function AccountStep({index,title,children}:{index:number;title:string;children:ReactNode}){
  return <section className="account-step">
    <header><b>{String(index).padStart(2,'0')}</b><span>{title}</span></header>
    {children}
  </section>;
}

export function AccountDialogActions({cancel,onClose,submit,disabled,error,note}:{
  cancel:string;onClose:()=>void;submit:string;disabled:boolean;error?:string;note?:string;
}){
  return <footer className="alias-notice-actions account-dialog-actions">
    <div className="account-dialog-message">
      {error?<p className="account-dialog-error" role="alert">{error}</p>:note&&<p className="account-dialog-note" role="status">{note}</p>}
    </div>
    <div className="account-dialog-buttons">
      <button className="alias-notice-cancel" type="button" onClick={onClose} disabled={disabled}><span>{cancel}</span></button>
      <button className="alias-notice-confirm" type="submit" disabled={disabled}><span>{submit}</span></button>
    </div>
  </footer>;
}
