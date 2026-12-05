const WebSocket=require('ws');
(async()=>{
const list=await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page=list.find(t=>t.type==='page');
const ws=new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map();
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}))});
ws.on('message',d=>{const m=JSON.parse(d);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}});
await new Promise(r=>ws.on('open',r));
const tok=process.env.TOK; const usr=process.env.USR;
await send('Runtime.evaluate',{expression:"localStorage.setItem('wa_token','"+tok+"');localStorage.setItem('wa_user',JSON.stringify("+usr+"));localStorage.setItem('wa_theme','light');location.href='/dashboard'"});
await new Promise(r=>setTimeout(r,5000));
const r=await send('Runtime.evaluate',{expression:"(()=>{const b=document.querySelector('.topbar-theme'); if(!b) return 'no button'; const cs=getComputedStyle(b); const rect=b.getBoundingClientRect(); return JSON.stringify({display:cs.display,w:rect.width,h:rect.height,left:rect.left,right:rect.right,opacity:cs.opacity,vis:cs.visibility,innerW:innerWidth})})()",returnByValue:true});
console.log(r.result.result.value);
ws.close();
})();
