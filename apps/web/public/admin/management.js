'use strict';
const managementViews={
  players:{title:'玩家管理',placeholder:'搜索玩家名或 ID',filters:{'':'全部',account:'注册玩家',guest:'游客',suspended:'已封禁'},columns:['玩家 / ID','身份','对局 / 会话','创建时间','操作']},
  scores:{title:'排行榜公开成绩',placeholder:'搜索玩家或对局 ID',filters:{'':'全部',in:'IN',at:'AT',hidden:'已隐藏'},columns:['玩家 / 对局','榜单条件','成绩','状态','操作']},
  artworks:{title:'曲绘库',placeholder:'搜索曲名、画师或曲包',filters:{'':'全部',enabled:'参与出题',disabled:'已停用'},columns:['曲绘 / 歌曲','画师','出题状态','操作']},
  aliasLib:{title:'别名库',placeholder:'搜索曲名或别名',filters:{synced:'Phi-Plugin 同步',community:'Phiguess 社区'},columns:[]}
};
let manageTab=null,manageFilter='',managePage=1,manageRequest=0,searchTimer=0;
// Chapter filtering applies to song-based views; page size is remembered in this browser.
const CHAPTER_VIEWS=new Set(['artworks','aliasLib']),PAGE_SIZES=[10,24,50,100];
let manageChapter='',managePages=1,chapterList=null;
let manageSize=PAGE_SIZES.includes(Number(localStorage.getItem('phiguess-admin-page-size')))?Number(localStorage.getItem('phiguess-admin-page-size')):24;
async function loadChapters(){
  if(chapterList)return;
  try{chapterList=await api('manage/chapters');}catch{chapterList=null;return;}
  const groups={main:'主线',side:'支线',collab:'合作 / EX',other:'其他'},select=el('management-chapter');
  select.replaceChildren(h('option',{value:''},'全部章节'),...Object.entries(groups).map(([key,label])=>{
    const items=chapterList.filter(c=>c.group===key);
    return items.length?h('optgroup',{label},...items.map(c=>h('option',{value:c.id},`${c.name}（${c.count}）`))):null;
  }));
  select.value=manageChapter;
}

