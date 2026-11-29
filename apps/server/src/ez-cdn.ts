import {randomUUID} from 'node:crypto';
import {access,chmod,copyFile,mkdir,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {configuration} from './config';

const origin='https://cdn.phiguess.cn/assets/';
export const ezCdnEnabled=()=>process.env.PHIGUESS_EZ_CDN==='1';
const webp=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.webp$/;

/** Only publish files already identified as an EZ question image. */
export async function publishEz(key:string){
  if(!ezCdnEnabled()||!webp.test(key))return undefined;
  const config=configuration(),dir=join(config.GENERATED_ASSET_DIR,'ez-cdn'),target=join(dir,key);
  try{await access(target);}catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
    await mkdir(dir,{recursive:true,mode:0o755});
    const temp=join(dir,randomUUID()+'.tmp');
    try{await copyFile(join(config.ASSET_DIR,key),temp);await chmod(temp,0o644);await rename(temp,target);}
    finally{await rm(temp,{force:true});}
  }
  return origin+'ez/'+key;
}

export async function publishEncryptedEz(bytes:Buffer){
  const dir=join(configuration().GENERATED_ASSET_DIR,'ez-preload'),name=randomUUID()+'.bin';
  await mkdir(dir,{recursive:true,mode:0o755});
  await writeFile(join(dir,name),bytes,{flag:'wx',mode:0o644});
  return origin+'ez-preload/'+name;
}
