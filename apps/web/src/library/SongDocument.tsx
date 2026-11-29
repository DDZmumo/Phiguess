import {useEffect,useRef,useState,type RefObject,type FormEvent} from 'react';
import {api} from '../api';
import {publicAsset} from '../public-assets';
import {useStore} from '../store';
import {proposalError} from './AliasProposals';
import type {LibrarySong as Song} from '../../../../packages/contracts/src';
const CopyIcon=()=> <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 8h12v13H8zM4 17H2V2h14v2"/></svg>;
const packTitle=(value:string)=>value.replace(/^\d+\s/,'').replace(/^Chapter EX-/,'').replace(/ 精选集$/,'').replace(/^Side Story \d+ /,'').replace(/^Extra Story Chapter\s*/,'');
export function SongDocument({song,copied,onCopy,onSubmitted,titleRef}:{song:Song;copied:string;onCopy:(text:string,label?:string)=>Promise<void>;onSubmitted:()=>void;titleRef:RefObject<HTMLHeadingElement|null>}){
 const [open,setOpen]=useState(false),[alias,setAlias]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const registered=useStore(s=>s.session?.user.accountType==='account');
 const input=useRef<HTMLInputElement>(null),composeId=`alias-compose-${song.id}`;
 useEffect(()=>{if(open)input.current?.focus({preventScroll:true});},[open]);
 async function submit(event:FormEvent){event.preventDefault();if(busy||!alias.trim())return;setBusy(true);setNotice('');
  try{await api('alias-proposals','POST',{songId:song.id,alias:alias.trim()});setAlias('');setOpen(false);onSubmitted();}
  catch(error){setNotice(proposalError(error));}finally{setBusy(false);}
 }
 return <article className="rich-detail-document">
  <div className="rich-record-path">// COLLECTION / {song.chapter} / {song.title}</div>
  <div className="rich-record-top"><div><p className="rich-record-index">SONG RECORD</p><h2 ref={titleRef}>{song.title}</h2><div className="rich-composer"><small>COMPOSER</small>{song.composer}</div></div>
   <button className="alias-submit-square" type="button" aria-label="投稿别名" aria-expanded={open} aria-controls={composeId} onClick={()=>setOpen(!open)}><b aria-hidden="true">{open?'−':'＋'}</b>投稿别名</button>
   <div className="rich-artwork">{song.image?<img src={publicAsset(song.image)} alt={`${song.title} 曲绘`}/>:<div className="library-no-image">曲绘暂未导入</div>}<small><span>ARTWORK_ARCHIVE</span><span>◆</span></small></div></div>
  {/* Stays mounted so both expanding and collapsing can animate. */}
  <div id={composeId} className="alias-compose-wrap" data-open={open} inert={!open}><div>
  <form className="alias-compose" aria-label="投稿别名" onSubmit={submit}>
   <header><small>NEW ALIAS / 候选别名</small>{registered&&<small aria-hidden="true">{alias.length} / 40</small>}</header>
   {registered
    ?<div className="alias-compose-field"><input ref={input} aria-label="候选别名" value={alias} maxLength={40} required onChange={e=>setAlias(e.target.value)} placeholder="输入这首歌的新别名"/><button type="submit" disabled={busy||!alias.trim()}>{busy?'提交中…':'提交提案'}</button></div>
    :<p className="alias-compose-login">请先回到游戏页登录注册账号，再为这首歌投稿。</p>}
   {notice&&<p className="alias-compose-notice" role="alert">{notice}</p>}
   <dl className="alias-compose-rules">
    <div><dt>VOTING / 投票期</dt><dd>7 天</dd></div>
    <div><dt>FAST TRACK / 立即收录</dt><dd>无反对票，满 10 张赞成票</dd></div>
    <div><dt>THRESHOLD / 到期收录</dt><dd>赞成占比四舍五入后至少 67%</dd></div>
   </dl>
  </form>
  </div></div>
  <dl className="rich-record-properties"><div><dt>CATEGORY / 所属曲包</dt><dd title={song.chapter}>{packTitle(song.chapter)}</dd></div><div><dt>ILLUSTRATOR / 曲绘作者</dt><dd title={song.illustrator}>{song.illustrator||'—'}</dd></div><div><dt>ALIASES / 收录别名</dt><dd>{song.aliases.length} 个</dd></div></dl>
  <div className="rich-alias-section"><header className="rich-aliases-heading"><div><h3>收录别名</h3><small>KNOWN ALIASES</small></div><button className="rich-copy-all" aria-label="复制全部别名" disabled={!song.aliases.length} onClick={()=>void onCopy(song.aliases.join('\n'),'全部别名')}><CopyIcon/>复制全部</button></header>
  <p className="rich-aliases-help">以下名称均可用于答题。点击任意别名即可复制。</p>
  {([['Phi-Plugin同步',song.syncedAliases??song.aliases],['Phiguess社区投票',song.communityAliases??[]]] as const).map(([source,names])=><section key={source} className="alias-source"><h4>{source}</h4>
   {names.length?<div className="rich-alias-grid">{names.map((alias,index)=><button key={alias} data-copied={copied===alias} aria-label={`复制别名 ${alias}`} onClick={()=>void onCopy(alias)}><small>{String(index+1).padStart(2,'0')}</small><span>{alias}</span><CopyIcon/></button>)}</div>:<p className="rich-aliases-help">暂无收录</p>}</section>)}
  <div className="rich-standard-name"><small>STANDARD NAME</small><span>{song.title}</span></div></div>
  <footer className="rich-record-footer"><span>END OF RECORD</span><span>PHIGUESS · ALIAS ARCHIVE</span></footer>
 </article>;
}
