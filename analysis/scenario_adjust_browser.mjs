// Review picks, points adjustments, combined outcomes and preserved laptop controls in one browser session.
// Usage: node analysis/scenario_adjust_browser.mjs [CDP URL] [review URL] [snapshot date]   (defaults 9231 / 8766)
// Works against the Python dashboard (laptop mode) and against a static shell with an imported bundle (installed-app mode): pass the
// snapshot date for a static host, which has no /api/meta.
// Read-only: no experiment is run, nothing is published. Screenshots go to a unique /private/tmp directory.
import {writeFileSync,mkdirSync} from 'node:fs';
const [cdp='http://127.0.0.1:9231',app='http://127.0.0.1:8766',pinned]=process.argv.slice(2),dir='/private/tmp/football-scenario-adjust-'+Date.now();mkdirSync(dir);
const target=await(await fetch(cdp+'/json/new?'+encodeURIComponent(app),{method:'PUT'})).json(),ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
let seq=0,checks=0;const pending=new Map(),exceptions=[],observations=[],consoleErrors=[],loadErrors=[];
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails);if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')consoleErrors.push(m.params.args.map(a=>a.value??a.description).join(' ').slice(0,200));if(m.method==='Log.entryAdded'&&m.params.entry.level==='error')loadErrors.push((m.params.entry.text+' '+(m.params.entry.url||'')).slice(0,200));if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(m.error):p.resolve(m.result);}};
const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
const ev=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails).slice(0,600));return r.result.value;};
const wait=async(expression,seconds=40)=>{for(let i=0;i<seconds*5;i++){if(await ev(expression))return;await new Promise(r=>setTimeout(r,200));}throw Error('Timed out '+expression);};
const assert=(ok,message)=>{checks++;if(!ok)throw Error(message);};
const key=async(name,code)=>{for(const type of ['rawKeyDown','keyUp'])await call('Input.dispatchKeyEvent',{type,key:name,code:name,windowsVirtualKeyCode:code});};
const viewport=async(width,theme)=>{await call('Emulation.setDeviceMetricsOverride',{width,height:1100,deviceScaleFactor:1,mobile:false});await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});await ev(`document.documentElement.dataset.theme='${theme}'`);};
const reload=async ready=>{await ev('window.__old=1');await call('Page.reload');await wait(`window.__old===undefined&&typeof RESULT!=='undefined'&&Boolean(RESULT&&RESULT.leagues)&&(${ready})`);};
const open=async(extra='')=>{const date=pinned||(await(await fetch(app+'/api/meta')).json()).snapshots.at(-1).date;await call('Page.navigate',{url:app+'/#'+new URLSearchParams({section:'races',tab:'English Premier League',view:'scenarios',date})+extra});await wait(`Boolean(document.querySelector('#ri-games button')&&RESULT?.source?.date==='${date}')`);return date;};
// Engine truth computed in the page from the stored block (the module's own pure function), compared with what is drawn.
const truth=adj=>ev(`(async()=>{const m=await import('./assets/scenario-run-in.mjs'),block=RESULT.leagues.find(l=>l.competition===TAB),games=m.schedule(block,GW.leagues[TAB]);
 const state=JSON.parse(new URLSearchParams(location.hash.slice(1)).get('runin'));
 const picks=new Map(games.filter(g=>'HDA'.includes(state.picks[g.id])).map(g=>[g.id,'HDA'.indexOf(state.picks[g.id])]));
 const r=m.finishSampler(block,games)(picks,new Map(${JSON.stringify(adj)}.map(({team,points})=>[team,points])));return {rows:r.rows.map(x=>({team:x.team,title:x.title.scenario,top4:x.top4.scenario,releg:x.releg.scenario,pts:x.points.scenario,pos:x.position.scenario,dist:x.dist.scenario,base:x.dist.baseline})),spots:r.uclSpots};})()`);
