'use strict';
const el=id=>document.getElementById(id);
let status=null,aliases=[],signed=false,working=false,operation=null,epoch=0,loading=false,toastTimer=0,lastOk=0;
let matchFilter='',aliasFilter='open';
const modeLabel={running:'运行中',maintenance:'维护中',stopped:'已停止'};
const phaseLabel={loading:'加载中',active:'答题中',waiting:'等待中'};
const GiB=2**30;

/* ---------- helpers ---------- */
const formatBytes=n=>n>=1048576?(n/1048576).toFixed(1)+' MiB':(n/1024).toFixed(1)+' KiB';
const formatClock=iso=>new Date(iso).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
function remaining(iso){
  const minutes=Math.ceil((Date.parse(iso)-Date.now())/60000);
  if(minutes<=0)return '已截止';
  const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60);
  return days?`剩余 ${days} 天 ${hours} 小时`:hours?`剩余 ${hours} 小时 ${minutes%60} 分`:`剩余 ${minutes} 分`;
}
/** Same rule as the alias_proposal_results view: rounded approval share of at least 67%. */
const approval=(yes,no)=>yes+no?Math.round(100*yes/(yes+no)):0;
const passes=(yes,no)=>no===0?yes>=10:200*yes>=133*(yes+no);
function h(tag,props,...children){
  const node=document.createElement(tag);
  for(const [key,value] of Object.entries(props||{})){
    if(value==null||value===false)continue;
    if(key==='class')node.className=value;
    else if(key==='style')Object.assign(node.style,value);
    else if(key.startsWith('on'))node[key]=value;
    else node.setAttribute(key,value===true?'':String(value));
  }
  for(const child of children.flat())if(child!=null&&child!==false)node.append(child instanceof Node?child:String(child));
  return node;
}
function toast(text,kind='ok'){
  const box=el('toast');box.textContent=text;box.dataset.kind=kind;box.hidden=false;
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>{box.hidden=true;},kind==='error'?7000:3500);
}
function setPressed(group,value){for(const b of group.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.value===value));}

