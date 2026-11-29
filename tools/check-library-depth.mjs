import assert from 'node:assert/strict';
import {chromium} from 'file:///C:/Users/16892/.codex/mcp-servers/node_modules/playwright/index.mjs';

const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1600,height:900},reducedMotion:'no-preference'});
  await page.goto('http://127.0.0.1:5174/#/account/aliases');
  await page.locator('.rich-record-top h2').waitFor();
  await page.waitForFunction(()=>!document.querySelector('.song-scene').getAnimations().length);
  const client=await page.context().newCDPSession(page);
  const {root}=await client.send('DOM.getDocument');
  const {nodeId}=await client.send('DOM.querySelector',{nodeId:root.nodeId,selector:'.native-folder-header'});
  async function slope(){
    const {model:{border:q}}=await client.send('DOM.getBoxModel',{nodeId});
    return (q[3]-q[1])/(q[2]-q[0]);
  }
  const idle=await slope();
  assert.ok(Math.abs(idle)>0.04,'Folder starts in perspective');
  await page.evaluate(()=>{
    document.querySelector('.native-back').click();
  });
  await page.waitForFunction(()=>{
    const a=document.querySelector('.song-scene').getAnimations()[0];
    if(!a)return false;
    a.pause();a.currentTime=55;return true;
  });
  const moving=await slope();
  assert.ok(Math.abs(moving)>Math.abs(idle)*0.8,`Folder flattened during swap: slope ${idle} → ${moving}`);
  console.log({idle,moving});
}finally{await browser.close();}
