import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import {useReducedMotion} from '../hooks';
import {playSound} from '../sound';

/** Community guidelines shown before an alias proposal is submitted. */
export const ALIAS_GUIDELINES:ReadonlyArray<{title:string;detail:string}>=[
 {title:'遵守法律法规',detail:'不得包含违法违规、色情低俗、暴力血腥、赌博诈骗、歧视仇恨或政治敏感的内容。'},
 {title:'不为刷分投稿',detail:'别名须确实指向这首歌，例如常见简称、谐音、梗或译名。不得为了降低猜歌难度、给自己刷分，而投稿与歌曲无关的通用词、单个字符或其他歌曲的名称。'},
 {title:'客观公正',detail:'别名应客观反映歌曲本身，并为大多数玩家所认可。不要带入极端情绪，例如单纯表达喜爱或厌恶，也不要投稿只有自己或少数人才懂的过度个人化理解。'},
 {title:'尊重创作者与玩家',detail:'不得含有人身攻击、引战、侮辱或贬损曲师、画师及其他玩家的内容。'},
 {title:'不含广告与隐私',detail:'不得包含联系方式、链接、二维码文字、推广信息，或他人的真实姓名等个人信息。'},
 {title:'避免重复',detail:'提交前请先查看已收录的别名。只在大小写、全半角或繁简写法上不同的名称，视为同一个别名。'},
 {title:'社区投票与管理',detail:'提案公示 7 天，由社区投票决定是否收录。违规提案可能被管理员关闭或撤销，多次违规的账号可能被封禁。'},
];

const CLOSE_MS=260;

export function AliasSubmitNotice({alias,songTitle,busy,onConfirm,onClose}:{alias:string;songTitle:string;busy:boolean;onConfirm:()=>void;onClose:()=>void}){
 const ref=useRef<HTMLDialogElement>(null),reduce=useReducedMotion();
 const [closing,setClosing]=useState(false);
 useEffect(()=>{const dialog=ref.current;if(dialog&&!dialog.open)dialog.showModal();playSound('panel.open');},[]);
 function close(){
  if(busy||closing)return;
  playSound('panel.close');setClosing(true);
  // Let the band collapse before unmounting; reduced motion closes immediately.
  window.setTimeout(()=>{ref.current?.close();onClose();},reduce?0:CLOSE_MS);
 }
 return createPortal(<dialog ref={ref} className="alias-notice" data-closing={closing} data-reduced={reduce} aria-labelledby="alias-notice-title" aria-describedby="alias-notice-rules"
  onCancel={e=>{e.preventDefault();close();}}>
  <div className="alias-notice-band">
   <div className="alias-notice-inner">
    <header className="alias-notice-head">
     <div><p className="alias-notice-eyebrow">SUBMISSION NOTICE</p><h2 id="alias-notice-title">投稿须知</h2></div>
     <dl className="alias-notice-target">
      <div><dt>候选别名</dt><dd>「{alias}」</dd></div>
      <div><dt>歌曲</dt><dd>{songTitle}</dd></div>
     </dl>
    </header>
    <ol id="alias-notice-rules" className="alias-notice-rules">
     {ALIAS_GUIDELINES.map((rule,index)=><li key={rule.title} style={{'--i':index} as CSSProperties}>
      <span className="alias-notice-index" aria-hidden="true">{String(index+1).padStart(2,'0')}</span>
      <div><strong>{rule.title}</strong><p>{rule.detail}</p></div>
     </li>)}
    </ol>
    <footer className="alias-notice-actions">
     <p>点击“同意并提交”即表示你已阅读并遵守以上规则。</p>
     <div>
      <button type="button" className="alias-notice-cancel" autoFocus disabled={busy} onClick={close}><span>返回修改</span></button>
      <button type="button" className="alias-notice-confirm" disabled={busy||closing} onClick={()=>{playSound('ui.confirm');onConfirm();}}><span>{busy?'提交中…':'同意并提交'}</span></button>
     </div>
    </footer>
   </div>
  </div>
 </dialog>,document.body);
}
