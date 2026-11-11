import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

// Filing text belongs only in ignored deployment configuration, never in source.
const filing=/[\u4e00-\u9fff]ICP备[0-9]{6,}号(?:-[0-9]+)?/u;
const tracked=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
const rejected=[];
for(const path of tracked){
 const raw=readFileSync(path,'utf8');
 const decoded=raw.replace(/\\u([0-9a-f]{4})/gi,(_,value)=>String.fromCharCode(parseInt(value,16)));
 if(filing.test(decoded)||/(?:^|\/)\.env\..*\.local$/.test(path))rejected.push(path);
}
if(rejected.length){console.error('Deployment-only filing data found in tracked files:\n'+rejected.join('\n'));process.exit(1);}
console.log('Deployment privacy audit passed; no filing number or local environment file is tracked.');
