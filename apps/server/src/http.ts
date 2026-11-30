import { BadRequestException, Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, Res, ServiceUnavailableException, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AccountLoginInput, EmailCodeRequest, EmailVerificationInput, GameOptions, PasswordResetInput, PlayerNameInput, PublicEmailCodeRequest, RegisterInput, GuessInput, InfinityLeaderboardOptions, NoiseHitInput, ReadyInput, ResultPublicationInput, RoomChatInput, RoomCode, RoomOptions, RoomPlayerInput, RoomVisibility, RoundIndex, UUID } from '../../../packages/contracts/src';
import { AuthGuard, AuthRequest, AuthService, GameEmailGuard } from './auth';
import { CatalogService } from './catalog';
import {APP_VERSION} from '../../../packages/contracts/src';
import { configuration } from './config';
import { Db } from './db';
import { GamesService } from './games';
import { RoomsService } from './rooms';
import { MediaService } from './media';
import {GeneratedArtworks} from './generated-artworks';
import {LibraryService} from './library';
import {publishEz} from './ez-cdn';
import {originalCdnUrl} from './original-cdn';

function deliverCdnArtwork(res:Response,url:string){
  res.setHeader('Cache-Control','private, no-store');
  res.vary('Accept');
  return {url};
}

async function deliverOriginal(req:AuthRequest,res:Response,key:string){
  if(!/^[a-f0-9-]{36}\.webp$/.test(key))throw new ServiceUnavailableException('Invalid asset key');
  if(req.headers.accept==='application/json'){
    const url=await originalCdnUrl(key);
    if(url)return deliverCdnArtwork(res,url);
  }
  const path=join(configuration().ASSET_DIR,key);
  try{await stat(path);}catch{throw new ServiceUnavailableException('Artwork file missing');}
  res.setHeader('Cache-Control','private, no-store');
  return new StreamableFile(createReadStream(path),{type:'image/webp'});
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException(result.error.issues.map(e=>({path:e.path,message:e.message})));
  return result.data;
}
@Controller('api')
export class PublicController {
  constructor(private readonly db: Db, private readonly auth: AuthService, private readonly catalog: CatalogService, private readonly games: GamesService, private readonly media:MediaService,private readonly rooms:RoomsService,private readonly generated:GeneratedArtworks=new GeneratedArtworks(db),private readonly library:LibraryService=new LibraryService(db)) {}
  @Get('library') async aliasLibrary(@Res({passthrough:true}) res:Response){res.setHeader('Cache-Control','no-store');return this.library.catalog();}
  @Get('guessing-activity') guessingActivity(@Res({passthrough:true}) res:Response){
    res.setHeader('Cache-Control','no-store');
    return this.games.guessingActivity();
  }
  @Get('tutorial-art/:slug/:difficulty') async tutorialArt(@Param('slug') slug:string,@Param('difficulty') difficulty:string,@Res({passthrough:true}) res:Response){
    const name=parse(z.enum(['ds','mirage','chaos','8000']),slug),level=parse(z.enum(['hd','in','at']),difficulty);
    const body=await this.generated.tutorial(name,level);res.setHeader('Cache-Control','public, max-age=3600');res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'none'; sandbox");
    return new StreamableFile(body,{type:'image/svg+xml'});
  }
  @Get('health/live') live() { return { status:'ok',service:'phiguess',version:APP_VERSION }; }
  @Get('health/ready') async ready() {
    try { await this.db.query('SELECT 1 FROM matches LIMIT 1'); return {status:'ok'}; }
    catch { throw new ServiceUnavailableException('Database unavailable or migrations missing'); }
  }
  @Post('auth/login') login(@Body() body:unknown){
    const {identifier,password,method}=parse(AccountLoginInput,body);
    return this.auth.login(identifier,password,method);
  }
  @Post('auth/email-code') @HttpCode(200)
  publicEmailCode(@Body() body:unknown){
    const {email,purpose}=parse(PublicEmailCodeRequest,body);
    return this.auth.requestEmailCode(email,purpose);
  }
  @Post('auth/register') register(@Body() body:unknown){return this.auth.register(parse(RegisterInput,body));}
  @Post('auth/password-reset') @HttpCode(200)
  resetForgottenPassword(@Body() body:unknown){return this.auth.resetForgottenPassword(parse(PasswordResetInput,body));}
  @Get('songs') songs(@Query('q') q: unknown) { return this.catalog.search(parse(z.string().max(100).default(''),q)); }
  @Get('showcase') showcase() {return this.media.showcase();}
  @Get('showcase/:id/image') async cover(@Param('id') id:string,@Res({passthrough:true}) res:Response) {
    const stream=await this.media.stream('showcase',parse(UUID,id));res.setHeader('Cache-Control','public, max-age=86400');return new StreamableFile(stream,{type:'image/webp'});
  }
  @Get('users/:id/avatar') async avatar(@Param('id') id:string,@Res({passthrough:true}) res:Response) {
    const stream=await this.media.stream('avatar',parse(UUID,id));res.setHeader('Cache-Control','public, max-age=86400');return new StreamableFile(stream,{type:'image/webp'});
  }
  @Get('leaderboards') leaderboard(@Query() query:Record<string,unknown>) {
    return this.games.leaderboard(parse(InfinityLeaderboardOptions,query));
  }
  @Get('rooms') @Header('Cache-Control','private, no-store')
  async roomDirectory(@Req() req:Request){
    const user=await this.auth.authenticateOptional(req.headers.authorization);
    return this.rooms.directory(user?.id);
  }
}
@Controller('api')
@UseGuards(AuthGuard)
export class GameController {
  constructor(private readonly auth: AuthService, private readonly games: GamesService, private readonly rooms: RoomsService, private readonly db: Db, private readonly media:MediaService) {}
  @Get('me') me(@Req() req: AuthRequest) { return req.user; }
  @Get('me/active') async active(@Req() req:AuthRequest){return {match:await this.games.active(req.user.id)};}
  @Post('me/name') name(@Req() req: AuthRequest,@Body() body:unknown) {return this.auth.rename(req.user.id,parse(PlayerNameInput,body).name);}
  @Post('me/password') @HttpCode(200)
  upgradeGuest(@Req() req:AuthRequest,@Body() body:unknown){
    return this.auth.upgradeGuest(req.user.id,parse(RegisterInput,body));
  }
  @Post('me/email-code') @HttpCode(200)
  accountEmailCode(@Req() req:AuthRequest,@Body() body:unknown){
    return this.auth.requestEmailCode(parse(EmailCodeRequest,body).email,'bind',req.user);
  }
  @Post('me/email') @HttpCode(200)
  bindEmail(@Req() req:AuthRequest,@Body() body:unknown){return this.auth.bindEmail(req.user.id,parse(EmailVerificationInput,body));}
  @Post('me/avatar')
  @UseInterceptors(FileInterceptor('avatar',{limits:{fileSize:3*1024*1024,files:1,fields:0}}))
  uploadAvatar(@Req() req:AuthRequest,@UploadedFile() file:{buffer:Buffer}|undefined){return this.media.uploadAvatar(req.user.id,file);}
  @Post('auth/logout') async logout(@Req() req: AuthRequest) { await this.auth.logout(req.headers.authorization!.slice(7)); return {ok:true}; }
  @Get('me/history') async history(@Req() req: AuthRequest) {
    return (await this.db.query('SELECT m.id,m.mode,m.difficulty,m.status,m.created_at,p.score,p.correct FROM match_players p JOIN matches m ON m.id=p.match_id WHERE p.user_id=$1 ORDER BY m.created_at DESC LIMIT 50',[req.user.id])).rows;
  }
  @UseGuards(GameEmailGuard)
  @Post('matches/practice') practice(@Req() req: AuthRequest,@Body() body: unknown) { return this.games.createSolo(req.user,parse(GameOptions,body),req.headers['x-artwork-ready']==='1'); }
  @UseGuards(GameEmailGuard)
  @Post('matches/:id/ready') matchReady(@Req() req:AuthRequest,@Param('id') id:string){return this.games.ready(parse(UUID,id),req.user.id);}
  @UseGuards(GameEmailGuard)
  @Post('matches/:id/force-start') forceStart(@Req() req:AuthRequest,@Param('id') id:string){return this.games.forceStartLoading(parse(UUID,id),req.user.id);}
  @UseGuards(GameEmailGuard)
  @Get('matches/:id') snapshot(@Req() req: AuthRequest,@Param('id') id: string) { return this.games.snapshot(parse(UUID,id),req.user.id); }
  @UseGuards(GameEmailGuard)
  @Get('matches/:id/rounds/:round/preload')
  async preloadImage(@Req() req:AuthRequest,@Res({passthrough:true}) res:Response,@Param('id') id:string,@Param('round') round:string){
    const image=await this.games.preloadImage(parse(UUID,id),parse(RoundIndex,Number(round)),req.user.id,req.headers.accept==='application/json');
    res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Artwork-Mime',image.mime);
    if(image.cdnUrl)return deliverCdnArtwork(res,image.cdnUrl);
    return new StreamableFile(image.body,{type:'application/octet-stream'});
  }
  @Get('matches/:id/result') result(@Req() req: AuthRequest,@Param('id') id: string) { return this.games.result(parse(UUID,id),req.user.id); }
  @Post('matches/:id/publication') publication(@Req() req:AuthRequest,@Param('id') id:string,@Body() body:unknown){return this.games.setResultPublication(parse(UUID,id),req.user.id,parse(ResultPublicationInput,body).published);}
  @Get('matches/:id/rounds/:round/result-reveal') async revealResult(@Req() req:AuthRequest,@Param('id') id:string,@Param('round') round:string){
    const matchId=parse(UUID,id),index=parse(RoundIndex,Number(round)),original=await this.games.revealResultArtwork(matchId,index,req.user.id);
    return {title:original.title,imageUrl:`/api/matches/${matchId}/rounds/${index}/result-original`};
  }
  @Get('matches/:id/rounds/:round/result-original') async resultOriginal(@Req() req:AuthRequest,@Res({passthrough:true}) res:Response,@Param('id') id:string,@Param('round') round:string){
    const original=await this.games.revealResultArtwork(parse(UUID,id),parse(RoundIndex,Number(round)),req.user.id);
    return deliverOriginal(req,res,original.key);
  }
  @Get('matches/:id/rounds/:round/result-image') async resultImage(@Req() req:AuthRequest,@Res({passthrough:true}) res:Response,@Param('id') id:string,@Param('round') round:string,@Query('view') view:unknown){
    const image=await this.games.resultImage(parse(UUID,id),parse(RoundIndex,Number(round)),req.user.id,view==='question',req.headers.accept==='application/json');
    if(image.cdnUrl)return deliverCdnArtwork(res,image.cdnUrl);
    if(image.body){res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'none'; sandbox");return new StreamableFile(image.body,{type:image.mime});}
    if(!/^[a-f0-9-]{36}\.(svg|webp)$/.test(image.key))throw new ServiceUnavailableException('Invalid asset key');
    const path=join(configuration().ASSET_DIR,image.key);try{await stat(path);}catch{throw new ServiceUnavailableException('Artwork file missing');}
    res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'none'; sandbox");
    return new StreamableFile(createReadStream(path),{type:image.mime});
  }
  @UseGuards(GameEmailGuard)
  @Post('matches/:id/guesses') guess(@Req() req: AuthRequest,@Param('id') id: string,@Body() body: unknown) { return this.games.guess(parse(UUID,id),req.user.id,parse(GuessInput,body)); }
  @Post('matches/:id/return') returnFromChallenge(@Req() req:AuthRequest,@Param('id') id:string){return this.games.returnFromChallenge(parse(UUID,id),req.user.id);}
  @UseGuards(GameEmailGuard)
  @Post('matches/:id/skip') skip(@Req() req:AuthRequest,@Param('id') id:string,@Body() body:unknown){return this.games.skipRound(parse(UUID,id),req.user.id,parse(z.object({round:RoundIndex}).strict(),body).round);}
  @UseGuards(GameEmailGuard)
  @Post('matches/:id/noise-hits') noiseHit(@Req() req:AuthRequest,@Param('id') id:string,@Body() body:unknown){return this.games.noiseHit(parse(UUID,id),req.user.id,parse(NoiseHitInput,body));}
  @UseGuards(GameEmailGuard)
  @Get('matches/:id/progress') progress(@Req() req: AuthRequest,@Param('id') id: string) { return this.games.progress(parse(UUID,id),req.user.id); }
  @UseGuards(GameEmailGuard)
  @Get('matches/:id/rounds/:round/hints') hints(@Req() req: AuthRequest,@Param('id') id: string,@Param('round') round: string) { return this.games.hints(parse(UUID,id),req.user.id,parse(RoundIndex,Number(round))); }
  @UseGuards(GameEmailGuard)
  @Post('matches/:id/rounds/:round/hints/:index') hint(@Req() req: AuthRequest,@Param('id') id: string,@Param('round') round: string,@Param('index') index: string) { return this.games.hints(parse(UUID,id),req.user.id,parse(RoundIndex,Number(round)),parse(z.coerce.number().int().min(0).max(2),index)); }
  @UseGuards(GameEmailGuard)
  @Get('matches/:id/rounds/:round/original') async original(@Req() req: AuthRequest,@Res({passthrough:true}) res: Response,@Param('id') id: string,@Param('round') round: string) {
    const key=await this.games.originalImage(parse(UUID,id),parse(RoundIndex,Number(round)),req.user.id);
    return deliverOriginal(req,res,key);
  }
  @UseGuards(GameEmailGuard)
  @Get('matches/:id/rounds/:round/image') async image(@Req() req: AuthRequest,@Res({passthrough:true}) res: Response,@Param('id') id: string,@Param('round') round: string) {
    const art = await this.games.image(parse(UUID,id),parse(RoundIndex,Number(round)),req.user.id);
    if(req.headers.accept==='application/json'&&art.difficulty==='ez'&&art.storage_key){
      const url=await publishEz(art.storage_key);
      if(url)return deliverCdnArtwork(res,url);
    }
    if(art.body){res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'none'; sandbox");return new StreamableFile(art.body,{type:art.mime});}
    if (!/^[a-f0-9-]+\.(svg|webp)$/.test(art.storage_key)) throw new ServiceUnavailableException('Invalid asset key');
    const path = join(configuration().ASSET_DIR,art.storage_key);
    try { await stat(path); } catch { throw new ServiceUnavailableException('Artwork file missing'); }
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'none'; sandbox");
    return new StreamableFile(createReadStream(path),{type:art.mime});
  }
  @UseGuards(GameEmailGuard)
  @Post('rooms') createRoom(@Req() req: AuthRequest,@Body() body: unknown) { return this.rooms.create(req.user,parse(RoomOptions,body)); }
  @UseGuards(GameEmailGuard)
  @Post('rooms/:code/join') join(@Req() req: AuthRequest,@Param('code') code: string) { return this.rooms.join(parse(RoomCode,code),req.user); }
  @UseGuards(GameEmailGuard)
  @Post('rooms/listed/:id/join') joinListed(@Req() req:AuthRequest,@Param('id') id:string){return this.rooms.joinListed(parse(UUID,id),req.user);}
  @Post('rooms/:code/visibility') roomVisibility(@Req() req:AuthRequest,@Param('code') code:string,@Body() body:unknown){
    const {visibility}=parse(z.object({visibility:RoomVisibility}).strict(),body);
    return this.rooms.setVisibility(parse(RoomCode,code),req.user.id,visibility);
  }
  @Get('rooms/:code/chat') @Header('Cache-Control','private, no-store') roomChat(@Req() req:AuthRequest,@Param('code') code:string){
    return this.rooms.chatHistory(parse(RoomCode,code),req.user.id);
  }
  @Post('rooms/:code/chat') sendRoomChat(@Req() req:AuthRequest,@Param('code') code:string,@Body() body:unknown){
    return this.rooms.sendChat(parse(RoomCode,code),req.user,parse(RoomChatInput,body));
  }
  @Get('rooms/:code') room(@Req() req: AuthRequest,@Param('code') code: string) { return this.rooms.snapshot(parse(RoomCode,code),req.user.id); }
  @Get('rooms/:code/performances') roomPerformances(@Req() req:AuthRequest,@Param('code') code:string){return this.rooms.performances(parse(RoomCode,code),req.user.id);}
  @UseGuards(GameEmailGuard)
  @Post('rooms/:code/ready') ready(@Req() req: AuthRequest,@Param('code') code: string,@Body() body: unknown) { return this.rooms.ready(parse(RoomCode,code),req.user.id,parse(ReadyInput,body).ready); }
  @Post('rooms/:code/options') roomOptions(@Req() req: AuthRequest,@Param('code') code: string,@Body() body: unknown) { return this.rooms.configure(parse(RoomCode,code),req.user.id,parse(RoomOptions,body)); }
  @UseGuards(GameEmailGuard)
  @Post('rooms/:code/start') start(@Req() req: AuthRequest,@Param('code') code: string) { return this.rooms.start(parse(RoomCode,code),req.user.id,req.headers['x-artwork-ready']==='1'); }
  @Post('rooms/:code/leave') leave(@Req() req: AuthRequest,@Param('code') code: string) { return this.rooms.leave(parse(RoomCode,code),req.user.id); }
  @Post('rooms/:code/kick') kick(@Req() req:AuthRequest,@Param('code') code:string,@Body() body:unknown){return this.rooms.kick(parse(RoomCode,code),req.user.id,parse(RoomPlayerInput,body).userId);}
  @Post('rooms/:code/transfer-host') transferHost(@Req() req:AuthRequest,@Param('code') code:string,@Body() body:unknown){return this.rooms.transferHost(parse(RoomCode,code),req.user.id,parse(RoomPlayerInput,body).userId);}
}
