import {playSound} from './sound';
import {useState} from 'react';
import {useResource} from './hooks';
import {useStore} from './store';
import {Avatar} from './visual';
import {performanceBadgeTotals} from '../../../packages/game-core/src';
import {PerformanceBadge} from './PerformanceBadge';
import './rank-ban.css';

type Entry={id:string;name:string;avatarUrl?:string|null;rank:string;score:number;correct:number;totalRounds:number;isGuest:boolean;isReference?:boolean;isLegacy?:boolean;banned?:boolean;bannedUntil?:string|null};
const banClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const banText=(until?:string|null)=>until?`被封禁至 ${banClock.format(new Date(until))}`:'永久封禁';
const MAINTAINER_USER_IDS=new Set([
  '56b01172-1ecc-4973-9894-b1ce9fd6248c',
  '57006646-25bf-4eda-9e4f-9fea2960c912',
  '98fa5e33-b863-40f5-a8a0-dd0fbef709e9',
]);

export function Leaderboard(){
 const session=useStore(s=>s.session),preferences=useStore(s=>s.preferences);
 const [difficulty,setDifficulty]=useState<'in'|'at'>(()=>preferences.difficulty==='in'?'in':'at');
 const [capacity,setCapacity]=useState<20|50>(()=>preferences.healthCapacity===50?50:20);
 const [inSeconds,setInSeconds]=useState<15|30|60>(()=>preferences.roundSeconds===15||preferences.roundSeconds===60?preferences.roundSeconds:30);
 const seconds=difficulty==='at'?30:inSeconds;
 const {data:board,error}=useResource<Entry[]>(`leaderboards?difficulty=${difficulty}&healthCapacity=${capacity}&roundSeconds=${seconds}`);
 return <section className="leaderboard-panel" aria-label="Infinity 排行榜">
  <header><h1>Infinity 排行榜<span className="hub-heading-english">LEADERBOARD</span></h1></header>
  <div className="leaderboard-filters" role="group" aria-label="排行榜筛选">
   <div className="leaderboard-choice-group"><small>难度</small><div className="difficulty-picker leaderboard-choices" role="group" aria-label="排行榜难度">{(['in','at'] as const).map(d=><button key={d} className={`difficulty ${d} ${difficulty===d?'chosen':''}`} aria-pressed={difficulty===d} onClick={()=>{if(difficulty!==d){setDifficulty(d);playSound('ui.select');}}}>{d.toUpperCase()}</button>)}</div></div>
   <div className="leaderboard-choice-group"><small>血量</small><div className="difficulty-picker leaderboard-choices" role="group" aria-label="排行榜血量">{([20,50] as const).map(hp=><button key={hp} className={`difficulty ${capacity===hp?'chosen':''}`} aria-pressed={capacity===hp} onClick={()=>{if(capacity!==hp){setCapacity(hp);playSound('ui.select');}}}>{hp}HP</button>)}</div></div>
   <div className="leaderboard-choice-group"><small>每题时限</small><div className="difficulty-picker leaderboard-choices" role="group" aria-label="排行榜时限">{(difficulty==='at'?[30] as const:[15,30,60] as const).map(s=><button key={s} className={`difficulty ${seconds===s?'chosen':''}`} aria-pressed={seconds===s} disabled={difficulty==='at'} title={difficulty==='at'?'AT 固定为每题 30 秒':undefined} onClick={()=>{if(seconds!==s){setInSeconds(s);playSound('ui.select');}}}>{s}s</button>)}</div></div>
  </div>
  <div className="table-head"><span>排名</span><span>综合成绩</span><span>玩家</span><span>应猜</span><span>猜对</span><span>得分</span></div>
  <div className="rank-list">{board?.map(p=>{const row=<div className={`rank-row ${p.id===session?.user.id?'is-me':''} ${p.banned?'is-banned':''}`} key={p.id}>
    <strong>{String(p.rank).padStart(2,'0')}</strong>
    <PerformanceBadge grade={performanceBadgeTotals(p.score,p.correct,difficulty).grade} correct={p.correct}/>
    <span className="rank-player">
      <Avatar user={p}/>
      <span className="rank-player-copy">
        <span className="rank-player-name" title={p.name}>{p.name}</span>
        {p.id==='reference-hate-geopelia'&&<small className="rank-player-maintainer rank-player-noise">房主生气，噪域下降</small>}
        {MAINTAINER_USER_IDS.has(p.id)&&<small className="rank-player-maintainer">开发维护者</small>}
        {p.id==='f3f34fa2-310b-44ae-9303-680c33bf890f'&&<small className="rank-player-maintainer rank-player-invitee">内测特邀嘉宾</small>}
        {p.isGuest&&<small className="rank-player-guest">游客</small>}
      </span>
    </span>
    <span>{p.totalRounds??'—'}</span>
    <span>{p.correct}</span>
    <b>{p.score.toLocaleString()}</b>
    {p.banned&&<span className="rank-ban-stamp" role="note" aria-label={`${p.name}${banText(p.bannedUntil)}，成绩仍计入排名`}>
      <small aria-hidden="true">SUSPENDED</small><strong aria-hidden="true">{banText(p.bannedUntil)}</strong>
    </span>}
  </div>;
    // The row is clipped to a parallelogram, so the red glow lives on an unclipped wrapper.
    return p.banned?<div className="rank-ban-frame" key={p.id}>{row}</div>:row;})}
   {board?.length===0&&<p className="empty-state">这个条件下还没有完成的 Infinity 挑战。<br/><small>挑战结束后，成绩将计入对应榜单。</small></p>}
   {error&&<p className="inline-error" role="alert">{error}</p>}{!board&&!error&&<p className="empty-state" role="status">读取榜单中…</p>}
  </div>
 </section>;
}
