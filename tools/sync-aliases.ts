import { createHash,randomUUID } from 'node:crypto';
import { readFile,writeFile,mkdir,rename,rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as tls from 'node:tls';
import { Db } from '../apps/server/src/db';
import {configuration} from '../apps/server/src/config';
import {mergedAliases,parseAliasMap,type AliasSong} from './alias-data';

export interface AliasSnapshot {raw:string;commit:string;sourceUpdatedAt:string}
interface ApplyOptions {snapshotRoot?:string;stateRoot?:string;localOverridesPath?:string;dryRun?:boolean}
interface RefreshOptions extends ApplyOptions {fetcher?:typeof fetch;metadata?:AliasSong[];baselineRaw?:string}
const sourceRepository='https://github.com/Catrong/phi-plugin',fileBudget=2_000_000;
async function optionalFile(path:string){
  try{return await readFile(path,'utf8');}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}
}
async function atomicWrite(path:string,value:string){
  const temporary=path+'.'+randomUUID()+'.tmp';
  try{await writeFile(temporary,value,{mode:0o600});await rename(temporary,path);}
  finally{await rm(temporary,{force:true});}
}
export async function applyAliasSnapshot(db:Db,snapshot:AliasSnapshot,metadata?:AliasSong[],options:ApplyOptions={}) {
  if(!/^[a-f0-9]{40}$/.test(snapshot.commit)||!Number.isFinite(Date.parse(snapshot.sourceUpdatedAt)))throw new Error('Invalid alias source identity');
  if(Buffer.byteLength(snapshot.raw)>fileBudget)throw new Error('Alias file exceeds budget');
  const aliasMap=parseAliasMap(snapshot.raw);
  if(!Object.values(aliasMap).some(values=>values.some(value=>value.trim())))throw new Error('Empty alias source');
  const songs=metadata??JSON.parse(await readFile('data/catalog/songs.json','utf8')) as AliasSong[];
  const overrides=JSON.parse(await optionalFile(options.localOverridesPath??'data/catalog/aliases.local.json')??'{}') as Record<string,string[]>;
  // Validate every merged row before starting a write, including local overrides.
  const plan=songs.map(song=>({id:song.songId,aliases:mergedAliases(song,aliasMap,overrides)}));
  const inputSha256=createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  const identity={repository:sourceRepository,commit:snapshot.commit,sha256:createHash('sha256').update(snapshot.raw).digest('hex'),inputSha256,sourceUpdatedAt:new Date(snapshot.sourceUpdatedAt).toISOString()};
  const stateRoot=resolve(options.stateRoot??resolve(configuration().GENERATED_ASSET_DIR,'../library'));
  const statePath=resolve(stateRoot,'aliases-state.json');
  let previousState:string|undefined,published=false;
  try{return await db.transaction(async sql=>{
    await sql.query('SELECT pg_advisory_xact_lock(71830422)');
    const rows=(await sql.query<{id:string;aliases:string[]}>('SELECT id,aliases FROM songs WHERE id=ANY($1::uuid[]) FOR UPDATE',[plan.map(row=>row.id)])).rows;
    const existing=new Map(rows.map(row=>[row.id,row.aliases]));
    const matched=plan.filter(row=>existing.has(row.id));
    if(!matched.length)throw new Error('Alias source does not match any imported songs');
    const changes=matched.filter(row=>JSON.stringify(row.aliases)!==JSON.stringify(existing.get(row.id)));
    const counts={updated:matched.length,changed:changes.length,aliasCount:matched.reduce((sum,row)=>sum+row.aliases.length,0)};
    if(options.dryRun)return {...identity,...counts,dryRun:true,unchanged:!changes.length};
    previousState=await optionalFile(statePath);
    const previous=previousState?JSON.parse(previousState):null;
    if(!changes.length&&previous?.commit===identity.commit&&previous?.inputSha256===inputSha256)return {...previous,...counts,unchanged:true};
    const result={...identity,...counts,at:new Date().toISOString(),unchanged:false};
    const directory=resolve(options.snapshotRoot??resolve(stateRoot,'snapshots'),snapshot.commit);
    await mkdir(directory,{recursive:true});await mkdir(stateRoot,{recursive:true});
    await atomicWrite(resolve(directory,'nicklist.yaml'),snapshot.raw);
    for(const row of changes)await sql.query('UPDATE songs SET aliases=$2 WHERE id=$1',[row.id,JSON.stringify(row.aliases)]);
    await atomicWrite(resolve(directory,'sync.json'),JSON.stringify(result,null,2));
    // A file failure rolls back all rows; a commit failure restores the old pointer.
    await atomicWrite(statePath,JSON.stringify(result,null,2));published=true;
    return result;
  });}catch(error){
    if(published){
      try{if(previousState===undefined)await rm(statePath,{force:true});else await atomicWrite(statePath,previousState);}
      catch(restoreError){throw new AggregateError([error,restoreError],'Alias update and state recovery failed');}
    }
    throw error;
  }
}