/* ---------- session & api ---------- */
function session(value){
  signed=value;epoch++;el('console').hidden=!value;el('logout').hidden=!value;el('top-status').hidden=!value;el('login').hidden=value;
  if(!value){status=null;aliases=[];el('metrics').replaceChildren();el('matches').replaceChildren();el('aliases').replaceChildren();resetManagement();if(el('confirm').open)el('confirm').close();}
}
async function api(path,body){
  const r=await fetch('/admin/api/'+path,{method:body===undefined?'GET':'POST',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json','X-Phiguess-Admin':'1'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await r.json().catch(()=>({}));
  if(!r.ok){if(r.status===401&&path!=='login')session(false);throw Error(data.message||'请求失败');}
  return data;
}

/* ---------- confirm dialog ---------- */
function ask({kind,title,detail,path,body,danger=false,confirm='确认',field=null}){
  if(working)return;operation={path,body,field};
  el('edit-field').hidden=!field;el('edit-value').disabled=!field;
  if(field){
    const input=el('edit-value');el('edit-field').querySelector('span').textContent=field.label;
    input.type=field.type||'text';input.autocomplete=field.type==='password'?'new-password':'off';
    input.value=field.value??'';input.maxLength=field.max??160;input.minLength=field.minLength??0;
    if(field.type==='number'){input.min='0';input.max='2147483647';input.step='1';}
    input.required=!field.optional;
  }
  el('action-kind').textContent=kind;el('action-title').textContent=title;el('action-detail').textContent=detail;
  el('maintenance-fields').hidden=body.mode!=='maintenance';el('reason').value=status?.notice?.reason??'';el('recovery').value='';el('action-error').textContent='';
  el('confirm').dataset.danger=String(danger);el('apply').dataset.danger=String(danger);el('apply').replaceChildren(h('span',null,confirm));
  el('confirm').showModal();
}
const modeActions={
  running:{title:'恢复游戏服务？',detail:'重新开放游戏，并恢复维护前保存的对局与房间。',confirm:'恢复服务'},
  maintenance:{title:'进入维护？',detail:'玩家将看到维护页。进行中的对局和房间会先保存，维护结束后可以继续。管理后台保持在线。',confirm:'进入维护'},
  stopped:{title:'关停游戏后端？',detail:'游戏后端会正常关闭并保存运行状态，玩家无法访问游戏。管理后台保持在线。',confirm:'关停后端',danger:true},
};

/* ---------- overview ---------- */
function serviceState(data){
  if(data.busy)return {key:'busy',label:'切换中'};
  if(data.error)return {key:'error',label:'异常'};
  return {key:data.mode,label:modeLabel[data.mode]??data.mode};
}
function paintService(data){
  const state=serviceState(data);
  el('service').dataset.mode=state.key;el('mode').textContent=state.label;
  el('top-status').dataset.mode=state.key;el('top-status').querySelector('span').textContent=`${state.label} · v${data.version}`;
  el('service-meta').textContent=`Phiguess v${data.version} · 游戏后端${data.backend?'在线':'离线'} · 进行中对局 ${data.matches?.length??0} 场`;
  const notice=data.error||(data.notice&&[data.notice.reason,
    data.notice.startsAt&&'开始于 '+formatClock(data.notice.startsAt),
    data.notice.estimatedRecoveryAt&&'预计 '+formatClock(data.notice.estimatedRecoveryAt)+' 恢复',
    data.notice.progressSaved&&'对局进度已保存'].filter(Boolean).join(' · '));
  el('service-note').hidden=!notice;el('service-note').textContent=notice||'';
  for(const button of document.querySelectorAll('.mode-switch button')){
    const current=!data.error&&button.dataset.mode===data.mode;
    button.setAttribute('aria-current',String(current));button.disabled=data.busy||current;
  }
}
function metric(label,value,{unit,sub,percent,level,extra}={}){
  return h('div',{class:'metric','data-level':level},
    h('p',{class:'eyebrow'},h('span',null,label),level&&percent==null?h('i',{class:'dot','aria-hidden':'true'}):null),
    extra??h('strong',null,value,unit?h('small',null,unit):null),
    sub?h('span',{class:'sub'},sub):null,
    percent!=null?h('div',{class:'bar',role:'img','aria-label':`${label} ${Math.round(percent)}%`},h('i',{style:{width:`${Math.min(100,Math.max(0,percent))}%`}})):null);
}
const loadLevel=p=>p==null?undefined:p>=90?'bad':p>=70?'warn':'good';
const latencyLevel=(ms,warn,bad)=>ms==null?'bad':ms>=bad?'bad':ms>=warn?'warn':'good';
function paintMetrics(data,rtt){
  const host=data.host,memory=100*host.usedMemory/host.totalMemory;
  const days=Math.floor(host.uptime/86400),hours=Math.floor(host.uptime%86400/3600);
  el('metrics').replaceChildren(
    metric('CPU 使用率',host.cpu==null?'采样中':host.cpu.toFixed(1),{unit:host.cpu==null?null:'%',percent:host.cpu??0,level:loadLevel(host.cpu)}),
    metric('内存',(host.usedMemory/GiB).toFixed(1),{unit:`/ ${(host.totalMemory/GiB).toFixed(1)} GiB`,percent:memory,level:loadLevel(memory),sub:`已用 ${memory.toFixed(0)}%`}),
    metric('主机运行时间',days?String(days):String(hours),{unit:days?`天 ${hours} 小时`:'小时'}),
    metric('网络吞吐','',{extra:host.network?h('div',{class:'net'},h('span',null,'↓',formatBytes(host.network.rx),h('em',null,'/s')),h('span',null,'↑',formatBytes(host.network.tx),h('em',null,'/s'))):h('strong',null,'等待采样')}),
    metric('后台请求往返',String(Math.round(rtt)),{unit:'ms',level:latencyLevel(rtt,300,1000),sub:'浏览器 → 管理服务'}),
    metric('数据库响应',data.databaseMs==null?'不可用':data.databaseMs.toFixed(1),{unit:data.databaseMs==null?null:'ms',level:latencyLevel(data.databaseMs,50,200),sub:'PostgreSQL SELECT 1'}),
  );
}
function emptyMatches(){
  if(status?.backend)return [h('strong',null,'没有进行中的对局'),'玩家开局后会出现在这里，每 5 秒刷新。'];
  if(status?.mode==='maintenance')return [h('strong',null,'维护中'),status.notice?.progressSaved?'对局进度已保存，恢复服务后玩家可以继续。':'正在保存对局进度…'];
  return [h('strong',null,'游戏后端已停止'),'恢复服务后可查看对局。'];
}
function drawMatches(){
  const area=el('matches'),all=status?.matches??[],rows=all.filter(m=>!matchFilter||m.mode===matchFilter);
  el('match-count').textContent=String(all.length);
  for(const b of el('match-filter').querySelectorAll('button')){
    const n=b.dataset.value?all.filter(m=>m.mode===b.dataset.value).length:all.length;
    b.querySelector('span').textContent=`${{'':'全部',practice:'单人',room:'多人'}[b.dataset.value]} ${n}`;
  }
  if(!rows.length){
    area.replaceChildren(h('div',{class:'empty'},...emptyMatches()));
    return;
  }
  area.replaceChildren(...rows.map(matchCard));
}
async function copyText(text,label){
  try{
    if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(text);
    else{
      const box=h('textarea',{readonly:true,style:{position:'fixed',opacity:'0'}});box.value=text;document.body.append(box);
      box.select();const copied=document.execCommand('copy');box.remove();if(!copied)throw Error();
    }
    toast(`已复制${label}`);
  }catch{toast(`复制失败，请手动选择${label}`,'error');}
}
const copyChip=(label,value,extra)=>h('button',{type:'button',class:'copy-chip',title:`复制${label}：${value}`,onclick:()=>void copyText(value,label)},
  h('em',null,label),h('code',null,value),extra?h('small',null,extra):null);
function ago(iso){
  if(!iso)return null;
  const seconds=Math.max(0,Math.round((Date.now()-Date.parse(iso))/1000));
  return seconds<60?'刚刚':seconds<3600?`${Math.floor(seconds/60)} 分钟前`:`${Math.floor(seconds/3600)} 小时前`;
}
function avatar(player){
  const initial=h('span',{class:'avatar-initial','aria-hidden':'true'},[...player.name.trim()][0]?.toUpperCase()??'?');
  if(!player.avatarUrl)return h('div',{class:'avatar'},initial);
  const img=h('img',{src:player.avatarUrl,alt:'',loading:'lazy',decoding:'async'});
  img.onerror=()=>img.replaceWith(initial);
  return h('div',{class:'avatar'},img);
}
function playerCard(player){
  const type=player.accountType==='account'?['注册','blue']:player.accountType==='guest'?['游客',undefined]:null;
  return h('li',{class:'player'},
    avatar(player),
    h('div',{class:'player-body'},
      h('div',{class:'player-name'},h('strong',{title:player.name},player.name),type?h('span',{class:'tag','data-tone':type[1]},type[0]):null),
      copyChip('UUID',player.id),
      player.ip?copyChip('IP',player.ip,ago(player.seenAt)):h('span',{class:'copy-chip muted-chip'},h('em',null,'IP'),h('code',null,'尚无请求记录'))));
}
function matchCard(m){
  const title=m.mode==='room'?`多人房间 ${m.room??''}`.trim():'单人挑战';
  const names=m.players.map(p=>p.name).join('、');
  return h('article',{class:'match-card','data-mode':m.mode},
    h('header',{class:'match-head'},
      h('div',{class:'match-meta'},
        h('span',{class:'tag','data-tone':m.mode==='room'?'blue':undefined},m.mode==='room'?`房间 ${m.room??''}`.trim():'单人'),
        h('span',{class:'diff','data-d':m.difficulty},h('span',null,m.difficulty.toUpperCase())),
        h('strong',null,`第 ${m.round} 题`),
        h('span',{class:'phase','data-phase':m.phase},phaseLabel[m.phase]??'进行中'),
        h('span',{class:'muted'},`${m.players.length} 名玩家`)),
      h('div',{class:'match-side'},
        copyChip('对局 ID',m.id),
        h('button',{type:'button',class:'danger',onclick:()=>ask({
          kind:'MATCH / 对局',title:'强制结束这场对局？',detail:`${title}，玩家：${names}。对局会记为中断，无法继续。`,
          path:`matches/${m.id}/interrupt`,body:{},danger:true,confirm:'强制结束'})},h('span',null,'强制结束')))),
    h('ul',{class:'players',role:'list','aria-label':`${title}的玩家`},...m.players.map(playerCard)));
}

/* ---------- community ---------- */
function proposalState(p){
  if(p.moderation==='close')return {text:'管理员已关闭',tone:'amber'};
  if(p.moderation==='revoke')return {text:'管理员已撤销',tone:'amber'};
  if(p.status==='accepted')return {text:'已收录',tone:'green'};
  if(p.status==='expired')return {text:'未通过',tone:'pink'};
  return {text:remaining(p.expiresAt),tone:'blue'};
}
function voteCell(p){
  const total=p.yes+p.no,pct=approval(p.yes,p.no);
  const yesWidth=p.no?pct:Math.min(100,10*p.yes),noWidth=p.no?100-pct:0;
  const hint=p.status!=='open'?`赞成率 ${pct}%`:p.no?null:`距直接收录还差 ${Math.max(0,10-p.yes)} 票`;
  return h('div',{class:'votes'},
    h('div',{class:'vote-bar',role:'img','aria-label':`赞成 ${p.yes} 票，反对 ${p.no} 票`},
      h('i',{class:'yes',style:{width:`${yesWidth}%`}}),h('i',{class:'no',style:{width:`${noWidth}%`}}),p.no?h('b',{class:'mark','aria-hidden':'true'}):null),
    h('div',{class:'vote-line'},h('span',{class:'y'},`赞成 ${p.yes}`),h('span',{class:'n'},`反对 ${p.no}`),
      hint?h('span',null,hint):total?h('span',null,`${pct}% · `,h('span',{class:'verdict','data-pass':String(passes(p.yes,p.no))},passes(p.yes,p.no)?'将会收录':'将不通过')):null));
}
function drawAliases(){
  const area=el('aliases'),q=el('query').value.trim().toLowerCase();
  for(const b of el('alias-filter').querySelectorAll('button'))b.querySelector('b').textContent=String(aliases.filter(p=>p.status===b.dataset.value).length);
  const open=aliases.filter(p=>p.status==='open').length;el('open-count').hidden=!open;el('open-count').textContent=String(open);
  const rows=aliases.filter(p=>p.status===aliasFilter&&(!q||[p.alias,p.title,p.author].some(x=>String(x).toLowerCase().includes(q))));
  if(!rows.length){area.replaceChildren(h('div',{class:'empty'},h('strong',null,q?'没有匹配的提案':'这个分类暂无提案'),q?'换个关键词试试。':''));return;}
  area.replaceChildren(
    h('div',{class:'tr th',role:'row'},...['别名 / 歌曲','投稿人','投票','状态',''].map(t=>h('span',{role:'columnheader'},t))),
    ...rows.map(p=>{
      const state=proposalState(p),isOpen=p.status==='open',label=isOpen?'关闭投票':'撤销收录';
      const action=p.status==='expired'||p.moderation?null:h('button',{type:'button',class:'danger',onclick:()=>ask({
        kind:'COMMUNITY / 社区别名',title:`${label}？`,
        detail:`《${p.title}》的「${p.alias}」${isOpen?'将立即停止投票，并记为未通过。':'将从社区别名中移除，之后创建的对局不再接受这个别名。'}`,
        path:`proposals/${p.id}`,body:{action:isOpen?'close':'revoke'},danger:true,confirm:label})},h('span',null,label));
      return h('div',{class:'tr',role:'row'},
        h('div',{class:'cell wide c-alias',role:'cell',title:`${p.alias} · ${p.title}`},h('strong',null,p.alias),h('small',null,p.title)),
        h('div',{class:'cell c-author',role:'cell'},h('strong',{style:{fontSize:'14px'}},p.author)),
        h('div',{class:'cell wide c-votes',role:'cell'},voteCell(p)),
        h('div',{class:'cell c-state',role:'cell'},h('span',{class:'tag','data-tone':state.tone},state.text)),
        h('div',{class:'cell actions',role:'cell'},action));
    }));
}

/* ---------- refresh loop ---------- */
function paint(data,rtt){
  status=data;lastOk=Date.now();
  el('updated').textContent='每 5 秒自动刷新 · 更新于 '+new Date().toLocaleTimeString('zh-CN');el('updated').dataset.stale='false';
  paintService(data);paintMetrics(data,rtt);drawMatches();
}
async function refresh(){
  if(loading||document.hidden)return;loading=true;const ticket=epoch;
  try{
    const start=performance.now(),data=await api('status');if(ticket!==epoch)return;
    if(!signed)session(true);paint(data,performance.now()-start);
    // Proposals load on every tick so the tab badge can show pending votes.
    const current=epoch,rows=await api('proposals');
    if(signed&&epoch===current){aliases=rows;drawAliases();}
  }catch(error){
    if(signed){el('updated').dataset.stale='true';el('updated').textContent=`刷新失败 · ${error.message}`;}
    else session(false);
  }finally{loading=false;}
}

/* ---------- wiring ---------- */
el('login-form').onsubmit=async e=>{
  e.preventDefault();const f=e.currentTarget;el('login-error').textContent='';
  try{await api('login',{name:f.elements.name.value,password:f.elements.password.value});f.elements.password.value='';session(true);await refresh();}
  catch(error){el('login-error').textContent=error.message;}
};
el('logout').onclick=async()=>{try{await api('logout',{});session(false);}catch(e){toast(e.message,'error');}};
for(const btn of document.querySelectorAll('[data-tab]'))btn.onclick=()=>{
  const id=btn.dataset.tab;
  for(const b of document.querySelectorAll('[data-tab]'))b.setAttribute('aria-pressed',String(b===btn));
  el('overview').hidden=id!=='overview';el('community').hidden=id!=='community';showManagement(id);void refresh();
};
for(const b of document.querySelectorAll('.mode-switch button'))b.onclick=()=>{
  const mode=b.dataset.mode,info=modeActions[mode];
  ask({kind:'SERVICE / 游戏服务',title:info.title,detail:info.detail,path:'mode',body:{mode},danger:Boolean(info.danger),confirm:info.confirm});
};
el('match-filter').onclick=e=>{const b=e.target.closest('button');if(!b)return;matchFilter=b.dataset.value;setPressed(el('match-filter'),matchFilter);drawMatches();};
el('alias-filter').onclick=e=>{const b=e.target.closest('button');if(!b)return;aliasFilter=b.dataset.value;setPressed(el('alias-filter'),aliasFilter);drawAliases();};
el('query').oninput=drawAliases;
el('refresh-alias').onclick=()=>void refresh();
el('cancel').onclick=()=>el('confirm').close();
el('confirm').addEventListener('close',()=>{el('edit-value').value='';operation=null;});
el('confirm').oncancel=e=>{if(working)e.preventDefault();};
el('action-form').onsubmit=async e=>{
  e.preventDefault();if(working||!operation)return;working=true;el('apply').disabled=true;el('cancel').disabled=true;
  try{
    const {path,field}=operation,body={...operation.body};
    if(field){const value=el('edit-value').value;body[field.key]=field.type==='password'?value:field.type==='number'?Number(value):value.trim();}
    if(body.mode==='maintenance'){body.reason=el('reason').value;body.estimatedRecoveryAt=el('recovery').value?new Date(el('recovery').value).toISOString():null;}
    const result=await api(path,body);el('confirm').close();toast(path==='manage/aliases/sync'?`同步完成，更新了 ${result.changed} 首歌曲`:'操作已完成');await Promise.all([refresh(),reloadManagement()]);
  }catch(error){el('action-error').textContent=error.message;}
  finally{working=false;el('apply').disabled=false;el('cancel').disabled=false;}
};
void refresh();
setInterval(()=>{if(signed&&!working)void refresh();},5000);
