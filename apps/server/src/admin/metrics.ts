import {cpus,freemem,totalmem,uptime} from 'node:os';
import {readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
async function traffic(){
  if(process.platform==='linux'){
    const data=await readFile('/proc/net/dev','utf8');
    let rx=0,tx=0;
    for(const line of data.split('\n').slice(2)){
      const [name,stats]=line.trim().split(':');if(!stats||name==='lo')continue;
      const values=stats.trim().split(/\s+/).map(Number);rx+=values[0]!;tx+=values[8]!;
    }
    return {rx,tx};
  }
  if(process.platform==='win32'){
    const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '$n=Get-NetAdapter -Physical | Where-Object Status -eq Up | Get-NetAdapterStatistics; [Console]::WriteLine(("{0} {1}" -f [long](($n | Measure-Object ReceivedBytes -Sum).Sum),[long](($n | Measure-Object SentBytes -Sum).Sum)))'],{windowsHide:true,timeout:12000});
    const [rx,tx]=stdout.trim().split(/\s+/).map(Number);
    if(Number.isFinite(rx)&&Number.isFinite(tx))return {rx:rx!,tx:tx!};
  }
  return null;
}
function cpuTime(){
  return cpus().reduce((sum,{times})=>({idle:sum.idle+times.idle,total:sum.total+Object.values(times).reduce((a,b)=>a+b,0)}),{idle:0,total:0});
}
export function monitor(){
  let previous=cpuTime(),last:{rx:number;tx:number;time:number}|null=null,busy=false;
  let cpu:number|null=null,network:{rx:number;tx:number}|null=null;
  async function sample(){
    if(busy)return;busy=true;
    try{
      const next=cpuTime(),elapsed=next.total-previous.total;
      cpu=elapsed>0?100*(1-(next.idle-previous.idle)/elapsed):null;previous=next;
      const counters=await traffic(),time=performance.now();
      network=counters&&last&&counters.rx>=last.rx&&counters.tx>=last.tx?{
        rx:(counters.rx-last.rx)*1000/(time-last.time),tx:(counters.tx-last.tx)*1000/(time-last.time)}:null;
      last=counters?{...counters,time}:null;
    }catch{network=null;last=null;}finally{busy=false;}
  }
  void sample();const timer=setInterval(()=>void sample(),5000);timer.unref();
  return {read:()=>({cpu,totalMemory:totalmem(),usedMemory:totalmem()-freemem(),uptime:uptime(),network}),stop:()=>clearInterval(timer)};
}
