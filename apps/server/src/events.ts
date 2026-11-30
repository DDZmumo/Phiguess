import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { MatchView, RoomChatEvent, RoomRemovalNotice, RoomView } from '../../../packages/contracts/src';

export interface RoomMemberRemoval {code:string;userIds:string[];reason:Extract<RoomRemovalNotice['reason'],'kicked'|'admin-dissolved'>}
export interface RoomLoadingRemoval {matchId:string;code?:string;userIds:string[];reason:Exclude<RoomRemovalNotice['reason'],RoomMemberRemoval['reason']>}

@Injectable()
export class Events extends EventEmitter {
  match(view: MatchView,userId?:string) { this.emit('match', view,userId); }
  room(view: RoomView) { this.emit('room', view); }
  roomChat(event:RoomChatEvent,memberIds:string[]){this.emit('room:chat',event,memberIds);}
}
