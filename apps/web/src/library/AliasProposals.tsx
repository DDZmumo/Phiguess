import {useEffect,useMemo,useRef,useState} from 'react';
import type {AliasProposal,AliasProposalAccess,LibraryCatalog} from '../../../../packages/contracts/src';
import {api,ApiError,errorMessage} from '../api';
import {useStore} from '../store';
import {publicAsset} from '../public-assets';
import {Check,RotateCcw,Trash2,X} from 'lucide-react';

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
type ReviewAction='approve'|'close'|'revoke'|'reopen'|'delete';
const REVIEW_DONE:Record<ReviewAction,string>={approve:'已通过',close:'已驳回',revoke:'已驳回收录',reopen:'已重新开启投票',delete:'已删除'};
/** Left/right hover actions per proposal state: open → 通过/驳回, accepted → 重新投票/驳回, closed → 重新开启/删除. */
function reviewActions(status:AliasProposal['status'],open:boolean){
  if(status==='open')return open?[{action:'approve' as const,side:'left',label:'通过',Icon:Check},{action:'close' as const,side:'right',label:'驳回',Icon:X}]:[];
  if(status==='accepted')return [{action:'reopen' as const,side:'left',label:'重新投票',Icon:RotateCcw},{action:'revoke' as const,side:'right',label:'驳回',Icon:X}];
  return [{action:'reopen' as const,side:'left',label:'重新开启',Icon:RotateCcw},{action:'delete' as const,side:'right',label:'删除',Icon:Trash2}];
}
export function AliasProposals({catalog,active}:{catalog:LibraryCatalog|null;active:boolean}){
  const session=useStore(s=>s.session);
  const registeredToken=session?.user.accountType==='account'?session.token:null;
  const [moderatorToken,setModeratorToken]=useState<string|null>(null);
  const canModerate=Boolean(registeredToken&&moderatorToken===registeredToken);
  const [items,setItems]=useState<AliasProposal[]|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[now,setNow]=useState(Date.now);
  const [revision,setRevision]=useState(0);
  const [category,setCategory]=useState<AliasProposal['status']>('open'),[query,setQuery]=useState('');
  const list=useRef<HTMLElement>(null);
  const byId=useMemo(()=>new Map(catalog?.songs.map(song=>[song.id,song])),[catalog]);
  const term=normalize(query);
  const visible=items?.filter(p=>p.status===category&&(!term||[p.alias,p.author,byId.get(p.songId)?.title??''].some(text=>normalize(text).includes(term))));
  useEffect(()=>{if(list.current)list.current.scrollTop=0;},[category,term]);
  useEffect(()=>{
    if(!active||!registeredToken)return;
    const controller=new AbortController();
    void api<AliasProposalAccess>('alias-proposals/access','GET',undefined,controller.signal).then(access=>{
      if(!controller.signal.aborted)setModeratorToken(access.canModerate?registeredToken:null);
    }).catch(()=>{if(!controller.signal.aborted)setModeratorToken(null);});
    return()=>controller.abort();
  },[active,registeredToken]);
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
  // Deleting is irreversible, so the first click only arms the button for this proposal.
  const [armedDelete,setArmedDelete]=useState<string|null>(null);
  useEffect(()=>{if(!armedDelete)return;const timer=window.setTimeout(()=>setArmedDelete(null),4000);return()=>window.clearTimeout(timer);},[armedDelete]);
  async function moderate(p:AliasProposal,action:ReviewAction){
    if(action==='delete'&&armedDelete!==p.id){setArmedDelete(p.id);return;}
    setArmedDelete(null);setBusy(true);setNotice('');
    try{
      await api(`alias-proposals/${p.id}/moderate`,'POST',{action});
      setItems(rows=>{
        if(!rows)return rows;
        if(action==='delete')return rows.filter(row=>row.id!==p.id);
        return rows.map(row=>row.id!==p.id?row:action==='reopen'
          // Reopening restarts voting: only the author's own approval remains and a new 7-day window begins.
          ?{...row,status:'open',moderation:null,yes:1,no:0,myVote:row.authorId===session?.user.id?1:0,expiresAt:new Date(Date.now()+7*86_400_000).toISOString()}
          :{...row,status:action==='approve'?'accepted':'expired',moderation:action});
      });
      setNotice(`${REVIEW_DONE[action]}「${p.alias}」。`);
    }catch(error){setNotice(proposalError(error));}
    finally{setBusy(false);setRevision(n=>n+1);}
  }
  return <><div className="proposal-filters">
    <div role="group" aria-label="提案分类">{(Object.keys(statuses) as AliasProposal['status'][]).map(key=><button key={key} type="button" aria-pressed={category===key} onClick={()=>setCategory(key)}><span>{statuses[key]}</span></button>)}</div>
    <input type="search" aria-label={`搜索${statuses[category]}的提案`} placeholder="搜索当前分类" value={query} onChange={e=>setQuery(e.target.value)}/>
  </div><section ref={list} className="proposal-list" data-moderator={canModerate} aria-label="别名提案列表">
    <div className="proposal-list-content">
    {session?.user.accountType!=='account'&&<p>登录注册账号后可投稿和投票。</p>}
    {notice&&<p role="status">{notice}</p>}
    {!visible?<p>正在读取提案…</p>:visible.length===0?<p>{term?'当前分类没有匹配的提案。':`暂无「${statuses[category]}」的提案。`}</p>:visible.map(p=>{
      const song=byId.get(p.songId),total=p.yes+p.no;
      const open=p.status==='open'&&Date.parse(p.expiresAt)>now;
      const canVote=open&&session?.user.accountType==='account';
      const ratio=approvalPercent(p.yes,p.no);
      const state=p.moderation==='approve'?'管理员已通过':p.moderation==='revoke'?'已撤销收录':p.moderation==='close'?'管理员已驳回':p.status==='accepted'?'已收录':p.status==='expired'?'已到期 · 未收录':remaining(p.expiresAt,now);
      const passing=passesThreshold(p.yes,p.no);
      const note=open
        ?(p.no?<>赞成率 {ratio}% · <span className="proposal-verdict" data-passing={passing}>{passing?'将会收录':'将不通过'}</span></>:`距收录还差 ${Math.max(0,10-p.yes)} 张赞成票`)
        :total?`赞成率 ${ratio}%`:'无人投票';
      // Before any opposition, the bar tracks progress toward the 10-vote fast track.
      const yesWidth=p.no?ratio:Math.min(100,10*p.yes),noWidth=p.no?100-ratio:0;
      return <article key={p.id} className="proposal-card" data-status={p.status}>
        <div className="proposal-cover">{song?.image&&<img src={publicAsset(song.image)} alt=""/>}<span>{song?.title??'…'}</span></div>
        <div className="proposal-info">
          <div className="proposal-head"><small><span className="player-id">{p.author}</span> 投稿</small><small className="proposal-state">{state}</small></div>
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
        {canModerate&&<div className="proposal-review" role="group" aria-label={`审核 ${p.alias}`}>
          {reviewActions(p.status,open).map(({action,side,label,Icon})=>{
            const armed=action==='delete'&&armedDelete===p.id;
            return <button key={action} type="button" className="proposal-review-button" data-side={side} data-action={action} data-armed={armed}
              aria-label={`${armed?'确认删除':label} ${p.alias}`} disabled={busy} onClick={()=>void moderate(p,action)}>
              <span><Icon className="proposal-review-icon" aria-hidden="true" strokeWidth={2.25} absoluteStrokeWidth/>{armed?'确认删除':label}</span></button>;
          })}
        </div>}
      </article>;
    })}
    </div>
  </section></>;
}
