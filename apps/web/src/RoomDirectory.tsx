import {useEffect,useState} from 'react';
import {ArrowLeft,ArrowRight,Globe,Lock,RefreshCw,Users} from 'lucide-react';
import {INFINITY_ROUNDS,type RoomDirectoryEntry,type RoomView} from '../../../packages/contracts/src';
import {api,ApiError,errorMessage} from './api';
import {go,useReducedMotion} from './hooks';
import {useCover} from './Showcase';
import {playSound} from './sound';
import {useStore} from './store';
import {useRoomNavigationFade} from './use-room-navigation-fade';
import {Avatar} from './visual';
import './room-options.css';
import './room-directory.css';

const canEnter=(room:RoomDirectoryEntry)=>room.visibility==='public'&&
  (room.joined||(room.status==='waiting'&&room.playerCount<room.maxPlayers));
const SCOPE_LABEL:Record<string,string>={main:'主线','non-main':'非主线',removed:'已删除','april-fools':'愚人节'};
const roomState=(room:RoomDirectoryEntry)=>room.status==='playing'?'playing':room.status==='starting'?'starting':
  room.playerCount===room.maxPlayers?'full':'waiting';
const roomMode=(room:RoomDirectoryEntry)=>room.rounds===INFINITY_ROUNDS
  ?`无尽${room.matchSeconds?` · ${room.matchSeconds/60} 分钟`:''}`:`${room.rounds} 题`;
const roomStatus=(room:RoomDirectoryEntry)=>room.status==='playing'?'对局中':room.status==='starting'?'正在开局':
  room.playerCount===room.maxPlayers?'已满员':'等待开局';

