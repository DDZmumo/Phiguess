import {useEffect,useMemo,useRef,useState} from 'react';
import type {AliasProposal,LibraryCatalog} from '../../../../packages/contracts/src';
import {api,ApiError,errorMessage} from '../api';
import {useStore} from '../store';
import {publicAsset} from '../public-assets';

export function proposalError(error:unknown){
  return error instanceof ApiError&&typeof error.payload.message==='string'?error.message:errorMessage(error);
}
const statuses={open:'投票中',accepted:'已生效',expired:'未通过'} as const;
/** Approval share rounded half-up to a whole percent, as shown to players. */
export const approvalPercent=(yes:number,no:number)=>yes+no?Math.round(100*yes/(yes+no)):0;
/** Mirrors alias_proposal_results: a contested proposal passes when the rounded share is at least 67%. */
export const passesThreshold=(yes:number,no:number)=>200*yes>=133*(yes+no);
const normalize=(text:string)=>text.normalize('NFKC').trim().toLowerCase();
function remaining(end:string,now:number){
  const minutes=Math.max(0,Math.ceil((Date.parse(end)-now)/60000));
  if(!minutes)return '投票已截止';
  const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60);
  return '剩余 '+(days?days+' 天 '+hours+' 小时':hours?hours+' 小时 '+minutes%60+' 分':minutes+' 分');
}
export function AliasProposals({catalog,active}:{catalog:LibraryCatalog|null;active:boolean}){
  const session=useStore(s=>s.session);
  const [items,setItems]=useState<AliasProposal[]|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[now,setNow]=useState(Date.now);
  const [revision,setRevision]=useState(0);
  const [category,setCategory]=useState<AliasProposal['status']>('open'),[query,setQuery]=useState('');
  const list=useRef<HTMLElement>(null);
  const byId=useMemo(()=>new Map(catalog?.songs.map(song=>[song.id,song])),[catalog]);
  const term=normalize(query);
  const visible=items?.filter(p=>p.status===category&&(!term||[p.alias,p.author,byId.get(p.songId)?.title??''].some(text=>normalize(text).includes(term))));
  useEffect(()=>{if(list.current)list.current.scrollTop=0;},[category,term]);
  useEffect(()=>{
    if(!active)return;
    const controller=new AbortController();
    let fetching=false;
    async function refresh(){
      if(fetching||document.hidden)return;
      fetching=true;
      try{const rows=await api<AliasProposal[]>('alias-proposals','GET',undefined,controller.signal);if(!controller.signal.aborted)setItems(rows);}
      catch(error){if(!controller.signal.aborted)setNotice(proposalError(error));}
      finally{fetching=false;}
    }
    void refresh();
    const timer=window.setInterval(()=>{setNow(Date.now());void refresh();},5000);
    window.addEventListener('focus',refresh);
    return()=>{controller.abort();clearInterval(timer);window.removeEventListener('focus',refresh);};
  },[active,revision,session?.token]);
  async function vote(p:AliasProposal,choice:-1|1){
    setBusy(true);setNotice('');
    try{await api('alias-proposals/'+p.id+'/vote','POST',{choice:p.myVote===choice?0:choice});}
    catch(error){setNotice(proposalError(error));}
    finally{setBusy(false);setRevision(n=>n+1);}
  }
  return <><div className="proposal-filters">
    <div role="group" aria-label="提案分类">{(Object.keys(statuses) as AliasProposal['status'][]).map(key=><button key={key} type="button" aria-pressed={category===key} onClick={()=>setCategory(key)}><span>{statuses[key]}</span></button>)}</div>
    <input type="search" aria-label={`搜索${statuses[category]}的提案`} placeholder="搜索当前分类" value={query} onChange={e=>setQuery(e.target.value)}/>
  </div><section ref={list} className="proposal-list" aria-label="别名提案列表">
    <div className="proposal-list-content">
    {session?.user.accountType!=='account'&&<p>登录注册账号后可投稿和投票。</p>}
    {notice&&<p role="status">{notice}</p>}
    {!visible?<p>正在读取提案…</p>:visible.length===0?<p>{term?'当前分类没有匹配的提案。':`暂无「${statuses[category]}」的提案。`}</p>:visible.map(p=>{
      const song=byId.get(p.songId),total=p.yes+p.no;
      const open=p.status==='open'&&Date.parse(p.expiresAt)>now;
      const canVote=open&&session?.user.accountType==='account';
      const ratio=approvalPercent(p.yes,p.no);
      const state=p.moderation==='revoke'?'已撤销收录':p.moderation==='close'?'投票已关闭':p.status==='accepted'?'已收录':p.status==='expired'?'已到期 · 未收录':remaining(p.expiresAt,now);
      const passing=passesThreshold(p.yes,p.no);
      const note=open
        ?(p.no?<>赞成率 {ratio}% · <span className="proposal-verdict" data-passing={passing}>{passing?'将会收录':'将不通过'}</span></>:`距收录还差 ${Math.max(0,10-p.yes)} 张赞成票`)
        :total?`赞成率 ${ratio}%`:'无人投票';
      // Before any opposition, the bar tracks progress toward the 10-vote fast track.
      const yesWidth=p.no?ratio:Math.min(100,10*p.yes),noWidth=p.no?100-ratio:0;
      return <article key={p.id} className="proposal-card" data-status={p.status}>
        <div className="proposal-cover">{song?.image&&<img src={publicAsset(song.image)} alt=""/>}<span>{song?.title??'…'}</span></div>
        <div className="proposal-info">
          <div className="proposal-head"><small>{p.author} 投稿</small><small className="proposal-state">{state}</small></div>
          <strong title={p.alias}>{p.alias}</strong>
          <div className="proposal-meter" data-threshold={p.no>0} role="img" aria-label={`赞成 ${p.yes} 票，反对 ${p.no} 票${p.no>0?'，至少需要 67% 赞成票':''}`}>
            <i className="proposal-meter-yes" style={{width:`${yesWidth}%`}}/>
            <i className="proposal-meter-no" style={{width:`${noWidth}%`}}/>
            {p.no>0&&<b className="proposal-meter-threshold" aria-hidden="true"><span>至少67%赞成票</span></b>}
          </div>
          <small className="proposal-note">{note}</small>
        </div>
        <div className="proposal-votes">{([1,-1] as const).map(value=>{
          const label=value===1?'赞成':'反对',count=value===1?p.yes:p.no;
          const content=<span><small>{label}</small><b>{count}</b></span>;
          return canVote
            ?<button key={value} type="button" className="proposal-vote" data-choice={value} aria-label={`${label}收录 ${p.alias}，当前 ${count} 票`} aria-pressed={p.myVote===value} disabled={busy} onClick={()=>void vote(p,value)}>{content}</button>
            :<div key={value} className="proposal-vote" data-choice={value} aria-label={`${label} ${count} 票`}>{content}</div>;
        })}</div>
      </article>;
    })}
    </div>
  </section></>;
}
