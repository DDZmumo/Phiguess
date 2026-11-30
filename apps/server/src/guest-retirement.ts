import type { Db } from './db';
import { removePlayers } from './player-removal';

export const guestDeadlineSql='(SELECT deadline FROM guest_login_retirement)';

export async function retireExpiredGuests(db:Db):Promise<number>{
  return db.transaction(sql=>removePlayers(sql,`password_hash IS NULL AND ${guestDeadlineSql}<=statement_timestamp()`));
}

export function scheduleGuestRetirement(db:Db):()=>Promise<void>{
  let timer:NodeJS.Timeout|undefined;
  let running:Promise<void>|undefined;
  let stopped=false;

  function schedule(delay:number){
    if(!stopped)timer=setTimeout(()=>{running=run();},delay).unref();
  }
  async function run(){
    try{
      const {rows:[policy]}=await db.query<{delay:number|null}>(`SELECT
        extract(epoch FROM (${guestDeadlineSql}-statement_timestamp()))::float8*1000 AS delay`);
      if(policy?.delay==null)throw new Error('Guest login retirement deadline is missing');
      if(policy.delay>0){
        schedule(Math.ceil(policy.delay));
      }else{
        const removed=await retireExpiredGuests(db);
        if(removed)console.info('Retired guest accounts:',removed);
      }
    }catch(error){
      console.error('Guest account cleanup failed',error);
      schedule(30_000);
    }
  }
  schedule(0);
  return async()=>{
    stopped=true;
    clearTimeout(timer);
    await running;
  };
}