function resetManagement(){
  showManagement(null);el('management-table').replaceChildren();el('management-search').value='';
  el('overview').hidden=false;el('community').hidden=true;
  for(const b of document.querySelectorAll('[data-tab]'))b.setAttribute('aria-pressed',String(b.dataset.tab==='overview'));
}
function showManagement(id){
  clearTimeout(searchTimer);manageRequest++;manageTab=managementViews[id]?id:null;
  if(playerBanView)setPlayerBanView(false);el('player-ban-toggle').hidden=id!=='players';
  el('management').hidden=!manageTab;if(!manageTab)return;
  const view=managementViews[id];manageFilter=Object.keys(view.filters)[0];managePage=1;
  manageChapter='';el('management-chapter').value='';el('chapter-field').hidden=!CHAPTER_VIEWS.has(id);
  if(CHAPTER_VIEWS.has(id))void loadChapters();
  el('management-title').textContent=view.title;el('management-search').value='';el('management-search').placeholder=view.placeholder;
  el('management-filters').replaceChildren(...Object.entries(view.filters).map(([value,label])=>
    h('button',{type:'button','data-value':value,onclick:()=>{manageFilter=value;managePage=1;void reloadManagement();}},h('span',null,label))));
  void reloadManagement();
}
const mButton=(label,click,danger=false)=>h('button',{type:'button',class:danger?'danger':'ghost',onclick:click},h('span',null,label));
const mCell=(content,sub)=>h('div',{class:'cell',role:'cell'},h('strong',null,content),sub!=null?h('small',{title:String(sub)},sub):null);
const mActions=(...buttons)=>h('div',{class:'cell actions',role:'cell'},...buttons);
const mTag=(text,tone)=>h('div',{class:'cell',role:'cell'},h('span',{class:'tag','data-tone':tone},text));
function mRow(cells){return h('div',{class:'tr',role:'row'},...cells);}
function collectionRow(data){
  const r=data;
  if(manageTab==='players'){
    const path='manage/players/'+r.id;
    const identity=r.guest?'游客':'注册玩家';
    const playerState=h('div',{class:'cell',role:'cell'},
      h('span',{class:'tag','data-tone':r.suspended?'pink':'blue'},identity+(r.suspended?' · 已封禁':'')),
      r.suspended?h('small',{class:'proposal-ban-period',title:'封禁'+formatBanUntil(r.suspended_until)},r.suspended_until?banShort(r.suspended_until)+' 解封':'永久封禁'):null,
      h('small',{title:r.email},r.email??'邮箱未绑定'));
    return mRow([mCell(r.name,r.id),playerState,mCell(r.games+' 场',r.sessions+' 个有效会话'),mCell(formatClock(r.created_at)),
      mActions(mButton('改名',()=>ask({kind:'PLAYER / 玩家',title:'修改玩家名',detail:r.guest?r.name+' · 游客':r.name+' · 注册玩家将使用新名字登录。',path,body:{},field:{key:'name',label:'玩家名',value:r.name,max:24},confirm:'保存'})),
        r.guest?null:mButton('重置密码',()=>ask({kind:'PLAYER / 玩家',title:'重置玩家密码',detail:r.name+' 的现有登录会话将失效。',path,body:{},
          field:{key:'password',type:'password',label:'新密码（8–128 位）',minLength:8,max:128},confirm:'重置密码'})),
        mButton(r.suspended?'解封':'封禁',()=>ask({kind:'PLAYER / 玩家',title:r.suspended?'解封玩家？':'封禁玩家？',
          detail:r.name+(r.suspended?' 的封禁将解除。':' 的会话将失效，当前对局将结束。')+(r.guest?'游客退出后无法使用密码找回此身份。':''),
          path,body:{suspended:!r.suspended},danger:!r.suspended,chooseBanDuration:!r.suspended,confirm:r.suspended?'解封玩家':'封禁玩家'}),!r.suspended),
        mButton(r.guest?'删除游客':'删除玩家',()=>ask({kind:'PLAYER / 玩家',title:'删除'+(r.guest?'游客':'注册玩家')+'？',
          detail:r.name+'（'+r.id+'）。将清除身份资料、登录凭据和榜单记录。历史对局和投票保留为匿名记录，无法恢复账号。',path,body:{action:'delete',expectedName:r.name},danger:true,confirm:'确认删除'}),true))]);
  }
  if(manageTab==='scores'){
    const label=r.hidden?'恢复展示':'隐藏成绩';
    const path='manage/scores/'+r.id+'/'+r.user_id;
    return mRow([mCell(r.name,r.id),mCell(r.difficulty.toUpperCase()+' · '+r.health_capacity+' HP',r.round_seconds+' 秒 / 题 · '+r.rules_version),
      mCell(Number(r.score).toLocaleString('zh-CN')+' 分','答对 '+r.correct+' 首'),mTag(r.hidden?'已隐藏':'已公开',r.hidden?'pink':'blue'),
      mActions(mButton('修改分数',()=>ask({kind:'LEADERBOARD / 排行榜',title:'修订成绩',detail:r.name+' · '+r.id+'。将更新这场对局的总分并重新计算排名。',path,body:{},
        field:{key:'score',type:'number',label:'修订后的总分',value:r.score},confirm:'保存分数'})),
        mButton(label,()=>ask({kind:'LEADERBOARD / 排行榜',title:label+'？',detail:r.name+' · '+r.score+' 分。变更仅影响公开排名，保留对局成绩。',
          path,body:{hidden:!r.hidden},danger:!r.hidden}),!r.hidden),
        mButton('删除成绩',()=>ask({kind:'LEADERBOARD / 排行榜',title:'删除这条榜单成绩？',detail:r.name+' · '+r.score+' 分。此成绩永久退出榜单，无法重新发布。对局历史保留。',path,body:{action:'delete'},danger:true,confirm:'删除成绩'}),true))]);
  }
  if(manageTab==='artworks'){
    const path='manage/artworks/'+r.id,image='/admin/api/'+path+'/image';
    const preview=r.preview?h('a',{href:image,target:'_blank',rel:'noopener','aria-label':'查看《'+r.title+'》曲绘'},h('img',{src:image,loading:'lazy',alt:''})):null;
    return mRow([h('div',{class:'art-cell',role:'cell'},preview,mCell(r.title,[r.chapter_name,r.variant].filter(Boolean).join(' · '))),
      mCell(r.illustrator||'未标注'),mTag(r.in_pool?'参与出题':'已停用',r.in_pool?'blue':'pink'),
      mActions(mButton('编辑画师',()=>ask({kind:'ARTWORK / 曲绘',title:'修订画师署名',detail:'《'+r.title+'》 · '+r.variant+'。清空可恢复导入时的署名。',
        path,body:{},field:{key:'illustrator',label:'画师',value:r.illustrator,max:160,optional:true},confirm:'保存'})),
        mButton(r.in_pool?'暂停出题':'恢复出题',()=>ask({kind:'ARTWORK / 曲绘',title:r.in_pool?'暂停使用这组曲绘出题？':'恢复使用这组曲绘？',
          detail:'《'+r.title+'》 · '+r.variant+'。设置对这组曲绘各难度的新对局生效。',path,body:{in_pool:!r.in_pool},danger:r.in_pool}),r.in_pool))]);
  }
  if(manageFilter==='synced'){
    return mRow([mCell(r.title,r.composer),h('div',{class:'alias-names',role:'cell'},...(r.aliases.length?r.aliases.map(a=>h('span',{class:'tag'},a)):['暂无别名']))]);
  }
  return mRow([mCell(r.alias,r.submitted_alias?'原投稿：'+r.submitted_alias:null),mCell(r.title),mCell(r.author),
    mActions(mButton('编辑别名',()=>ask({kind:'COMMUNITY / 社区别名',title:'编辑社区别名',detail:'《'+r.title+'》的新对局将采用修订后的别名。',
      path:'manage/aliases/community/'+r.id,body:{previous:r.alias},field:{key:'alias',label:'别名',value:r.alias,max:40},confirm:'保存'})))]);
}
/* ---------- Player ban list: same cards as the submission ban list ---------- */
let playerBanView=false,playerBans=[];
async function loadPlayerBans(){
  try{const rows=await api('manage/player-bans');if(signed&&manageTab==='players'){playerBans=rows;drawPlayerBans();}}
  catch(error){if(playerBanView)toast(error.message,'error');}
}
function drawPlayerBans(){
  el('player-ban-count').textContent=String(playerBans.length);el('player-ban-count').dataset.zero=String(!playerBans.length);
  if(!playerBanView)return;
  const q=el('management-search').value.trim().toLowerCase();
  const rows=playerBans.filter(p=>!q||[p.name,p.id].some(value=>String(value).toLowerCase().includes(q)));
  el('player-ban-list').replaceChildren(banSection('封禁玩家',rows.length,rows.map(p=>h('article',{class:'ban-card'},
    h('div',{class:'ban-card-head'},h('strong',null,p.name),h('span',{class:'tag','data-tone':p.guest?undefined:'blue'},p.guest?'游客':'注册玩家'),banTag(p.expiresAt),
      h('button',{type:'button',class:'ghost',onclick:()=>ask({kind:'PLAYER / 玩家',title:'解封玩家？',detail:`${p.name} 的封禁将解除，可以重新登录。`,
        path:'manage/players/'+p.id,body:{suspended:false},confirm:'解封玩家'})},h('span',null,'解封'))),
    copyChip('UUID',p.id),
    p.email?copyChip('邮箱',p.email):h('small',{class:'muted'},'邮箱未绑定'),
    h('small',{class:'muted'},`${p.games} 场对局 · 创建于 ${formatClock(p.createdAt)}`))),q?'没有匹配的封禁玩家。':'当前没有被封禁的玩家。'));
}
function setPlayerBanView(value){
  playerBanView=value;
  el('player-ban-toggle').setAttribute('aria-pressed',String(value));el('player-ban-label').textContent=value?'返回玩家列表':'封禁名单';
  el('management-filters').hidden=value;el('management-table').hidden=value;el('player-ban-list').hidden=!value;
  if(value)el('management-pager').hidden=true;
  el('page-size').closest('label').hidden=value;
  el('management-search').placeholder=value?'搜索封禁玩家名或 ID':managementViews.players.placeholder;
  if(value){drawPlayerBans();void loadPlayerBans();}else void reloadManagement();
}

