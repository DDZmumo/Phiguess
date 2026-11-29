import {Fragment,useEffect,useLayoutEffect,useRef,useState,type FormEvent,type RefObject} from 'react';
import {Send} from 'lucide-react';
import {ROOM_CHAT_HISTORY_LIMIT,ROOM_CHAT_TEXT_LIMIT,type RoomChatMessage,type RoomPerformanceView,type RoomView} from '../../../packages/contracts/src';
import {performanceBadgeTotals} from '../../../packages/game-core/src';
import {api,ApiError,errorMessage} from './api';
import {PerformanceBadge} from './PerformanceBadge';
import {createRequestId} from './request-id';
import {useStore} from './store';
import {Avatar} from './visual';
import './room-chat.css';

type ChatListener=RefObject<((message:RoomChatMessage)=>void)|null>;
const CHAT_GROUP_MS=120_000,CHAT_BREAK_MS=5*60_000;
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
function mergeMessages(previous:RoomChatMessage[],incoming:RoomChatMessage[]){
  return [...new Map([...previous,...incoming].map(message=>[message.sequence,message])).values()]
    .sort((a,b)=>a.sequence-b.sequence).slice(-ROOM_CHAT_HISTORY_LIMIT);
}

export function RoomChat({active,connected,room,performances,incoming}:{
  active:boolean;connected:boolean;room:RoomView|null;performances:RoomPerformanceView|null;incoming:ChatListener;
}){
  const token=useStore(state=>state.session?.token),userId=useStore(state=>state.session?.user.id);
  const [messages,setMessages]=useState<RoomChatMessage[]|null>(null),[draft,setDraft]=useState('');
  const [pending,setPending]=useState(false),[sendError,setSendError]=useState(''),[historyError,setHistoryError]=useState('');
  const retry=useRef<{text:string;requestId:string}|null>(null),list=useRef<HTMLDivElement>(null),follow=useRef(true);
  const code=room?.code,difficulty=room?.options.difficulty;

  useEffect(()=>{
    if(!active||!code)return;
    const receive=(message:RoomChatMessage)=>setMessages(previous=>mergeMessages(previous??[],[message]));
    incoming.current=receive;
    return()=>{if(incoming.current===receive)incoming.current=null;};
  },[active,code,incoming]);
  useEffect(()=>{
    if(!active||!code||!token)return;
    const controller=new AbortController();
    let fetching=false;
    const refresh=async()=>{
      if(fetching||controller.signal.aborted||document.hidden)return;
      fetching=true;
      try{
        const history=await api<RoomChatMessage[]>(`rooms/${code}/chat`,'GET',undefined,controller.signal);
        if(!controller.signal.aborted){setMessages(previous=>mergeMessages(previous??[],history));setHistoryError('');}
      }catch(error){if(!controller.signal.aborted)setHistoryError(errorMessage(error));}
      finally{fetching=false;}
    };
    void refresh();
    const timer=connected?undefined:setInterval(()=>void refresh(),5000);
    document.addEventListener('visibilitychange',refresh);
    return()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[active,code,connected,token]);
  useLayoutEffect(()=>{if(active&&follow.current&&list.current)list.current.scrollTop=list.current.scrollHeight;},[active,messages]);

  async function send(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const text=draft.trim();
    if(!code||!token||pending||!text)return;
    setPending(true);setSendError('');
    try{
      if(retry.current?.text!==text)retry.current={text,requestId:createRequestId()};
      const message=await api<RoomChatMessage>(`rooms/${code}/chat`,'POST',retry.current);
      if(useStore.getState().session?.token!==token)return;
      follow.current=true;setMessages(previous=>mergeMessages(previous??[],[message]));
      setDraft('');retry.current=null;
    }catch(error){
      setSendError(error instanceof ApiError&&error.status===429?error.message:errorMessage(error));
    }finally{setPending(false);}
  }

  const memberCount=room?.players.length??0,maxPlayers=room?.options.maxPlayers??8;
  return <section className="room-chat" aria-label="房间聊天">
    <div className="room-chat-main">
      <header className="room-chat-head">
        <div><span className="room-chat-kicker">ROOM CHAT</span><h2>房间聊天</h2></div>
        <span className="room-chat-stat"><b>{String(messages?.length??0).padStart(2,'0')}</b>MESSAGES</span>
      </header>
      <div className="room-chat-messages" ref={list} role="log" aria-label="聊天消息" onScroll={event=>{
        const el=event.currentTarget;follow.current=el.scrollHeight-el.clientHeight-el.scrollTop<72;
      }}>
        {messages?.map((message,index)=>{
          const own=message.author.id===userId,previous=messages[index-1];
          // A time rule opens the log and marks any pause longer than five minutes.
          const gap=!previous||message.sentAt-previous.sentAt>CHAT_BREAK_MS;
          // Consecutive messages from one author within two minutes share a single header.
          const continued=!gap&&Boolean(previous&&previous.author.id===message.author.id&&message.sentAt-previous.sentAt<CHAT_GROUP_MS);
          return <Fragment key={message.sequence}>
            {gap&&<div className="room-chat-break" role="separator"><span>{clock.format(message.sentAt)}</span></div>}
            <article className="room-chat-message" data-own={own} data-host={message.author.role==='host'} data-continued={continued}>
              {!continued&&<header>
                <Avatar user={message.author}/>
                <strong title={message.author.id}>{own?'你':message.author.name}</strong>
                {message.author.role==='host'&&<em className="room-chat-tag" data-kind="host">HOST</em>}
                {message.author.accountType==='guest'&&<em className="room-chat-tag">游客</em>}
              </header>}
              <div className="room-chat-card">
                <p>{message.text}</p>
                <time dateTime={new Date(message.sentAt).toISOString()}>{clock.format(message.sentAt)}</time>
              </div>
            </article>
          </Fragment>;
        })}
        {messages?.length===0&&<div className="room-chat-empty"><b>NO SIGNAL</b><span>还没有人说话，打个招呼吧。</span></div>}
        {!messages&&!historyError&&<div className="room-chat-empty" role="status"><b>LOADING</b><span>正在读取聊天记录…</span></div>}
      </div>
      {(sendError||historyError)&&<p role="alert" className="room-chat-error">{sendError||historyError}</p>}
      <form className="room-chat-compose" onSubmit={send}>
        <input type="text" aria-label="输入房间聊天消息" placeholder={room?'说点什么…':'正在连接房间…'} value={draft} onChange={event=>setDraft(event.target.value)} disabled={!room} readOnly={pending} maxLength={ROOM_CHAT_TEXT_LIMIT} autoComplete="off" enterKeyHint="send"/>
        <span className="room-chat-count" data-near={draft.length>ROOM_CHAT_TEXT_LIMIT*.9} aria-hidden="true">{draft.length}<i>/{ROOM_CHAT_TEXT_LIMIT}</i></span>
        <button type="submit" className="room-chat-send" disabled={!room||pending||!draft.trim()} aria-label="发送"><span>{pending?'SENDING':'SEND'}<Send size={18}/></span></button>
      </form>
    </div>
    <aside className="room-chat-roster" aria-label="房间成员">
      <header className="room-chat-head">
        <div><span className="room-chat-kicker">MEMBERS</span><h2>{room?.code??'······'}</h2></div>
        <span className="room-chat-stat"><b>{String(memberCount).padStart(2,'0')}</b>/ {String(maxPlayers).padStart(2,'0')}</span>
      </header>
      <ol className="room-chat-members">
        {room?.players.map(player=>{
          const best=performances?.difficulty===difficulty?performances?.players.find(row=>row.id===player.id)?.best:null;
          return <li className="room-chat-member" data-self={player.id===userId} data-ready={player.ready} key={player.id}>
            <Avatar user={player}/>
            <div className="room-chat-identity">
              <strong title={player.name}>{player.name}{player.id===userId&&<em className="room-chat-tag" data-kind="self">你</em>}</strong>
              <small>{player.id===room.hostId?'HOST':'PLAYER'}{player.accountType==='guest'?' · 游客':''} · <span className="room-chat-ready">{player.ready?'READY':'WAITING'}</span></small>
            </div>
            {best&&difficulty?<span className="room-chat-badge" title={`${difficulty.toUpperCase()} 综合评分 ${best.score.toLocaleString('zh-CN')}`}>
              <PerformanceBadge grade={performanceBadgeTotals(best.score,best.correct,difficulty).grade} correct={best.correct}/></span>:null}
          </li>;
        })}
      </ol>
    </aside>
  </section>;
}
