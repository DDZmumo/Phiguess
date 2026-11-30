import { Logger, OnModuleDestroy } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { MatchView, RoomBanNotice, RoomChatEvent, RoomCode, RoomView, UUID } from '../../../packages/contracts/src';
import { AuthService, User } from './auth';
import { configuration } from './config';
import {isAllowedOrigin} from './origins';
import { Events,type RoomLoadingRemoval,type RoomMemberRemoval } from './events';
import { GamesService } from './games';
import { RoomsService } from './rooms';
import { requireEmailForPlay } from './email-verification';

@WebSocketGateway({ maxHttpBufferSize: 8192, transports:['websocket','polling'] })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnModuleDestroy {
  @WebSocketServer() server!: Server;
  private subscriptionsPaused=false;
  private logger = new Logger(RealtimeGateway.name);
  private onMatch = (view: MatchView,userId?:string) => this.server.to(userId?`match:${view.id}:user:${userId}`:`match:${view.id}`).emit('match:state',view);
  private onRoom = (view: RoomView) => {
    // Departed members must stop receiving subsequent room snapshots.
    for (const socket of this.server.sockets.sockets.values()) {
      if (socket.rooms.has(`room:${view.code}`) && !view.players.some(p=>p.id===socket.data.user?.id)) socket.leave(`room:${view.code}`);
    }
    this.server.to(`room:${view.code}`).emit('room:state',view);
  };
  private onChat=(event:RoomChatEvent,memberIds:string[])=>{
    for(const socketId of this.server.sockets.adapter.rooms.get(`room:${event.code}`)??[]){
      const socket=this.server.sockets.sockets.get(socketId);
      if(socket&&memberIds.includes(socket.data.user?.id))socket.emit('room:chat',event);
    }
  };
  private onEmpty = (code: string) => this.server.in(`room:${code}`).socketsLeave(`room:${code}`);
  private onRoomRemoved=(notice:RoomLoadingRemoval)=>{
    for(const socket of this.server.sockets.sockets.values())if(notice.userIds.includes(socket.data.user?.id)){
      if(notice.code){socket.emit('room:removed',{code:notice.code,matchId:notice.matchId,reason:notice.reason});socket.leave(`room:${notice.code}`);}
      socket.leave(`match:${notice.matchId}`);socket.leave(`match:${notice.matchId}:user:${socket.data.user.id}`);
    }
  };
  private onMemberRemoved=(notice:RoomMemberRemoval)=>{
    for(const socket of this.server.sockets.sockets.values())if(notice.userIds.includes(socket.data.user?.id)){
      socket.emit('room:removed',{code:notice.code,reason:notice.reason});socket.leave(`room:${notice.code}`);
    }
  };
  private onPlayerBanned=(id:string)=>{
    for(const socket of this.server.sockets.sockets.values())if(socket.data.user?.id===id){
      socket.emit('player:banned');
      socket.disconnect(true);
    }
  };
  private onRoomPlayerBanned=(notice:RoomBanNotice,recipients:Set<string>)=>{
    for(const socket of this.server.sockets.sockets.values())if(recipients.has(socket.data.user?.id)){
      socket.emit('room:player-banned',notice);
    }
  };
  constructor(private readonly auth: AuthService, private readonly rooms: RoomsService, private readonly games: GamesService, private readonly events: Events) {}
  afterInit(server: Server) {
    server.engine.use((_request:IncomingMessage,_response:ServerResponse,next:(error?:Error)=>void)=>
      next(this.subscriptionsPaused?new Error('Phiguess 正在更新'):undefined));
    server.use(async (socket,next) => {
      try {
        const origin = socket.handshake.headers.origin;
        const config=configuration();
        if (origin && !isAllowedOrigin(origin,config.PUBLIC_ORIGIN,config.NODE_ENV,config.ADDITIONAL_ORIGINS)) throw new Error('Origin rejected');
        socket.data.user=await this.auth.authenticate(socket.handshake.auth.token);
        this.games.assertPlayerNotSuspended(socket.data.user.id);
        requireEmailForPlay(socket.data.user);
        const existing = [...server.sockets.sockets.values()].filter(s=>s.data.user?.id===socket.data.user.id).length;
        if (existing>=3) throw new Error('Too many connections');
        next();
      } catch { next(new Error('Connection rejected')); }
    });
    this.events.on('match',this.onMatch); this.events.on('room',this.onRoom);this.events.on('room:chat',this.onChat); this.events.on('room:empty',this.onEmpty);this.events.on('room:loading-removed',this.onRoomRemoved);this.events.on('room:member-removed',this.onMemberRemoved);
    this.events.on('player:banned',this.onPlayerBanned);this.events.on('room:player-banned',this.onRoomPlayerBanned);
  }
  pauseSubscriptions(paused:boolean){this.subscriptionsPaused=paused;}
  handleConnection(socket: Socket) {
    // Revalidate sessions periodically so expiry/logout also revokes broadcasts.
    const timer = setInterval(() => {
      void this.auth.authenticate(socket.handshake.auth.token).then(requireEmailForPlay).catch(()=>socket.disconnect(true));
    },30_000);
    timer.unref(); socket.once('disconnect',()=>clearInterval(timer));
  }
  private async checked<T>(socket: Socket, fn: (user: User)=>Promise<T>|T) {
    try {
      if(this.subscriptionsPaused)return {ok:false,error:'Phiguess 正在更新'};
      const now=Date.now();
      if (now-(socket.data.windowAt ?? 0)>60_000) { socket.data.windowAt=now; socket.data.requests=0; }
      if ((socket.data.requests=(socket.data.requests ?? 0)+1)>60) return {ok:false,error:'Rate limit exceeded'};
      const user=await this.auth.authenticate(socket.handshake.auth.token);
      this.games.assertPlayerNotSuspended(user.id);
      requireEmailForPlay(user);
      if(this.subscriptionsPaused)return {ok:false,error:'Phiguess 正在更新'};
      return {ok:true,data:await fn(user)};
    } catch (error) {
      this.logger.debug('Rejected socket subscription');
      return {ok:false,error:error instanceof Error ? error.message : 'Invalid request'};
    }
  }
  @SubscribeMessage('room:subscribe') subscribeRoom(@ConnectedSocket() socket: Socket,@MessageBody() body: unknown) {
    return this.checked(socket,async user => {
      const {code}=z.object({code:RoomCode}).strict().parse(body);
      const view=this.rooms.snapshot(code,user.id);
      for (const room of socket.rooms) if (room.startsWith('room:')) await socket.leave(room);
      await socket.join(`room:${code}`); return view;
    });
  }
  @SubscribeMessage('match:subscribe') subscribeMatch(@ConnectedSocket() socket: Socket,@MessageBody() body: unknown) {
    return this.checked(socket,async user => {
      const {id}=z.object({id:UUID}).strict().parse(body);
      const view=await this.games.snapshot(id,user.id);
      for (const room of socket.rooms) if (room.startsWith('match:')) await socket.leave(room);
      await socket.join(`match:${id}`);await socket.join(`match:${id}:user:${user.id}`);return view;
    });
  }
  onModuleDestroy() {
    this.events.off('match',this.onMatch);this.events.off('room',this.onRoom);this.events.off('room:chat',this.onChat);
    this.events.off('room:empty',this.onEmpty);this.events.off('room:loading-removed',this.onRoomRemoved);this.events.off('room:member-removed',this.onMemberRemoved);
    this.events.off('player:banned',this.onPlayerBanned);this.events.off('room:player-banned',this.onRoomPlayerBanned);
  }
}
