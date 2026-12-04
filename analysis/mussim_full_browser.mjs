// Real-browser acceptance of importing the one complete file night after night (static PWA, Chrome DevTools Protocol).
// Only an agent-owned static server, browser profile and exported files; no production data.
//   node analysis/mussim_full_browser.mjs FIRST SECOND
// FIRST and SECOND are two complete MusSim.mussim.gz exports, SECOND the later one (e.g. consecutive nights).
// MUSSIM_REVIEW_APP (default http://127.0.0.1:8791) serves a shell built with
// `export_mussim.py --shell DIR --base-path /`; MUSSIM_REVIEW_CDP (default http://127.0.0.1:9342)
// is a Chrome started with --remote-debugging-port and a throw-away --user-data-dir.
import {mkdirSync,writeFileSync} from 'node:fs';
const [first,second]=process.argv.slice(2);
if(!first||!second){console.error('usage: node analysis/mussim_full_browser.mjs FIRST SECOND');process.exit(2);}
const app=process.env.MUSSIM_REVIEW_APP||'http://127.0.0.1:8791',cdp=process.env.MUSSIM_REVIEW_CDP||'http://127.0.0.1:9342';
const dir='/private/tmp/mussim-full-browser-'+Date.now();mkdirSync(dir);
const target=await(await fetch(cdp+'/json/new?'+encodeURIComponent(app+'/'),{method:'PUT'})).json(),ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
let seq=0,checks=0;const pending=new Map(),exceptions=[];
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(m.error):p.resolve(m.result);}};
const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
const ev=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails).slice(0,600));return r.result.value;};
const assert=(ok,message)=>{checks++;if(!ok)throw Error('FAILED: '+message);};
const status=()=>ev(`document.querySelector('#mussim-data-status')?.textContent`);
const waitFor=async(test,seconds,what)=>{
 for(let i=0;i<seconds*5;i++){
  if(await test().catch(()=>false))return;
  await new Promise(r=>setTimeout(r,200));
 }
 throw new Error('Timed out: '+what+' | status: '+await status());
};
async function choose(path){const document=await call('DOM.getDocument'),node=await call('DOM.querySelector',{nodeId:document.root.nodeId,selector:'#mussim-file'});await call('DOM.setFileInputFiles',{nodeId:node.nodeId,files:[path]});}
const snapshot=date=>ev(`(async()=>{const r=await fetch('/api/snapshot?date=${date}');return r.ok?(await r.json()).source?.date:'HTTP '+r.status;})()`);
// The saved generation's summary (what the importer wrote), read from the page's own IndexedDB.
const meta=()=>ev(`new Promise((resolve,reject)=>{const r=indexedDB.open('mussim-data-v1');r.onsuccess=()=>{const s=r.result.transaction('meta').objectStore('meta'),a=s.get('active');a.onsuccess=()=>{const i=s.get(a.result);i.onsuccess=()=>{r.result.close();const v=i.result;resolve(v?{kind:v.kind||'full',created:v.created,latest:v.latest,dates:(v.snapshots||[]).length,count:v.count,added:v.added,reused:v.reused}:null);};};};r.onerror=()=>reject(r.error);})`);
const saved=()=>ev(`/Saved through snapshot/.test(document.querySelector('#mussim-data-status')?.textContent||'')`);
const idle=()=>ev(`document.querySelector('#mussim-import')?.disabled===false`);
const latestOf=text=>/snapshot (\d{4}-\d{2}-\d{2})/.exec(text)[1];
try{
 await call('Page.enable');await call('Runtime.enable');await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 // 1. nothing saved: the panel names the one file to import
 await waitFor(idle,60,'the empty device to be ready');
 const empty=await status();
 assert(/Import MusSim\.mussim\.gz/.test(empty)&&!/update/i.test(empty),'an empty device is told to import MusSim.mussim.gz and nothing else: '+empty);
 // 2. the first night's file
 let started=Date.now();
 await choose(first);
 await waitFor(saved,900,'the first file to be saved');
 const firstSeconds=(Date.now()-started)/1000,firstStatus=await status(),firstMeta=await meta(),firstLatest=latestOf(firstStatus);
 console.log(`after first file (${firstSeconds.toFixed(0)}s):`,firstStatus,JSON.stringify(firstMeta));
 assert(firstMeta.kind==='full'&&firstMeta.dates>0,'the first file is saved as a complete data set: '+JSON.stringify(firstMeta));
 // 3. the next night's file, imported the same way: it replaces the data and reuses what is already stored
 await waitFor(idle,30,'the importer to be ready again');
 started=Date.now();
 await choose(second);
 await waitFor(async()=>{const now=await meta();return now&&now.created!==firstMeta.created;},900,'the second file to be saved');
 await waitFor(saved,120,'the status to show the second file');
 const secondSeconds=(Date.now()-started)/1000,secondStatus=await status(),secondMeta=await meta(),latest=latestOf(secondStatus);
 console.log(`after second file (${secondSeconds.toFixed(0)}s):`,secondStatus,JSON.stringify(secondMeta));
 assert(secondMeta.kind==='full','the second file is saved as a complete data set, not merged: '+JSON.stringify(secondMeta));
 assert(latest>=firstLatest&&secondMeta.dates>=1,'the later file never moves the latest date back: '+firstLatest+' → '+latest);
 assert(secondMeta.reused>0&&secondMeta.reused>secondMeta.added,'records already stored are reused, not stored again: '+JSON.stringify({added:secondMeta.added,reused:secondMeta.reused}));
 assert(await snapshot(latest)===latest,'the newest date is served from the saved data');
 assert(await snapshot(firstLatest)===firstLatest,'the first file\'s newest date is still served');
 // 4. the saved data is the same after a cold reload
 await ev('window.__before_reload=true');await call('Page.reload');
 await waitFor(()=>ev(`!window.__before_reload&&/Saved through snapshot/.test(document.querySelector('#mussim-data-status')?.textContent||'')`),120,'the page to reload');
 assert((await status()).includes(latest),'the saved data survives a reload');
 const image=await call('Page.captureScreenshot',{format:'png'});writeFileSync(dir+'/after-second-390.png',Buffer.from(image.data,'base64'));
 assert(!exceptions.length,'no page exceptions: '+JSON.stringify(exceptions).slice(0,300));
 console.log(JSON.stringify({checks,firstLatest,latest,firstSeconds,secondSeconds,added:secondMeta.added,reused:secondMeta.reused,screenshot:dir+'/after-second-390.png'}));
}finally{ws.close();await fetch(cdp+'/json/close/'+target.id).catch(()=>{});}
process.exit(0);
