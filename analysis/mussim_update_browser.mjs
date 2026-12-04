// Real-browser acceptance of base + update imports in the static PWA (Chrome DevTools Protocol).
// Only an agent-owned static server, browser profile and exported files; no production data.
//   node analysis/mussim_update_browser.mjs BASE UPDATE [FOREIGN_UPDATE]
// MUSSIM_REVIEW_APP (default http://127.0.0.1:8791) serves a shell built with
// `export_mussim.py --shell DIR --base-path /`; MUSSIM_REVIEW_CDP (default http://127.0.0.1:9342)
// is a Chrome started with --remote-debugging-port and a throw-away --user-data-dir.
// FOREIGN_UPDATE is an update made for some other base: it must be refused, saved data untouched.
import {mkdirSync,writeFileSync} from 'node:fs';
const [base,update,foreign]=process.argv.slice(2);
if(!base||!update){console.error('usage: node analysis/mussim_update_browser.mjs BASE UPDATE [FOREIGN_UPDATE]');process.exit(2);}
const app=process.env.MUSSIM_REVIEW_APP||'http://127.0.0.1:8791',cdp=process.env.MUSSIM_REVIEW_CDP||'http://127.0.0.1:9342';
const dir='/private/tmp/mussim-update-browser-'+Date.now();mkdirSync(dir);
const target=await(await fetch(cdp+'/json/new?'+encodeURIComponent(app+'/'),{method:'PUT'})).json(),ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
let seq=0,checks=0;const pending=new Map(),exceptions=[];
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(m.error):p.resolve(m.result);}};
const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
const ev=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails).slice(0,600));return r.result.value;};
const assert=(ok,message)=>{checks++;if(!ok)throw Error('FAILED: '+message);};
const wait=async(expression,seconds=120)=>{
 for(let i=0;i<seconds*5;i++){
  if(await ev(expression).catch(()=>false))return;
  await new Promise(r=>setTimeout(r,200));
 }
 throw new Error('Timed out: '+expression+' | status: '+await ev(`document.querySelector('#mussim-data-status')?.textContent`));
};
const status=()=>ev(`document.querySelector('#mussim-data-status')?.textContent`);
async function choose(path){const document=await call('DOM.getDocument'),node=await call('DOM.querySelector',{nodeId:document.root.nodeId,selector:'#mussim-file'});await call('DOM.setFileInputFiles',{nodeId:node.nodeId,files:[path]});}
const snapshot=date=>ev(`(async()=>{const r=await fetch('/api/snapshot?date=${date}');return r.ok?(await r.json()).source?.date:'HTTP '+r.status;})()`);
// The saved generation's summary (what the importer wrote), read from the page's own IndexedDB.
const meta=()=>ev(`new Promise((resolve,reject)=>{const r=indexedDB.open('mussim-data-v1');r.onsuccess=()=>{const s=r.result.transaction('meta').objectStore('meta'),a=s.get('active');a.onsuccess=()=>{const i=s.get(a.result);i.onsuccess=()=>{r.result.close();resolve(i.result?{kind:i.result.kind,base:i.result.base,created:i.result.created,latest:i.result.latest,dates:(i.result.snapshots||[]).length}:null);};};};r.onerror=()=>reject(r.error);})`);
const waitFor=async(test,seconds,what)=>{
 for(let i=0;i<seconds*5;i++){
  if(await test())return;
  await new Promise(r=>setTimeout(r,200));
 }
 throw new Error('Timed out: '+what+' | status: '+await status());
};
try{
 await call('Page.enable');await call('Runtime.enable');await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 // 1. nothing saved: the panel says which file to import first
 await wait(`document.querySelector('#mussim-import')?.disabled===false`,60);
 assert(/Import MusSim\.mussim\.gz/.test(await status()),'an empty device is told to import the full file first: '+await status());
 // 2. an update cannot be the first import
 await choose(update);
 await wait(`!document.querySelector('#mussim-import-error')?.hidden`,60);
 assert(/different data file/.test(await ev(`document.querySelector('#mussim-import-error').textContent`)),'an update on an empty device is refused');
 // 3. the base, then the update
 await choose(base);
 await wait(`/Saved through snapshot/.test(document.querySelector('#mussim-data-status')?.textContent||'')`,600);
 const first=await status(),baseLatest=/snapshot (\d{4}-\d{2}-\d{2})/.exec(first)[1],baseMeta=await meta();
 console.log('after base:',first);
 await wait(`document.querySelector('#mussim-import')?.disabled===false`,30);
 await choose(update);
 // A rerun can replace recent dates without moving the latest one, so wait for the saved generation to change.
 await waitFor(async()=>{const now=await meta().catch(()=>null);return now&&now.created!==baseMeta.created;},600,'the update to be saved');
 await wait(`/Saved through snapshot/.test(document.querySelector('#mussim-data-status')?.textContent||'')`,120);
 const second=await status(),latest=/snapshot (\d{4}-\d{2}-\d{2})/.exec(second)[1],merged=await meta();
 console.log('after update:',second);
 assert(merged.kind==='update'&&merged.base===baseMeta.created,'the saved data is the update merged over the base: '+JSON.stringify(merged));
 assert(latest>=baseLatest&&merged.dates>=baseMeta.dates,'the update never loses dates or moves the latest date back: '+baseLatest+' → '+latest);
 assert(await snapshot(latest)===latest,'the new date is served from the merged data');
 assert(await snapshot(baseLatest)===baseLatest,'dates from the base are still served');
 // 4. the merged data is the same after a cold reload
 await ev('window.__before_reload=true');await call('Page.reload');
 await wait(`!window.__before_reload&&/Saved through snapshot/.test(document.querySelector('#mussim-data-status')?.textContent||'')`,120);
 assert((await status()).includes(latest),'the merged data survives a reload');
 // 5. an update for another base is refused and nothing changes
 if(foreign){
  await wait(`document.querySelector('#mussim-import')?.disabled===false`,30);
  await choose(foreign);
  await wait(`!document.querySelector('#mussim-import-error')?.hidden`,120);
  const message=await ev(`document.querySelector('#mussim-import-error').textContent`);
  assert(/different data file|older/.test(message),'a foreign update is refused: '+message);
  assert((await status()).includes('Import failed')||(await status()).includes(latest),'the status reports the failure or the old data');
  assert(await snapshot(latest)===latest,'saved data is untouched after a refused update');
 }
 const image=await call('Page.captureScreenshot',{format:'png'});writeFileSync(dir+'/after-update-390.png',Buffer.from(image.data,'base64'));
 assert(!exceptions.length,'no page exceptions: '+JSON.stringify(exceptions).slice(0,300));
 console.log(JSON.stringify({checks,baseLatest,latest,screenshot:dir+'/after-update-390.png'}));
}finally{ws.close();await fetch(cdp+'/json/close/'+target.id).catch(()=>{});}
process.exit(0);
