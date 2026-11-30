import {useStore} from './store';
import type {RoomBanNotice,RoomRemovalNotice} from '../../../packages/contracts/src';

const key='phiguess-room-notice';
export const roomBanEvent='phiguess:room-player-banned';
export const roomLoadingTimeoutMessage='曲绘加载超时，已退出房间。可以加入其他未开始的房间，原房间需本局结束后才能重新加入。';
const removalMessages:Partial<Record<RoomRemovalNotice['reason'],string>>={
 'loading-timeout':roomLoadingTimeoutMessage,
 'forced-start':'房主已强制开始，未完成加载的玩家已退出房间。你可以加入其他未开始的房间。',
 kicked:'你已被房主移出房间。',
 'admin-dissolved':'房间已被管理员解散。',
};
export function readRoomNotice(){try{return sessionStorage.getItem(key)??'';}catch{return '';}}
export function clearRoomNotice(){try{sessionStorage.removeItem(key);}catch{}}
function saveRoomNotice(message:string){try{sessionStorage.setItem(key,message);}catch{}}
export function returnAfterPlayerBan(){
 saveRoomNotice('你的账号已被封禁，已退出游戏。');
 useStore.getState().setSession(null);
 location.hash='/account';
}
export function returnAfterRoomBan(notice:RoomBanNotice,roomEpoch:number){
 const current=useStore.getState();
 if(current.roomEpoch!==roomEpoch||current.roomCode&&current.roomCode!==notice.code)return;
 const inRoom=location.hash===`#/room/${notice.code}`;
 const inMatch=Boolean(notice.matchId&&location.hash===`#/play/${notice.matchId}`);
 if(!inRoom&&!inMatch)return;
 if(notice.matchId&&current.matchId&&current.matchId!==notice.matchId&&!inMatch)return;
 if(current.matchId===notice.matchId)current.setMatch(null);
 const message=`玩家「${notice.playerName}」已被封禁，${notice.dissolved?'房间已解散':notice.matchId?'本局已结束':'已退出房间'}。`;
 if(inRoom&&!notice.dissolved){window.dispatchEvent(new CustomEvent(roomBanEvent,{detail:message}));return;}
 saveRoomNotice(message);
 if(notice.dissolved){current.setRoom(null);location.hash='/account';}
 else{current.setRoom(notice.code);location.hash=`/room/${notice.code}`;}
}
export function returnAfterRoomRemoval(reason:RoomRemovalNotice['reason'],matchId?:string,code?:string,roomEpoch?:number){
 const current=useStore.getState(),routeMatches=Boolean(matchId&&location.hash===`#/play/${matchId}`);
 const dissolvedLobby=reason==='admin-dissolved'&&Boolean(code&&location.hash===`#/room/${code}`);
 if(roomEpoch!==undefined&&current.roomEpoch!==roomEpoch)return;
 if(reason==='admin-dissolved'&&!dissolvedLobby)return;
 if(matchId&&current.matchId&&current.matchId!==matchId&&!routeMatches)return;
 if(current.matchId!==matchId&&!routeMatches&&!dissolvedLobby&&(!code||current.roomCode!==code))return;
 if(matchId&&current.matchId===matchId)current.setMatch(null);
 if(code?current.roomCode===code:current.matchId===matchId||routeMatches&&!current.matchId)current.setRoom(null);
 const message=removalMessages[reason];
 if(message){saveRoomNotice(message);window.dispatchEvent(new CustomEvent('phiguess:room-removed',{detail:message}));}
 location.hash='/account';
}