// Table cells and chart bars must show exactly what the engine computed.
const compare=async(adj,focus)=>{
 const t=await truth(adj),shown=await ev(`(()=>({rows:[...document.querySelectorAll('.sc-table tbody tr')].map(r=>({team:r.querySelector('.sc-team').getAttribute('aria-label').split('.')[0].split(',')[0],cells:[...r.querySelectorAll('td')].slice(1).map(td=>td.querySelector('.sc-val').textContent)})),
  bars:[...document.querySelectorAll('.sc-slot .sc-b1')].map(b=>parseFloat(b.style.height)),base:[...document.querySelectorAll('.sc-slot .sc-b0')].map(b=>parseFloat(b.style.height)),top:parseFloat([...document.querySelectorAll('.sc-ylab span')].pop().textContent),focus:document.querySelector('#ri-club').value,tiles:[...document.querySelectorAll('#sc-adjust .sc-tile .sc-v')].map(x=>x.textContent)}))()`);
 const pct=v=>(Number((v*100).toFixed(1)).toFixed(1))+'%',fx=(v,d)=>Number(v.toFixed(d)).toFixed(d),bad=[];
 for(const r of t.rows){const row=shown.rows.find(x=>x.team===r.team);if(!row){bad.push('missing '+r.team);continue;}
  const want=[fx(r.pts,1),fx(r.pos,1),pct(r.title),pct(r.top4)];
  if(want.some((v,i)=>row.cells[i]!==v))bad.push(r.team+' '+row.cells.slice(0,4)+' != '+want);
  if(row.cells.at(-1)!==pct(r.releg))bad.push(r.team+' relegation '+row.cells.at(-1)+' != '+pct(r.releg));}
 const f=t.rows.find(x=>x.team===focus);if(shown.focus!==focus)bad.push('focus '+shown.focus);
 f.dist.forEach((v,i)=>{if(Math.abs(shown.bars[i]/100*shown.top-v*100)>.02)bad.push('scenario bar '+i);if(Math.abs(shown.base[i]/100*shown.top-f.base[i]*100)>.02)bad.push('stored bar '+i);});
 if(shown.tiles[0]!==pct(f.title)||shown.tiles[1]!==pct(f.top4))bad.push('tiles '+shown.tiles);
 const titleSum=t.rows.reduce((a,r)=>a+r.title,0);if(Math.abs(titleSum-1)>.01)bad.push('title sum '+titleSum);
 return bad;
};
try{
 await call('Page.enable');await call('Runtime.enable');await call('Log.enable');await viewport(1440,'light');
 const date=await open();const historyBefore=await ev('history.length');
 // The run-in is primary. Picks change both clubs, survive Back and reload, and need no server.
 const empty=await ev(`document.querySelector('#ri-impact').innerText`);
 assert(await ev(`!document.querySelector('#ri-extra')?.open && document.querySelector('#ri-editor').hidden && !document.querySelector('[data-game][aria-pressed=true]')`),'the default run-in should be neutral');
 const action=async selector=>ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
 await action('[data-game][data-result="1"]');
 assert(await ev(`document.querySelectorAll('[data-game][aria-pressed=true]').length===1&&document.querySelectorAll('#ri-table tr').length===20&&document.querySelector('#ri-count').textContent==='2 clubs affected'`),'both clubs must get the same draw');
 await action('[data-game][data-result="2"]');
 assert(await ev(`document.querySelectorAll('[data-game][aria-pressed=true]').length===1&&document.activeElement.dataset.result==='2'`),'replacement pick or focus lost');
 await action('#ri-undo');assert(await ev(`document.querySelector('[data-game][aria-pressed=true]').dataset.result==='1'`),'undo must restore the draw');
 await action('#ri-clear');assert(await ev(`document.querySelector('#ri-impact').innerText`)===empty,'clear must match base exactly');
 await action('#ri-wins');
 assert(await ev(`document.querySelectorAll('[data-game][aria-pressed=true]').length===3&&document.querySelector('#ri-table tr').cells.length===6`),'three-win shortcut');
 const impact=await ev(`document.querySelector('#ri-impact').innerText`);
 const pin=await ev(`new URLSearchParams(location.hash.slice(1)).get('pr')`);
 if(pinned)await call('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
 await reload(`!!document.querySelector('#ri-games button')`);
 assert(await ev(`document.querySelector('#ri-impact').innerText`)===impact&&await ev(`new URLSearchParams(location.hash.slice(1)).get('pr')`)===pin,'picks or revision lost on reload');

 const state=()=>ev(`JSON.parse(new URLSearchParams(location.hash.slice(1)).get('runin'))`);
 const choose=async(id,team)=>ev(`(()=>{const el=document.querySelector(${JSON.stringify(id)});el.value=${JSON.stringify(team)};el.dispatchEvent(new Event('change'))})()`);
 const [a,b]=await ev(`[document.querySelector('#ri-club').value,document.querySelector('#ri-rival').value]`);
 const metric=k=>ev(`document.querySelector('[data-metric="'+${JSON.stringify(k)}+'"]').innerText`);
 const mean=Number(await metric('expected')),ahead=parseFloat(await metric('ahead'));
 await action('#ri-adjust');await action('[data-sc-key="d10"]');
 assert(Math.abs(Number(await metric('expected'))-mean+10)<.001,'a ten-point penalty must apply exactly once');
 assert(parseFloat(await metric('ahead'))<ahead,'deduction against picked results should lower the lead chance');
 assert(await ev(`document.querySelectorAll('.sc-applied li').length===1 && document.querySelectorAll('[aria-pressed=true][data-game]').length===3`),'deduction lost picks');
 await action('#ri-chances');
 assert((await compare([{team:a,points:-10}],a)).length===0,'combined probabilities or finishing bars disagree');
 await action('#ri-undo');
 assert(await ev(`document.querySelector('#ri-impact').innerText`)===impact,'undo should leave all three wins');
 assert((await compare([],a)).length===0,'picks-only finish estimates differ');
 await ev(`document.querySelector('[data-sc-key="d6"]').focus();document.querySelector('[data-sc-key="d6"]').click()`);
 assert(await ev(`document.activeElement.dataset.scKey==='d6'&&document.querySelector('[data-sc-key="d6"]').getAttribute('aria-pressed')==='true'&&document.querySelector('#sc-points').value==='6'`),'preset or focus missing');
 await choose('#sc-club',b);await choose('#sc-kind','1');
 await ev(`document.querySelector('#sc-points').value='3';document.querySelector('#ri-apply').click()`);
 assert(await ev(`document.querySelectorAll('.sc-applied li').length===2`),'two adjustments expected');
 assert((await compare([{team:a,points:-6},{team:b,points:3}],a)).length===0,'two-club render differs from the engine');
 const combined=await ev(`document.querySelector('#ri-impact').innerText`);
 const route=await state();
 assert(route.adjustments.length===2&&route.editor===b&&route.picks.replaceAll('-','').length===3,'combined state not saved');
 await action('#ri-clear-picks');
 assert(!(await state()).picks && (await state()).adjustments.length===2,'clear picks discarded points changes');
 await action('#ri-undo');
 assert(await ev(`document.querySelector('#ri-impact').innerText`)===combined,'undo clear picks');
 await action('#ri-clear');
 assert(await ev(`document.querySelector('#ri-impact').innerText`)===empty,'global reset must restore the baseline');
 assert((await compare([],a)).length===0,'neutral finish estimates differ');
 await action('#ri-undo');
 assert(await ev(`document.querySelector('#ri-impact').innerText`)===combined,'global undo must restore all assumptions');
 assert(await ev(`history.length`)===historyBefore,'adjusting must not add history entries');
 await reload(`Boolean(document.querySelector('#sc-adjust .sc-plot'))`);
 assert(await ev(`document.querySelectorAll('.sc-applied li').length===2&&document.querySelector('#sc-club').value===${JSON.stringify(b)}`),'saved route did not restore');
 assert(await ev(`document.querySelector('#ri-impact').innerText`)===combined,'combined result lost on reload');
 if(pinned)await call('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:0,uploadThroughput:0});
 // 2b. a saved view keeps the adjustments; applying it from another page restores them (the view is removed afterwards)
 const viewName='scenario-adjust audit view';
 await ev(`(()=>{const p=workspacePreferences();p.savedViews=p.savedViews.filter(v=>v.name!==${JSON.stringify(viewName)});saveWorkspacePreferences();})()`); // a failed earlier run must not leave a stale view behind
 await ev(`(()=>{document.querySelector('#workspace-saved').open=true;document.querySelector('#workspace-view-name').value=${JSON.stringify(viewName)};document.querySelector('#workspace-save').click();})()`);
 await wait(`[...document.querySelectorAll('[data-saved-view]')].some(x=>x.textContent===${JSON.stringify(viewName)})`);
 await call('Page.navigate',{url:app+'/#'+new URLSearchParams({section:'races',tab:'English Premier League',date})});await wait(`Boolean(document.querySelector('#workspace-saved'))&&!document.querySelector('#sc-adjust')&&Boolean(document.querySelector('#view .panel'))`);
 await ev(`document.querySelector('#workspace-saved').open=true;[...document.querySelectorAll('[data-saved-view]')].find(x=>x.textContent===${JSON.stringify(viewName)}).click()`);
 await wait(`Boolean(document.querySelector('#sc-adjust .sc-plot'))&&document.querySelectorAll('.sc-applied li').length===2`);
 assert(await ev(`document.querySelector('#sc-club').value===${JSON.stringify(b)}&&[...document.querySelectorAll('.sc-applied [data-edit]')].map(x=>x.dataset.edit).sort().join()===${JSON.stringify([a,b].sort().join())}`),'saved view did not restore both clubs and the focus');
 assert(await ev(`document.querySelector('#ri-impact').innerText`)===combined,'saved run-in lost');
 // Back leaves the lab for the page before it; Forward returns to the same adjustments (the route entry holds them)
 await ev('history.back()');await wait(`!document.querySelector('#sc-adjust')&&Boolean(document.querySelector('#view .panel'))`);
 await ev('history.forward()');await wait(`Boolean(document.querySelector('#sc-adjust .sc-plot'))&&document.querySelectorAll('.sc-applied li').length===2`);
 assert(await ev(`document.querySelector('#sc-club').value===${JSON.stringify(b)}`),'Forward must return to the lab with the same focus club');
 await ev(`document.querySelector('[data-remove-view][aria-label=${JSON.stringify('Remove '+viewName)}]')?.click()`);
 assert(await ev(`![...document.querySelectorAll('[data-saved-view]')].some(x=>x.textContent===${JSON.stringify(viewName)})`),'audit saved view must be removed again');
 // 3. identity guard: a corrupted bar must be reported by the same comparison (deliberate fault)
 await ev(`document.querySelector('.sc-slot .sc-b1').style.height='99%'`);
 assert((await compare([{team:a,points:-6},{team:b,points:3}],a)).some(m=>m.includes('scenario bar 0')),'deliberate chart fault escaped');
 await reload(`document.querySelectorAll('.sc-applied li').length===2&&Boolean(document.querySelector('#sc-adjust .sc-plot'))`);
 // 4. sorting, keyboard, removal and examples
 await ev(`document.querySelector('[data-sc-sort="title"]').focus();document.querySelector('[data-sc-sort="title"]').click()`);
 assert(await ev(`document.querySelector('[data-sc-sort="title"]').closest('th').getAttribute('aria-sort')==='descending'&&document.activeElement.dataset.scKey==='sort:title'&&document.querySelector('.sc-table tbody tr .sc-code')`),'sort header state/focus');
 const order=await ev(`[...document.querySelectorAll('.sc-table tbody tr')].map(r=>parseFloat(r.querySelectorAll('td')[3].querySelector('.sc-val').textContent))`);assert(order.every((v,i)=>!i||order[i-1]>=v),'title sort order');
 await ev(`document.querySelector('.sc-plot').focus()`);const before=await ev(`document.querySelector('.sc-readout').textContent`);await key('ArrowRight',39);await key('End',35);
 assert(await ev(`/^\\d+(st|nd|rd|th):/.test(document.querySelector('.sc-readout').textContent)&&document.querySelectorAll('.sc-slot.on').length===1`)&&await ev(`document.querySelector('.sc-readout').textContent`)!==before,'chart arrow keys do not move the readout');
 await ev(`document.querySelector('[data-sc-drop]').focus();document.querySelector('[data-sc-drop]').click()`);
 assert(await ev(`document.querySelectorAll('.sc-applied li').length===1&&!!document.activeElement.dataset.edit`),'removal keeps focus on a remaining chip');
 await action('#ri-undo');
 await action('#ri-adjust');
 assert((await compare([{team:a,points:-6},{team:b,points:3}],a)).length===0,'undo chip removal');
 await choose('#ri-example','1');
 assert((await state()).picks===route.picks&&(await state()).adjustments.length>=2,'example lost the fixture picks');
 await action('#ri-undo');
 assert(await ev(`document.querySelector('#ri-impact').innerText`)===combined,'undo example should restore every change');
 // 4b. Esc in the points box changes nothing; a re-render keeps the page scroll and the table's own scroll
 await ev(`document.querySelector('#sc-points').focus()`);await key('Escape',27);
 assert(await ev(`location.hash.includes('view=scenarios')&&document.querySelectorAll('.sc-applied li').length===2&&document.activeElement.id==='sc-points'`),'Esc in the points box must not leave the lab, clear anything or move focus');
 await viewport(390,'light');
 const scrolled=await ev(`(()=>{const t=document.querySelector('.sc-table').closest('.scroll');t.scrollIntoView();t.scrollLeft=90;window.__y=scrollY;window.__x=t.scrollLeft;return {wide:t.scrollWidth>t.clientWidth,x:t.scrollLeft,y:scrollY};})()`);
 assert(scrolled.wide&&scrolled.x>0&&scrolled.y>0,'the phone table must scroll inside its panel: '+JSON.stringify(scrolled));
 await ev(`document.querySelector('[data-sc-key="d9"]').click()`);
 assert(await ev(`Math.abs(scrollY-window.__y)<=2&&document.querySelector('.sc-table').closest('.scroll').scrollLeft===window.__x`),'a re-render must keep the page scroll and the table scroll');
 // 4c. The chart reads by pointer hover and by finger: both move the readout to the position under them
 const slotAt=i=>ev(`(()=>{const e=document.querySelectorAll('.sc-slot')[${i}];e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
 let pt=await slotAt(5);await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:pt.x,y:pt.y});
 assert(await ev(`/^6th:/.test(document.querySelector('.sc-readout').textContent)&&document.querySelectorAll('.sc-slot.on').length===1`),'hovering the 6th column must read the 6th place');
 await call('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
 pt=await slotAt(2);await call('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:pt.x,y:pt.y}]});await call('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 assert(await ev(`/^3rd:/.test(document.querySelector('.sc-readout').textContent)&&document.querySelectorAll('.sc-slot.on').length===1`),'tapping the 3rd column must read the 3rd place');
 await call('Emulation.setTouchEmulationEnabled',{enabled:false});
 // 5. laptop controls: candidate buttons and quick fills (no experiment is run)
 if(!pinned) {
  await action('#ri-extra summary');await wait(`Boolean(document.querySelector('#scenario-run'))`);
  const ids=['scenario-league','scenario-search','scenario-fixture','scenario-add','scenario-fixture-count','scenario-assumptions','scenario-worlds','scenario-run','scenario-cancel','scenario-seed','scenario-progress','scenario-error','scenario-results'];
  const missing=await ev(`${JSON.stringify(ids)}.filter(id=>!document.getElementById(id))`);assert(!missing.length,'experiment controls lost their ids: '+missing);
  await ev(`document.querySelector('.sc-cand [data-sc-outcome="away"]').click()`);
  assert(await ev(`document.querySelectorAll('.scenario-assumption').length===1&&document.querySelector('#scenario-outcome-0').value==='away'`),'candidate button must add the assumed result');
  await ev(`document.querySelector('[data-sc-quick="round:draw"]').click()`);
  assert(await ev(`document.querySelectorAll('.scenario-assumption').length>=2&&[...document.querySelectorAll('[id^=scenario-outcome-]')].filter(s=>s.value==='draw').length>=1&&JSON.parse(new URLSearchParams(location.hash.slice(1)).get('scenario')).conditions.length===document.querySelectorAll('.scenario-assumption').length`),'round quick fill and saved definition');
  await ev(`document.querySelector('[data-sc-quick="clear"]').click()`);assert(await ev(`document.querySelectorAll('.scenario-assumption').length===0`),'clear assumptions');
 }else{assert(await ev(`!document.querySelector('.sc-laptop')&&!document.querySelector('#cview [role=alert]:not(:empty)')&&!document.querySelector('#ri-extra')&&Boolean(document.querySelector('#ri-games button'))`),'offline run-in should not offer the laptop service');}
 // 6. phone/offline shell: an unavailable catalogue is a compact explanation while the offline tools still render fully
 assert(await ev(`(async()=>{const m=await import('./assets/scenario-lab.mjs'),host=document.createElement('div');document.body.append(host);const real=window.fetch;window.fetch=url=>String(url).startsWith('/api/scenario/catalog')?Promise.resolve(new Response(JSON.stringify({available:false,reason:'Scenario experiments run on your laptop. All stored forecasts can be browsed in MusSim.'}),{headers:{'Content-Type':'application/json'}})):real(url);
  try{const stop=await m.mount(host,{source:RESULT.source,block:RESULT.leagues.find(l=>l.competition===TAB),competition:TAB,definition:{},job:'',esc,label,normaliseSearch:ROUTES.normaliseSearch,fixtureHtml:()=>'',fixtureLabel:f=>f.home+' v '+f.away,onState:()=>{},badge:centreBadge,code:ROUTES.teamCode});
   const ok=Boolean(host.querySelector('.sc-laptop'))&&!host.querySelector('[role=alert]')&&!host.querySelector('#scenario-run')&&Boolean(document.querySelector('#sc-adjust .sc-plot'))&&document.querySelectorAll('#ri-finish .sc-table tbody tr').length===RESULT.leagues.find(l=>l.competition===TAB).teams.length&&/laptop/i.test(host.querySelector('.sc-laptop').textContent);stop?.();return ok;}finally{window.fetch=real;host.remove();}})()`),'unavailable catalogue must show a compact laptop-only note with the offline tools intact');
 // 7. layouts in both themes
 for(const width of [1440,960,390])for(const theme of ['light','dark']){await viewport(width,theme);await ev(`document.querySelector('#sc-adjust').scrollIntoView()`);
  const data=await ev(`(()=>{const visible=e=>Boolean(e.getClientRects().length),tables=[...document.querySelectorAll('#cview table')].filter(visible),small=[...document.querySelectorAll('#ri-host button,#ri-host select,#ri-host input')].filter(visible).filter(e=>e.getBoundingClientRect().height<43.5).length;
   return {overflow:document.documentElement.scrollWidth-innerWidth,uncontained:tables.filter(t=>!t.closest('.scroll')).length,leaking:tables.map(t=>t.closest('.scroll')).filter(e=>e&&getComputedStyle(e).isolation!=='isolate').length,small,plot:document.querySelector('.sc-plot').getBoundingClientRect().width,clipped:[...document.querySelectorAll('#cview .scroll button')].filter(visible).filter(e=>{e.focus({preventScroll:true});return parseFloat(getComputedStyle(e).outlineOffset)>0;}).length};})()`);
  assert(data.overflow<=1&&!data.uncontained&&!data.leaking&&!data.clipped&&data.plot>180,`${width} ${theme} layout ${JSON.stringify(data)}`);if(width===390)assert(data.small===0,`${width} ${theme} ${data.small} controls shorter than 44px`);
  observations.push({width,theme,...data});
  const box=await ev(`(()=>{const r=document.querySelector('#cview').getBoundingClientRect();return {x:0,y:r.top+scrollY,width:innerWidth,height:Math.min(r.height,7000)};})()`);
  const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{...box,scale:1}});writeFileSync(`${dir}/adjust-${width}-${theme}.png`,Buffer.from(shot.data,'base64'));}
 // Old links with both route keys must reopen with the two changes applied together.
 const {adjustments,editor,finishes,...runin}=route;
 const scadj={competition:runin.competition,adj:adjustments,focus:editor};
 await viewport(1440,'light'); // Match the original club-name display when comparing the impact text.
 const legacyRoute=new URLSearchParams({section:'races',tab:runin.competition,view:'scenarios',date,pr:runin.revision,runin:JSON.stringify(runin),scadj:JSON.stringify(scadj)});
 await ev('window.__legacyCheck=true');
 await call('Page.navigate',{url:app+'/?legacy=1#'+legacyRoute});
 await wait(`window.__legacyCheck===undefined&&!!document.querySelector('#ri-games button')`);
 assert(await ev(`document.querySelector('#ri-impact').innerText`)===combined,'old scadj and runin route lost a change');
 assert(!await ev(`new URLSearchParams(location.hash.slice(1)).has('scadj')`),'route still contains duplicate assumptions');
 assert(exceptions.length===0,'page exceptions: '+JSON.stringify(exceptions.map(e=>e.exception?.description||e.text)));
 assert(consoleErrors.length===0,'console errors: '+JSON.stringify(consoleErrors));
 observations.push({loadErrors:loadErrors.length,sample:loadErrors.slice(0,3)});
 console.log(JSON.stringify({passed:true,checks,date,screenshots:dir,observations},null,1));
}catch(error){console.error('FAIL '+error.message+'\n'+JSON.stringify({checks,exceptions:exceptions.map(e=>e.exception?.description||e.text)}));process.exitCode=1;}
finally{ws.close();await fetch(cdp+'/json/close/'+target.id).catch(()=>{});}
