import {Converter} from 'opencc-js';

const han=/\p{Script=Han}/u;
const simplify=Converter({from:'t',to:'cn'});

export function toSimplifiedChinese(text:string):string {
 return han.test(text)?simplify(text):text;
}
