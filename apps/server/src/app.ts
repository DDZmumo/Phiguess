import { Module, type DynamicModule, type INestApplication } from '@nestjs/common';
import { json } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { AuthGuard, AuthService, GameEmailGuard } from './auth';
import { AliyunDirectMail } from './aliyun-direct-mail';
import { EmailVerification } from './email-verification';
import { CatalogService } from './catalog';
import { configuration } from './config';
import {isAllowedOrigin} from './origins';
import { Db } from './db';
import { Events } from './events';
import { GamesService } from './games';
import { GameController, PublicController } from './http';
import { RealtimeGateway } from './realtime';
import { RoomsService } from './rooms';
import { MediaService } from './media';
import { GeneratedArtworks } from './generated-artworks';
import { LibraryService } from './library';
import { AliasProposalsController } from './alias-proposals';
import { GAME_ADMINS } from './game-admins';

@Module({ controllers:[PublicController,GameController,AliasProposalsController], providers:[Db,AuthService,AuthGuard,GameEmailGuard,EmailVerification,AliyunDirectMail,CatalogService,Events,GeneratedArtworks,GamesService,RoomsService,RealtimeGateway,MediaService,LibraryService] })
export class AppModule {
  static withGameAdmins(ids:ReadonlySet<string>):DynamicModule {
    return {module:AppModule,providers:[{provide:GAME_ADMINS,useValue:ids}]};
  }
}
export function configureApp(app: INestApplication) {
  const config=configuration();
  app.getHttpAdapter().getInstance().set('trust proxy',config.TRUST_PROXY==='1' ? 1 : false);
  app.use(helmet()); app.use(json({limit:'16kb',inflate:false}));
  app.enableCors({origin:(origin:string|undefined,callback:(error:Error|null,allow?:boolean)=>void)=>callback(null,!origin||isAllowedOrigin(origin,config.PUBLIC_ORIGIN,config.NODE_ENV,config.ADDITIONAL_ORIGINS)),methods:['GET','POST'],allowedHeaders:['Authorization','Content-Type','X-Artwork-Ready']});
  app.use('/api',rateLimit({windowMs:60_000,limit:240,standardHeaders:'draft-8',legacyHeaders:false}));
  app.use('/api/auth/login',rateLimit({windowMs:15*60_000,limit:20,standardHeaders:'draft-8',legacyHeaders:false}));
  app.use(['/api/auth/email-code','/api/me/email-code'],rateLimit({windowMs:15*60_000,limit:30,standardHeaders:'draft-8',legacyHeaders:false}));
  app.use(['/api/me/password','/api/me/email','/api/auth/register','/api/auth/password-reset'],
    rateLimit({windowMs:15*60_000,limit:40,standardHeaders:'draft-8',legacyHeaders:false}));
  app.use('/api/me/avatar',rateLimit({windowMs:60_000,limit:6,standardHeaders:'draft-8',legacyHeaders:false}));
}
