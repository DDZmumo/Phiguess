import {Converter} from 'opencc-js';
import YAML from 'yaml';
import {toSimplifiedChinese} from '../packages/game-core/src/simplified-chinese';

const toTraditional=Converter({from:'cn',to:'t'});
const toTaiwan=Converter({from:'t',to:'tw'});
const toHongKong=Converter({from:'t',to:'hk'});
const han=/\p{Script=Han}/u;

export function expandChineseAliases(title:string,aliases:readonly string[]):string[]{
 const expanded=[...aliases];
 const known=new Set([title,...aliases]);
 for(const name of [title,...aliases]){
  if(!han.test(name))continue;
  const simplified=toSimplifiedChinese(name);
  const traditional=toTraditional(simplified);
  for(const variant of [simplified,traditional,toTaiwan(traditional),toHongKong(traditional)]){
   if(variant.length>200||known.has(variant))continue;
   known.add(variant);
   expanded.push(variant);
  }
 }
 return expanded;
}

export interface AliasSong {songId:string;providerId:string;title:string;sourceTitles?:string[]}
export function parseAliasMap(raw:string):Record<string,string[]>{
 // Failsafe preserves numeric nicknames such as the literal alias "7".
 const parsed=YAML.parse(raw,{schema:'failsafe'}) as unknown;
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('Invalid alias map');
 const result:Record<string,string[]>=Object.create(null);
 for(const [key,value] of Object.entries(parsed)){
  if(!Array.isArray(value)||value.some(alias=>typeof alias!=='string'))throw new Error(`Invalid aliases for ${key}`);
  result[key]=value as string[];
 }
 return result;
}
export function mergedAliases(song:AliasSong,map:Record<string,string[]>,overrides:Record<string,string[]>) {
 const local=overrides[song.providerId]??[];if(!Array.isArray(local)||local.some(alias=>typeof alias!=='string'))throw new Error('Invalid local alias overrides');
 const aliases=[...new Set([song.title,...song.sourceTitles??[],...map[song.providerId]??map[song.title]??[],...local].map(alias=>alias.trim()).filter(alias=>alias&&alias.length<=200))];
 return expandChineseAliases(song.title.trim(),aliases);
}