export function RoomDirectory(){
  const cover=useCover(),roomFade=useRoomNavigationFade(useReducedMotion());
  const token=useStore(state=>state.session?.token);
  const [rooms,setRooms]=useState<RoomDirectoryEntry[]|null>(null),[revision,setRevision]=useState(0);
  const [pending,setPending]=useState<string|null>(null),[loadError,setLoadError]=useState(''),[joinError,setJoinError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    let fetching=false;
    const refresh=async()=>{
      if(fetching||controller.signal.aborted||document.hidden)return;
      fetching=true;
      try{
        const next=await api<RoomDirectoryEntry[]>('rooms','GET',undefined,controller.signal);
        if(!controller.signal.aborted){setRooms(next);setLoadError('');}
      }catch(error){if(!controller.signal.aborted)setLoadError(errorMessage(error));}
      finally{fetching=false;}
    };
    void refresh();
    const timer=setInterval(()=>void refresh(),5000);
    document.addEventListener('visibilitychange',refresh);
    return()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[token,revision]);

  async function enter(room:RoomDirectoryEntry){
    if(!token||pending||!canEnter(room))return;
    const {roomEpoch}=useStore.getState();
    setPending(room.id);setJoinError('');
    try{
      const joined=await api<RoomView>(`rooms/listed/${room.id}/join`,'POST');
      const current=useStore.getState();
      if(current.session?.token!==token||current.roomEpoch!==roomEpoch)return;
      if(current.roomCode!==joined.code)current.setRoom(joined.code);
      if(location.hash!=='#/rooms')return;
      playSound('ui.confirm');
      if(await roomFade.cover()){
        const latest=useStore.getState();
        if(location.hash==='#/rooms'&&latest.session?.token===token&&latest.roomCode===joined.code)go(`/room/${joined.code}`);
        else await roomFade.reveal();
      }
    }catch(error){
      if(error instanceof ApiError&&error.status===404)setJoinError('房间已关闭，请选择其他房间。');
      else if(error instanceof ApiError&&error.status===403)setJoinError(error.message);
      else setJoinError(errorMessage(error));
      setRevision(value=>value+1);
    }finally{setPending(null);}
  }

  const sorted=rooms?.slice().sort((a,b)=>Number(canEnter(b))-Number(canEnter(a)));
  const inRoom=rooms?.some(room=>room.joined)??false;
  return <section className="room-screen room-lobby account-refresh room-directory" aria-label="房间列表" style={cover?{backgroundImage:`url("${cover.url}")`}:undefined}>
    <div className="room-lobby-backdrop" aria-hidden="true"/>
    <button className="back-button room-leave" type="button" aria-label="返回多人模式" disabled={pending!==null} onClick={()=>{playSound('ui.back');go('/account/multiplayer');}}><ArrowLeft size={38} strokeWidth={1.3}/></button>
    <div className="room-directory-content">
      <header className="room-directory-heading">
        <h1>房间列表</h1>
        <button className="slant" type="button" onClick={()=>setRevision(value=>value+1)}><span><RefreshCw size={16}/>刷新</span></button>
      </header>
      {(joinError||loadError)&&<p className="room-directory-error" role="alert">{joinError||loadError}</p>}
      <div className="room-directory-list" role="list" aria-label="服务器房间">
        {sorted?.map(room=>{
          const privateRoom=room.visibility==='private',status=roomStatus(room);
          const anotherRoom=inRoom&&!room.joined;
          const enterable=Boolean(token&&canEnter(room));
          // Private rooms mask the code for non-members, keeping every card the same shape.
          const code=room.code??'******';
          return <article className="room-directory-card" role="listitem" data-visibility={room.visibility} data-difficulty={room.difficulty}
            data-state={roomState(room)} data-joined={room.joined} key={room.id}>
            <div className="room-card-top">
              <b className="room-directory-difficulty" data-difficulty={room.difficulty}><span>{room.difficulty.toUpperCase()}</span></b>
              <span className="room-card-mode">{roomMode(room)}</span>
              <span className="room-card-state"><i aria-hidden="true"/>{status}</span>
            </div>
            <div className="room-card-code">
              <small>ROOM / 房间号</small>
              <strong aria-label={room.code?`房间号 ${room.code}`:'私密房间号已隐藏'}>{code}</strong>
              <span className="room-directory-visibility">{privateRoom?<Lock size={13}/>:<Globe size={13}/>}{privateRoom?'私密':'公开'}</span>
              {room.joined&&<span className="room-card-joined">你在此房间</span>}
            </div>
            <div className="room-directory-host"><Avatar user={room.host}/><strong title={room.host.name}><span className="player-id">{room.host.name}</span> 的房间</strong></div>
            <ul className="room-card-rules" aria-label="房间规则">
              <li>每题 {room.roundSeconds} 秒</li>
              <li>{room.healthCapacity?`${room.healthCapacity} HP`:'无血条'}</li>
              {room.artworkScopes&&<li>{room.artworkScopes.map(scope=>SCOPE_LABEL[scope]??scope).join(' · ')}</li>}
            </ul>
            <div className="room-card-bottom">
              <span className="room-card-seats" aria-label={`${room.playerCount} / ${room.maxPlayers} 名玩家`}>
                <Users size={15} aria-hidden="true"/>
                <span className="room-card-pips" aria-hidden="true">{Array.from({length:room.maxPlayers},(_,index)=><i key={index} data-filled={index<room.playerCount}/>)}</span>
                <b>{room.playerCount} / {room.maxPlayers}</b>
              </span>
              <button type="button" className="slant white" disabled={pending!==null||anotherRoom||!enterable} onClick={()=>void enter(room)}><span>{pending===room.id?'正在加入…':privateRoom?'仅房间码加入':!token&&canEnter(room)?'登录后可加入':room.joined?'返回房间':anotherRoom?'已在其他房间':enterable?'加入房间':status}{enterable&&!anotherRoom&&pending!==room.id&&<ArrowRight size={18}/>}</span></button>
            </div>
          </article>;
        })}
        {sorted?.length===0&&<p className="room-directory-empty">服务器当前没有房间。</p>}
        {!sorted&&!loadError&&<p className="room-directory-empty" role="status">正在读取房间列表…</p>}
      </div>
    </div>
    <div ref={roomFade.shade} className="room-navigation-shade" data-active={roomFade.active} aria-hidden="true"/>
  </section>;
}
