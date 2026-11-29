import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {z} from 'zod';

const previewKey=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.webp$/;
const config=z.object({
  signingKey:z.string().regex(/^[a-zA-Z0-9]{16,128}$/),
  keys:z.array(z.string().regex(previewKey)),
});

async function load(file:string){
  const {signingKey,keys}=config.parse(JSON.parse(await readFile(file,'utf8')));
  return {signingKey,keys:new Set(keys)};
}

let cached:{file:string;settings:ReturnType<typeof load>}|undefined;

export async function originalCdnUrl(key:string){
  const file=process.env.PHIGUESS_ORIGINAL_CDN_FILE;
  if(!file||!previewKey.test(key))return undefined;
  if(cached?.file!==file)cached={file,settings:load(file)};
  const {signingKey,keys}=await cached.settings;
  if(!keys.has(key))return undefined;
  const path='/original/'+key;
  const issued=Math.floor(Date.now()/1000);
  const signature=createHash('md5').update(`${path}-${issued}-0-0-${signingKey}`).digest('hex');
  return `https://originals.phiguess.cn${path}?auth_key=${issued}-0-0-${signature}`;
}