async function reloadManagement(){
  clearTimeout(searchTimer);const request=++manageRequest;if(!manageTab||!signed)return;
  if(manageTab==='players')void loadPlayerBans();
  if(playerBanView)return;
  const tab=manageTab,source=manageFilter,library=tab==='aliasLib',synced=library&&source==='synced';
  const view=managementViews[tab],columns=library?(synced?['歌曲 / 曲师','同步别名']:['别名','歌曲','投稿人','操作']):view.columns;
  const table=el('management-table');
  setPressed(el('management-filters'),source);table.dataset.view=library?source:tab;
  el('sync-aliases').hidden=!synced;el('management-pager').hidden=true;
  table.replaceChildren(h('div',{class:'empty'},'正在读取…'));
  try{
    const params=new URLSearchParams({q:el('management-search').value.trim(),filter:library?'':source,page:String(managePage),size:String(manageSize)});
    if(CHAPTER_VIEWS.has(tab)&&manageChapter)params.set('chapter',manageChapter);
    const data=await api('manage/'+(library?'aliases/'+source:tab)+'?'+params);
    if(request!==manageRequest||!signed)return;
    // A deletion or a narrower filter can leave the current page past the end; land on the last page instead.
    if(!data.rows.length&&data.total>0&&managePage>data.pages){managePage=data.pages;return reloadManagement();}
    managePages=data.pages;
    table.replaceChildren(...(data.rows.length?[h('div',{class:'tr th',role:'row'},...columns.map(c=>h('span',{role:'columnheader'},c))),...data.rows.map(collectionRow)]:[h('div',{class:'empty'},'没有匹配的记录')]));
    const first=(managePage-1)*data.size+1,last=first+data.rows.length-1;
    el('management-pager').hidden=!data.total;
    el('page-total').textContent=`共 ${data.total.toLocaleString('zh-CN')} 项 · 显示第 ${first}–${last} 项`;
    el('first-page').disabled=el('prev-page').disabled=managePage<=1;
    el('next-page').disabled=el('last-page').disabled=managePage>=data.pages;
    el('page-input').value=String(managePage);el('page-input').max=String(data.pages);
    el('page-number').textContent=`/ ${data.pages}`;
  }catch(error){if(request===manageRequest&&signed)table.replaceChildren(h('div',{class:'empty',role:'alert'},error.message));}
}
document.addEventListener('DOMContentLoaded',()=>{
  el('player-ban-toggle').onclick=()=>setPlayerBanView(!playerBanView);
  el('management-search').oninput=()=>{if(playerBanView){drawPlayerBans();return;}clearTimeout(searchTimer);manageRequest++;managePage=1;searchTimer=setTimeout(reloadManagement,180);};
  el('management-refresh').onclick=reloadManagement;
  const goTo=target=>{managePage=Math.min(Math.max(1,target),managePages);void reloadManagement();};
  el('prev-page').onclick=()=>goTo(managePage-1);el('next-page').onclick=()=>goTo(managePage+1);
  el('first-page').onclick=()=>goTo(1);el('last-page').onclick=()=>goTo(managePages);
  el('page-jump').onsubmit=e=>{e.preventDefault();const target=Number(el('page-input').value);if(Number.isInteger(target))goTo(target);};
  el('page-size').value=String(manageSize);
  el('page-size').onchange=()=>{manageSize=Number(el('page-size').value);localStorage.setItem('phiguess-admin-page-size',String(manageSize));managePage=1;void reloadManagement();};
  el('management-chapter').onchange=()=>{manageChapter=el('management-chapter').value;managePage=1;void reloadManagement();};
  el('sync-aliases').onclick=()=>ask({kind:'PHI-PLUGIN / 同步别名',title:'同步 Phi-Plugin 别名？',
    detail:'从已配置的 Phi-Plugin 上游校验并同步别名，新对局将使用更新后的曲库。',path:'manage/aliases/sync',body:{},confirm:'立即同步'});
});