export async function refreshAliases(db:Db,options:RefreshOptions={}) {
  const ca=tls as typeof tls & {getCACertificates?:(kind:string)=>string[];setDefaultCACertificates?:(values:string[])=>void};
  if(ca.getCACertificates&&ca.setDefaultCACertificates)ca.setDefaultCACertificates([...tls.rootCertificates,...ca.getCACertificates('system')]);
  const api='https://api.github.com/repos/Catrong/phi-plugin',fetcher=options.fetcher??fetch;
  async function request(url:string){const r=await fetcher(url,{signal:AbortSignal.timeout(20_000),headers:{'User-Agent':'Phiguess-catalog-sync','Accept':'application/vnd.github+json'}});if(!r.ok)throw new Error('Upstream returned '+r.status);return r;}
  const repo=await (await request(api)).json() as {default_branch:string};
  if(typeof repo.default_branch!=='string'||!repo.default_branch)throw new Error('Invalid upstream branch');
  const commits=await (await request(api+'/commits?sha='+encodeURIComponent(repo.default_branch)+'&path=resources%2Finfo%2Fnicklist.yaml&per_page=1')).json() as {sha:string;commit:{committer:{date:string}}}[];
  const commit=commits[0];if(!commit)throw new Error('No alias source revision');
  if(!/^[0-9a-f]{40}$/.test(commit.sha)||!Number.isFinite(Date.parse(commit.commit?.committer?.date)))throw new Error('Invalid upstream revision');
  // Keep the entire download on api.github.com; raw.githubusercontent.com can be unreachable.
  const file=await (await request(api+'/contents/resources/info/nicklist.yaml?ref='+commit.sha)).json() as {encoding:string;content:string;size:number;sha:string};
  if(file.encoding!=='base64'||typeof file.content!=='string'||!Number.isInteger(file.size)||file.size<1||file.size>fileBudget||file.content.length>fileBudget*2)throw new Error('Invalid upstream alias file');
  const bytes=Buffer.from(file.content,'base64');
  if(bytes.length!==file.size||createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==file.sha)throw new Error('Alias source checksum mismatch');
  const raw=bytes.toString('utf8'),map=parseAliasMap(raw),songs=options.metadata??JSON.parse(await readFile('data/catalog/songs.json','utf8')) as AliasSong[];
  const stateRoot=resolve(options.stateRoot??resolve(configuration().GENERATED_ASSET_DIR,'../library'));
  const previous=JSON.parse(await optionalFile(resolve(stateRoot,'aliases-state.json'))??'null');
  if(previous?.sourceUpdatedAt&&Date.parse(previous.sourceUpdatedAt)>Date.parse(commit.commit.committer.date))throw new Error('Upstream revision is older than the installed snapshot');
  const baseline=options.baselineRaw??(previous?.commit&&/^[0-9a-f]{40}$/.test(previous.commit)?await optionalFile(resolve(options.snapshotRoot??resolve(stateRoot,'snapshots'),previous.commit,'nicklist.yaml')):undefined)??await readFile('data/providers/phi-plugin/nicklist.yaml','utf8');
  const oldMap=parseAliasMap(baseline);
  const aliases=(value:Record<string,string[]>)=>Object.values(value).reduce((sum,row)=>sum+row.length,0);
  if(Object.keys(map).length<Object.keys(oldMap).length/2||aliases(map)<aliases(oldMap)/2||songs.filter(song=>map[song.providerId]||map[song.title]).length<songs.length/2)throw new Error('Upstream alias source unexpectedly shrank; keeping installed aliases');
  return applyAliasSnapshot(db,{raw,commit:commit.sha,sourceUpdatedAt:commit.commit.committer.date},songs,options);
}
if(require.main===module){
  const db=new Db(),options={dryRun:process.argv.includes('--dry-run')};
  const work=process.argv.includes('--offline')?Promise.all([readFile('data/providers/phi-plugin/nicklist.yaml','utf8'),readFile('data/providers/phi-plugin/aliases-provenance.json','utf8')]).then(([raw,meta])=>{const source=JSON.parse(meta);if(createHash('sha256').update(raw).digest('hex')!==source.sha256)throw new Error('Pinned alias snapshot checksum mismatch');return applyAliasSnapshot(db,{raw,commit:source.commit,sourceUpdatedAt:source.sourceUpdatedAt},undefined,options);}):refreshAliases(db,options);
  void work.then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>db.close());
}
