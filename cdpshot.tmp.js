const WebSocket=require('ws');
const fs=require('fs');
(async()=>{
const list=await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page=list.find(t=>t.type==='page');
const ws=new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map();
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}))});
ws.on('message',d=>{const m=JSON.parse(d);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}});
await new Promise(r=>ws.on('open',r));
const tok=process.env.TOK, usr=process.env.USR;
await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
async function shot(file,url,theme,waitMs){
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await send('Runtime.evaluate',{expression:"localStorage.setItem('wa_token','"+tok+"');localStorage.setItem('wa_user',JSON.stringify("+usr+"));localStorage.setItem('wa_theme','"+theme+"');location.href='"+url+"'"});
  await new Promise(r=>setTimeout(r,waitMs||4000));
  const r=await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(file, Buffer.from(r.result.data,'base64'));
  console.log('saved',file);
}
await shot('C:/Users/restu/AppData/Local/Temp/opencode/m-dash-cdp.png','/dashboard','dark',5000);
await shot('C:/Users/restu/AppData/Local/Temp/opencode/m-contacts-cdp.png','/contacts','light',5000);
ws.close();
})();
