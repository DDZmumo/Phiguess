import 'reflect-metadata';
import { ServiceUnavailableException, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { defer, finalize } from 'rxjs';
import { AppModule, configureApp } from './app';
import { configuration } from './config';
import { GamesService } from './games';
import { RealtimeGateway } from './realtime';
import { RoomsService } from './rooms';

class RestartRequests implements NestInterceptor {
  private accepting=false;
  private readonly inFlight=new Set<Promise<void>>();

  resume(){this.accepting=true;}

  async pause(){
    this.accepting=false;
    await Promise.all(this.inFlight);
  }

  intercept(_context:ExecutionContext,next:CallHandler){
    return defer(()=>{
      if(!this.accepting)throw new ServiceUnavailableException('Phiguess 正在更新');
      let finish!:()=>void;
      const pending=new Promise<void>(resolve=>{finish=resolve;});
      this.inFlight.add(pending);
      return defer(()=>next.handle()).pipe(finalize(()=>{this.inFlight.delete(pending);finish();}));
    });
  }
}

export async function startServer(aliasModerators:ReadonlySet<string>=new Set()) {
  const app=await NestFactory.create(AppModule.withAliasModerators(aliasModerators),{bodyParser:false});
  configureApp(app);
  const games=app.get(GamesService),rooms=app.get(RoomsService),gateway=app.get(RealtimeGateway);
  const requests=new RestartRequests();
  gateway.pauseSubscriptions(true);
  app.useGlobalInterceptors(requests);
  try{
    await app.listen(configuration().PORT,'0.0.0.0');
    rooms.resumeRestart(await games.resumeRestart());
    gateway.pauseSubscriptions(false);
    requests.resume();
  }catch(error){
    await app.close().catch(closeError=>console.error(closeError));
    throw error;
  }

  let shutdown:Promise<void>|undefined;
  async function saveAndClose(){
    gateway.pauseSubscriptions(true);
    try{
      await requests.pause();
      await games.pauseForRestart();
      await games.saveRestart(await rooms.pauseForRestart());
    }finally{
      await app.close();
    }
  }
  return {app,shutdown:()=>shutdown??=saveAndClose()};
}

async function main(){
  const server=await startServer();
  const stop=()=>void server.shutdown().catch(error=>{console.error(error);process.exitCode=1;});
  process.on('SIGTERM',stop);
  process.on('SIGINT',stop);
}

if(require.main===module)void main().catch(error=>{console.error(error);process.exitCode=1;});
