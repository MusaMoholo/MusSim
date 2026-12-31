// Club evidence selectors and a lazy view; no model or publication dependencies.
import {fixtureInstant} from './workspace.mjs';
export const CHARTS=[['trajectory','Goals & chances trajectory'],['expectation','Points versus expectation'],['quality','Chance quality']];
const finite=Number.isFinite,dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'});
const validDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
export const fixtureDay=f=>dayFormat.format(new Date(fixtureInstant(f.kickoff,f.competition)));
export function scopeNames(data,scope){return [...new Set(data.competitions.filter(c=>scope==='all'||scope==='leagues'&&(c.kind||'league')==='league'||c.competition===scope).flatMap(c=>c.teams))];}
export function stateFor(data,raw={}){
 const names=[...new Set(data.competitions.flatMap(c=>c.teams))],competition=raw.competition||data.competitions[0]?.competition||'all',eligible=scopeNames(data,competition);
 const clubs=Array.isArray(raw.clubs)&&raw.clubs.length?[...new Set(raw.clubs.filter(v=>typeof v==='string'&&v.length<200))].slice(0,4):[(eligible.includes('Arsenal')?'Arsenal':eligible[0])].filter(Boolean);
 const first=data.fixtures.length?data.fixtures.map(fixtureDay).sort()[0]:data.as_of;
 return {clubs,competition,formOpen:raw.formOpen===true,formFixtures:['latest','previous'].includes(raw.formFixtures)?raw.formFixtures:'',baseline:raw.baseline==='on'?'on':'off',venue:['home','away'].includes(raw.venue)?raw.venue:'all',from:/^\d{4}-\d{2}-\d{2}$/.test(raw.from||'')?raw.from:first,to:/^\d{4}-\d{2}-\d{2}$/.test(raw.to||'')?raw.to:data.as_of,
 chart:CHARTS.some(([k])=>k===raw.chart)?raw.chart:'trajectory',window:['5','10','all'].includes(String(raw.window))?String(raw.window):'5',metric:['gd','xgf','xga','points'].includes(raw.metric)?raw.metric:'xgd',through:/^\d{4}-\d{2}-\d{2}$/.test(raw.through||'')?raw.through:'',side:raw.side==='against'?'against':'for',detail:clubs.includes(raw.detail)?raw.detail:clubs[0]||''};
}
export function oriented(f,team){
 const home=f.home===team,gf=f.result[home?0:1],ga=f.result[home?1:0],points=f.kind&&f.kind!=='league'?null:gf>ga?3:gf===ga?1:0;
 const wdl=f.forecast?.wdl,expected=points!==null&&wdl?3*wdl[home?0:2]+wdl[1]:null;
 return {fixture:f,team,home,day:fixtureDay(f),gf,ga,points,xgf:f.xg?.[home?0:1]??null,xga:f.xg?.[home?1:0]??null,shots:f.shots?.[home?0:1]??null,shots_against:f.shots?.[home?1:0]??null,expected,residual:expected===null||points===null?null:points-expected};
}
export function aggregate(rows,side='for'){
 const covered=rows.filter(r=>finite(r.expected)),xg=rows.filter(r=>finite(r.xgf)&&finite(r.xga)),quality=rows.map(r=>({id:r.fixture.id,xgf:side==='against'?r.xga:r.xgf,shots:side==='against'?r.shots_against:r.shots})).filter(r=>finite(r.xgf)&&finite(r.shots));
 const sum=(rs,k)=>rs.reduce((a,r)=>a+r[k],0),n=rows.length,xn=xg.length,qn=quality.length;
 const shotCount=sum(quality,'shots'),qualityXg=sum(quality,'xgf');
 // Zero attempts cannot establish positive attempt quality; never clamp an invalid source.
 const invalidQuality=quality.some(r=>r.xgf<0||r.shots<0||!Number.isInteger(r.shots)||r.shots===0&&r.xgf>0);
 return {n,ids:rows.map(r=>r.fixture.id),gf:sum(rows,'gf'),ga:sum(rows,'ga'),points:rows.length&&rows.every(r=>finite(r.points))?sum(rows,'points'):null,xg_n:xn,
 xgf:xn===n&&n?sum(xg,'xgf'):null,xga:xn===n&&n?sum(xg,'xga'):null,xgd:xn===n&&n?sum(xg,'xgf')-sum(xg,'xga'):null,
 forecast_n:covered.length,covered_points:sum(covered,'points'),expected:covered.length?sum(covered,'expected'):null,residual:covered.length?sum(covered,'residual'):null,
 retrospective:covered.filter(r=>r.fixture.forecast.timing==='retrospective').length,unknown_timing:covered.filter(r=>r.fixture.forecast.timing==='unknown').length,
 quality_n:qn,quality_ids:quality.map(r=>r.id),quality_xg:qualityXg,quality_shots:shotCount,quality:qn===n&&n&&shotCount>0&&!invalidQuality?qualityXg/shotCount:null,volume:qn===n&&n&&!invalidQuality?shotCount/n:null,invalid_quality:invalidQuality};
}
export function analysis(data,state,through=state.through||state.to){
 if(!validDay(state.from)||!validDay(state.to)||!validDay(through))return {error:'Choose valid calendar dates.',clubs:[],dates:[]};
 if(state.from>state.to)return {error:'Start date must be on or before end date.',clubs:[],dates:[]};
 if(state.to>data.as_of)return {error:'End date is after the selected snapshot cutoff.',clubs:[],dates:[]};
 if(through<state.from||through>state.to)return {error:'Choose a chart date inside the selected window.',clubs:[],dates:[]};
 const competition=data.competitions.find(c=>c.competition===state.competition);
 if(state.chart==='expectation'&&data.all_competitions&&!(state.competition==='leagues'||competition?.kind==='league'))return {error:'Pre-match points expectation is available for domestic leagues. Choose Domestic leagues or one covered league.',clubs:[],dates:[]};
 if(!['all','leagues'].includes(state.competition)&&!competition)return {error:'This competition is unavailable in the selected snapshot.',clubs:[],dates:[]};
 const eligible=scopeNames(data,state.competition),unsupported=state.clubs.filter(t=>!eligible.includes(t));
 if(unsupported.length)return {error:'Selected competition does not cover '+unsupported.join(', ')+'. Choose a competition shared by these clubs, or All competitions.',clubs:[],dates:[]};
 const fixtures=data.fixtures.filter(f=>(state.competition==='all'||state.competition==='leagues'&&(f.kind||'league')==='league'||f.competition===state.competition)&&fixtureDay(f)>=state.from&&fixtureDay(f)<=state.to).sort((a,b)=>fixtureInstant(a.kickoff,a.competition)-fixtureInstant(b.kickoff,b.competition)||a.id.localeCompare(b.id));
 const clubs=state.clubs.map(team=>{const all=fixtures.filter(f=>(f.home===team||f.away===team)&&(state.venue==='all'||(state.venue==='home'?f.home===team:f.away===team))).map(f=>oriented(f,team));
 const horizon=all.filter(r=>r.day<=through),rows=state.chart!=='expectation'&&state.window!=='all'?horizon.slice(-Number(state.window)):horizon;
 return {team,all,rows,stats:aggregate(rows,state.side)};});
 return {clubs,through,dates:[...new Set(clubs.flatMap(c=>c.all.map(r=>r.day)))].sort()};
}
export function chartData(data,state){
 const selected=analysis(data,{...state,through:''},state.to);if(selected.error)return selected;
 const vals=new Map(state.clubs.map(t=>[t,[]])),windows=new Map(state.clubs.map(t=>[t,[]]));
 for(const date of selected.dates){const at=analysis(data,state,date);for(const c of at.clubs){const s=c.stats,value=state.chart==='expectation'?s.residual:state.chart==='quality'?s.quality:state.metric==='gd'?(s.n?(s.gf-s.ga)/s.n:null):s.n&&s[state.metric]!==null?s[state.metric]/s.n:null;vals.get(c.team).push(value);windows.get(c.team).push(s.ids);}}
 return {...selected,vals,windows};
}

// Form is a pair of disjoint league windows. Select actual fixtures first:
// a missing forecast or xG value can never pull an older match into either six.
export function formWindows(data,state,result=analysis(data,state)){
 if(result.error||result.clubs.length!==1)return null;
 const club=result.clubs[0], scope=state.competition;
 const leagues=data.competitions.filter(c=>(c.kind||'league')==='league'&&c.teams.includes(club.team)&&
   (scope==='all'||scope==='leagues'||scope===c.competition));
 if(leagues.length!==1)return null;
 const competition=leagues[0].competition;
 const rows=club.all.filter(r=>r.day<=result.through&&r.fixture.competition===competition&&
   (r.fixture.kind||'league')==='league').slice(-12);
 if(new Set(rows.map(r=>r.fixture.id)).size!==rows.length)return {error:'Repeated fixtures prevent a league form comparison.'};
 const windows=part=>{
   const selected=part.map(row=>{
     const f=row.fixture, wdl=f.forecast?.wdl;
     const valid=Array.isArray(wdl)&&wdl.length===3&&wdl.every(x=>finite(x)&&x>=0&&x<=1)
       &&Math.abs(wdl[0]+wdl[1]+wdl[2]-1)<=.00020001;
     const expected=valid?row.expected:null;
     const xg=[row.xgf,row.xga], invalidXg=xg.some(v=>v!=null&&(!finite(v)||v<0));
     return {...row,expected,residual:valid?row.residual:null,
       xgf:invalidXg?null:row.xgf,xga:invalidXg?null:row.xga,
       issue:[f.forecast_error||(f.forecast&&!valid?'Invalid forecast':''),invalidXg?'Invalid xG':''].filter(Boolean).join(' · ')};
   });
   const stats=aggregate(selected);
   stats.unknown_timing=selected.filter(r=>finite(r.expected)&&!['before_kickoff','retrospective'].includes(r.fixture.forecast.timing)).length;
   if(stats.forecast_n!==stats.n)stats.residual=stats.expected=null;
   return {rows:selected,stats};
 };
 const latest=windows(rows.slice(-6)),previous=windows(rows.slice(0,-6));
 const delta={};
 for(const field of ['points','expected','residual','xgf','xga']){
   const a=latest.stats[field],b=previous.stats[field];
   delta[field]=previous.stats.n===6&&finite(a)&&finite(b)?a-b:null;
 }
 return {competition,team:club.team,latest,previous,delta};
}

function formHtml(form,state,ctx){
 if(!form)return '';
 const {esc}=ctx;
 if(form.error)return `<p role="alert" class="zbad">${esc(form.error)}</p>`;
 const {latest,previous,delta}=form, a=latest.stats,b=previous.stats;
 const fmt=(v,signed=false,dp=2)=>{
   if(!finite(v))return '—';
   const n=Number(v.toFixed(dp));
   return (n<0?'−':signed&&n>0?'+':'')+Math.abs(n).toFixed(dp);
 };
 const coverage=(n,count)=>n?count+'/'+n:'—';
 const metrics=[['points','Points'],['expected','Expected pts'],['residual','Pts − expected'],['xgf','xG for'],['xga','xG against']];
 const totals=metrics.map(([key,name])=>{
   const dp=key==='points'?0:2;
   return `<tr data-form-stat="${key}"><th scope="row">${name}</th><td>${fmt(a[key],key==='residual',dp)}</td><td>${fmt(b[key],key==='residual',dp)}</td><td>${fmt(delta[key],true,dp)}</td></tr>`;
 }).join('');
 const ledger=(key,label,part)=>{
   const rows=part.rows;
   if(!rows.length)return '';
   return `<details id="studio-form-${key}" class="form-ledger"${state.formFixtures===key?' open':''}>
     <summary>${label} ${rows.length} · ${rows[0].day} – ${rows.at(-1).day}</summary>
     ${rows.slice().reverse().map(r=>{
       const f=r.fixture,timing=!finite(r.expected)?'No forecast':f.forecast.timing==='before_kickoff'?'Before kickoff':
         f.forecast.timing==='retrospective'?'Rebuilt after kickoff':'Generation time unknown';
       return `<button type="button" class="ghost" data-form-match="${esc(f.id)}">${ctx.fixtureHtml(f)}
         <span>${r.points} pts · expected ${fmt(r.expected)} · xG ${fmt(r.xgf)} for / ${fmt(r.xga)} against</span>
         <small${r.issue?' class="zbad"':''}>${esc(r.issue||timing)} · Match Centre →</small></button>`;
     }).join('')}</details>`;
 };
 const issues=latest.rows.concat(previous.rows).filter(r=>r.issue);
 const retro=a.retrospective+b.retrospective,unknown=a.unknown_timing+b.unknown_timing;
 return `<details id="studio-form"${state.formOpen?' open':''}>
   <summary>League form · latest six vs previous six</summary>
   <p class="note"><b>${esc(form.team)}</b> · ${esc(ctx.label(form.competition))} · ${state.venue==='all'?'home & away':state.venue+' only'} · through ${esc(state.through||state.to)}</p>
   ${!a.n?'<p class="note">No league matches in this selection.</p>':`
   <div class="scroll" tabindex="0" role="region" aria-label="League form for ${esc(form.team)}">
     <table><thead><tr><th scope="col">Totals</th><th scope="col">Latest ${a.n}</th><th scope="col">Prior ${b.n}</th><th scope="col" title="Latest six minus previous six">Δ</th></tr></thead>
     <tbody>${totals}</tbody><tfoot><tr><th scope="row">Forecasts</th><td>${coverage(a.n,a.forecast_n)}</td><td>${coverage(b.n,b.forecast_n)}</td><td></td></tr>
     <tr><th scope="row">xG pairs</th><td>${coverage(a.n,a.xg_n)}</td><td>${coverage(b.n,b.xg_n)}</td><td></td></tr></tfoot></table>
   </div>
   ${b.n<6?'<p class="note">Need 12 matches for a change. Short windows show totals only.</p>':''}
   ${a.forecast_n+b.forecast_n<a.n+b.n||a.xg_n+b.xg_n<a.n+b.n?'<p class="note">A dash marks a total or change without full coverage. Every game keeps its place.</p>':''}
   ${issues.length?`<p role="alert" class="zbad">${issues.map(r=>esc(r.day+' · '+r.issue)).join(' · ')}</p>`:''}
   <p class="note">Expected points use pre-match forecasts (3 × win chance + draw chance).
   ${retro?`${retro} rebuilt after kickoff.`:''} ${unknown?`${unknown} with unknown generation time.`:''}</p>
   ${ledger('latest','Latest',latest)}${ledger('previous','Previous',previous)}`}
 </details>`;
}

function wireForm(root,state,ctx,form,save){
 const panel=root.querySelector('#studio-form');
 if(!panel)return;
 panel.ontoggle=()=>{if(panel.isConnected&&state.formOpen!==panel.open){state.formOpen=panel.open;save();}};
 for(const key of ['latest','previous']){
   const part=panel.querySelector('#studio-form-'+key);
   if(!part)continue;
   part.ontoggle=()=>{
     if(!part.isConnected||part.open===(state.formFixtures===key))return;
     state.formFixtures=part.open?key:'';
     if(part.open)for(const el of panel.querySelectorAll('.form-ledger'))if(el!==part)el.open=false;
     save();
   };
   part.querySelectorAll('[data-form-match]').forEach(button=>button.onclick=()=>{
     state.formOpen=true;state.formFixtures=key;save();
     ctx.openMatch(form[key].rows.find(r=>r.fixture.id===button.dataset.formMatch).fixture,button);
   });
 }
}

export async function mount(root,ctx){
 const {esc}=ctx;let data,dead=false,state,chart=null,optionsOpen=false,summaryOpen=false,ledgerOpen=false;const q=s=>root.querySelector(s),fmt=(v,n=2)=>v==null?'—':Number(v.toFixed(n)).toFixed(n),options=(rows,value)=>(value&&!rows.some(([id])=>id===value)?[[value,'Unavailable · '+value],...rows]:rows).map(([id,name])=>`<option value="${esc(id)}"${id===value?' selected':''}>${esc(name)}</option>`).join('');
 const select=(id,label,rows,value)=>`<div><label for="${id}">${label}</label><select id="${id}">${options(rows,value)}</select></div>`;
 root.innerHTML='<div class="panel"><h2>Club performance</h2><p role="status">Loading retained match evidence…</p></div>';
 try{const response=await fetch('/api/performance?'+new URLSearchParams({date:ctx.source?.date||'',pr:ctx.source?.projection_sha256||'',...(ctx.hosted?{scope:'all'}:{})}));data=await response.json();if(!response.ok)throw Error(data.error||'Evidence unavailable');if(ctx.hosted&&!data.all_competitions)throw Error('Restart scripts/serve.py to enable the complete club evidence scope');if(data.source.projection_sha256!==ctx.source.projection_sha256)throw Error('Evidence does not match the pinned snapshot.');}
 catch(e){if(root.isConnected)root.innerHTML=`<div class="panel"><h2>Club performance</h2><p role="alert">${esc(e.message)}. Refresh to reload the selected evidence.</p></div>`;return()=>{dead=true;};}
 if(dead||!root.isConnected)return()=>{};state=stateFor(data,ctx.state);if(ctx.chart)state.chart=ctx.chart;ledgerOpen=Boolean(state.through);
 const save=()=>ctx.onState({...state});
 function render(focus=null){
  if(dead||!root.isConnected)return;const scrolls=[...root.querySelectorAll('.scroll')].map(e=>e.scrollLeft);optionsOpen=q('.studio-options')?.open??optionsOpen;summaryOpen=q('#studio-summary-details')?.open??summaryOpen;ledgerOpen=q('#studio-ledger-details')?.open??ledgerOpen;
  const eligible=scopeNames(data,state.competition);
  const result=analysis(data,state),series=chartData(data,state);chart=series;
  const form=ctx.hosted?formWindows(data,state,result):null;
  root.innerHTML=`<div class="${ctx.hosted?'performance-studio':'panel performance-studio'}">${ctx.hosted?'':'<h2>Club performance</h2>'}<p class="note">${ctx.hosted?'Selected club scope · stored match totals include extra time and exclude shootouts; cup/UEFA points are unavailable':'Domestic league matches only'} · results through ${esc(data.as_of)}</p>
  ${ctx.hosted?'':`<div class="row studio-controls">${select('studio-competition','Competition',[['all','Domestic leagues'],...data.competitions.map(c=>[c.competition,ctx.label(c.competition)])],state.competition)}${select('studio-venue','Venue',[['all','Home & away'],['home','Home'],['away','Away']],state.venue)}<div><label for="studio-add">Add club · up to four</label><select id="studio-add"${state.clubs.length>=4?' disabled':''}>${options([['','Choose a club…'],...eligible.filter(t=>!state.clubs.includes(t)).sort().map(t=>[t,t])],'')}</select></div></div>
  <ul class="studio-clubs">${state.clubs.map((t,i)=>`<li>${ctx.badge(t)}<b>${esc(t)}</b>${i?`<button class="ghost" data-studio-move="${i}" aria-label="Move ${esc(t)} earlier">←</button>`:''}<button class="ghost" data-studio-remove="${esc(t)}" aria-label="Remove ${esc(t)}"${state.clubs.length<=1?' disabled':''}>Remove</button></li>`).join('')}</ul>`}
  <div class="row studio-controls"><div><label for="studio-from">From · UK date</label><input id="studio-from" type="date" value="${esc(state.from)}"></div><div><label for="studio-to">To · UK date</label><input id="studio-to" type="date" max="${esc(data.as_of)}" value="${esc(state.to)}"></div><button id="studio-season" class="ghost">Reset dates</button></div>
  ${formHtml(form,state,ctx)}
  ${ctx.embedded?'':`<div class="chart-toolbar">${ctx.chartPicker([['Team performance',CHARTS]],state.chart,'studio-chart')}</div>`}
  <details class="studio-options"${optionsOpen?' open':''}><summary>Chart options</summary><div class="row studio-controls">${state.chart!=='expectation'?select('studio-baseline','Reference',[['off','No reference'],['on','Selected-date average']],state.baseline):''}${state.chart==='expectation'?'<p class="note">Cumulative matched points residual across the selected dates · zero is equality.</p>':select('studio-window','Rolling window',[['5','Last 5 matches'],['10','Last 10 matches'],['all','Selected dates to each point']],state.window)}${state.chart==='quality'?select('studio-side','Side',[['for','Chances for'],['against','Chances against']],state.side):''}${state.chart==='trajectory'?select('studio-metric','Measure',[['xgd','xG difference / match'],['gd','Goal difference / match'],['xgf','xG for / match'],['xga','xG against / match'],['points','Points / match']],state.metric):''}</div></details>
  ${result.error?`<p role="alert">${esc(result.error)}</p>`:`<p class="note"><b>${state.chart==='expectation'?'Match points minus retained expectation':state.chart==='quality'?'Chance quality · xG per attempt':({xgd:'xG difference / match',gd:'Goal difference / match',xgf:'xG for / match',xga:'xG against / match',points:'Points / match'})[state.metric]}</b> · ${state.chart==='expectation'?'covered forecasts only; missing forecasts stay uncovered':state.window==='all'?'selected dates to each point':`last ${state.window} actual matches; shorter starts are shown`} · shared dates · latest value held between fixtures · fixture counts can differ</p><div class="studio-coverage" role="status">${result.clubs.map(c=>`<span><b>${esc(c.team)}</b> · ${c.stats.n} matches · ${state.chart==='quality'?'matched xG/attempts '+state.side+' '+c.stats.quality_n+'/'+c.stats.n:'both xG totals '+c.stats.xg_n+'/'+c.stats.n}</span>`).join(' · ')}</div>${result.clubs.filter(c=>c.stats.invalid_quality).map(c=>`<p class="zbad" role="alert">${esc(c.team)} · invalid attempt/xG pair; chance quality is unavailable.</p>`).join('')}<div id="studio-plot"></div><p class="note">Hover to read · click a chart date to inspect its fixtures · or choose the same date below</p>
  <div class="row studio-controls">${select('studio-through','Inspect chart date',[['','Latest in selected dates'],...series.dates.map(d=>[d,d])],state.through)}${select('studio-detail','Fixture ledger',state.clubs.map(t=>[t,t]),state.detail)}</div><details id="studio-summary-details"${summaryOpen?' open':''}><summary>Aligned values &amp; coverage</summary><div id="studio-summary"></div></details><details id="studio-ledger-details"${ledgerOpen||state.through?' open':''}><summary>Contributing fixtures</summary><div id="studio-ledger"></div></details>`}
  ${data.issues.length?`<p class="zbad" role="alert">${data.issues.length} retained source problems: ${data.issues.map(i=>esc(i.reason)).join(' · ')}</p>`:''}
  <details><summary>Coverage & source evidence</summary><p class="note">${esc(data.notice)} Residuals are descriptive, not an estimate of opponent-adjusted ability or a causal effect. Goals and xG describe these fixtures; model npxG ratings are separate.</p><p class="note">Snapshot ${esc(data.source.date)} · ${data.coverage.forecasts}/${data.coverage.fixtures} fixtures with eligible domestic-league expectations · ${data.coverage.invalid_forecasts} invalid forecasts · ${data.coverage.xg} with both xG totals</p><p class="note evidence-id">Evidence ${esc(data.input_revision)}</p></details></div>`;
  wireForm(root,state,ctx,form,save);
  const change=(id,key)=>{const el=q('#'+id);if(el)el.onchange=()=>{state[key]=el.value;if(['through','detail'].includes(key)){ledgerOpen=true;if(q('#studio-ledger-details'))q('#studio-ledger-details').open=true;}if(['competition','venue','from','to','window','chart','metric'].includes(key))state.through='';save();render(id);};};
  for(const [id,key]of[['studio-baseline','baseline'],['studio-competition','competition'],['studio-venue','venue'],['studio-from','from'],['studio-to','to'],['studio-chart','chart'],['studio-window','window'],['studio-metric','metric'],['studio-through','through'],['studio-detail','detail'],['studio-side','side']])change(id,key);
  if(q('#studio-add'))q('#studio-add').onchange=e=>{if(e.target.value&&state.clubs.length<4){state.clubs.push(e.target.value);save();render('studio-add');}};
  root.querySelectorAll('[data-studio-remove]').forEach(b=>b.onclick=()=>{state.clubs=state.clubs.filter(t=>t!==b.dataset.studioRemove);if(!state.clubs.includes(state.detail))state.detail=state.clubs[0];save();render('studio-add');});
  root.querySelectorAll('[data-studio-move]').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.studioMove);[state.clubs[i-1],state.clubs[i]]=[state.clubs[i],state.clubs[i-1]];save();render('studio-add');});
  q('#studio-season').onclick=()=>{const defaults=stateFor(data);state.from=defaults.from;state.to=defaults.to;state.through='';save();render('studio-from');};
  if(!result.error){
   const baseline=state.chart!=='expectation'&&state.baseline==='on'?analysis(data,{...state,window:'all',through:''}):{clubs:[]},references=new Map();
   if(state.chart==='expectation')state.clubs.forEach(t=>references.set(t,0));
   else if(state.baseline==='on')for(const c of baseline.clubs){const s=c.stats,v=state.chart==='quality'?s.quality:state.metric==='gd'?(s.n?(s.gf-s.ga)/s.n:null):s.n&&s[state.metric]!==null?s[state.metric]/s.n:null;references.set(c.team,v);}
   if(references.size)q('#studio-plot').insertAdjacentHTML('beforebegin',`<p class="note">Dotted reference · ${state.chart==='expectation'?'zero matched points residual':"each highlighted club’s average over the selected dates"}</p>`);
   if(series.dates.length){const ylabel=state.chart==='expectation'?'Match points − expected match points':state.chart==='quality'?'xG / attempt':({xgd:'xG difference / match',gd:'Goal difference / match',xgf:'xG for / match',xga:'xG against / match',points:'Points / match'})[state.metric];q('#studio-plot').innerHTML=[...series.vals.values()].some(v=>v.some(finite))?ctx.line({names:state.clubs,vals:series.vals,dates:series.dates,ylabel,fmt:v=>fmt(v,state.chart==='quality'?3:2),mark:state.through?series.dates.indexOf(state.through):null,references}):`<p class="note" role="status">${state.chart==='expectation'?'No retained pre-match forecasts in this selection.':state.chart==='quality'?'No complete positive-attempt quality windows in this selection.':'No complete '+(state.metric==='points'?'domestic-league points':'xG')+' windows in this selection.'}</p>`;ctx.wireLine(root,()=>render());
    const svg=q('#lcperformance');if(svg)svg.addEventListener('click',event=>{if(event.target.closest('[data-hl]'))return;const info=ctx.lineInfo(),box=svg.getBoundingClientRect(),x=(event.clientX-box.left)/box.width*info.W;let closest=0;for(let i=1;i<series.dates.length;i++)if(Math.abs(info.X(i)-x)<Math.abs(info.X(closest)-x))closest=i;state.through=series.dates[closest];ledgerOpen=true;if(q('#studio-ledger-details'))q('#studio-ledger-details').open=true;save();render('studio-through');});
   }else q('#studio-plot').innerHTML='<p class="note" role="status">No played matches in this selection.</p>';
   summary(result);ledger(result);root.querySelectorAll('.scroll').forEach((e,i)=>{if(scrolls[i]!=null)e.scrollLeft=scrolls[i];});
  }
  if(focus)q('#'+focus)?.focus({preventScroll:true});ctx.tips(root);
 }
 function summary(result){q('#studio-summary').innerHTML=`<div class="scroll" tabindex="0" role="region" aria-label="Selected window club comparison"><table><thead><tr><th>Club</th><th>PL</th><th>GF</th><th>GA</th><th>xG for</th><th>xG against</th><th>xG coverage</th><th>Covered points</th><th>Expected points</th><th>Difference</th><th>Forecast coverage</th></tr></thead><tbody>${result.clubs.map(c=>{const s=c.stats;return `<tr data-studio-team="${esc(c.team)}" data-studio-ids="${esc(JSON.stringify(s.ids))}"><td>${ctx.badge(c.team)}${esc(c.team)}</td><td data-studio-value="n">${s.n}</td><td data-studio-value="gf">${s.n?s.gf:'—'}</td><td data-studio-value="ga">${s.n?s.ga:'—'}</td><td data-studio-value="xgf">${fmt(s.xgf)}</td><td data-studio-value="xga">${fmt(s.xga)}</td><td>${s.xg_n}/${s.n}</td><td data-studio-value="covered_points">${s.forecast_n?s.covered_points:'—'}</td><td data-studio-value="expected">${fmt(s.expected)}</td><td data-studio-value="residual">${fmt(s.residual)}</td><td>${s.forecast_n}/${s.n}</td></tr>`;}).join('')}</tbody></table></div><p class="note"><b>Domestic-league points comparison</b> · actual and expected use exactly the same covered matches · xG totals require every selected match · 3 points for a win, 1 for a draw · no administrative deductions</p>`;}
 function ledger(result){const club=result.clubs.find(c=>c.team===state.detail)||result.clubs[0];if(!club)return;const s=club.stats;q('#studio-ledger').innerHTML=`<h3>${esc(club.team)} · contributing fixtures through ${esc(result.through)}</h3><p class="note">${s.n} matches (${club.rows.filter(r=>r.home).length} home / ${club.rows.filter(r=>!r.home).length} away) · ${s.forecast_n} forecasts (${s.retrospective} rebuilt after kickoff${s.unknown_timing?', '+s.unknown_timing+' generation time unknown':''}) · ${s.quality_n}/${s.n} matches with matched ${state.side} xG/attempt counts${s.invalid_quality?' · inconsistent zero-shot xG; quality unavailable':''}</p><div class="scroll" data-studio-ledger tabindex="0" role="region" aria-label="Contributing fixture ledger"><table><thead><tr><th class="tie">Fixture</th><th>Venue</th><th>Points</th><th>xG for</th><th>xG against</th><th>Attempts ${state.side==='against'?'against':'for'}</th><th>Expected</th><th>Difference</th><th>Forecast source</th></tr></thead><tbody>${club.rows.map(r=>{const f=r.fixture;return `<tr data-studio-fixture="${esc(f.id)}" data-studio-expected="${r.expected??''}" data-studio-residual="${r.residual??''}" data-studio-quality-xg="${(state.side==='against'?r.xga:r.xgf)??''}"><td class="tie"><button class="fixture-link" data-studio-match="${esc(f.id)}">${ctx.fixtureHtml(f)}</button></td><td>${r.home?'Home':'Away'}</td><td>${fmt(r.points,0)}</td><td>${fmt(r.xgf)}</td><td>${fmt(r.xga)}</td><td data-studio-quality-shots="${state.side==='against'?r.shots_against??'':r.shots??''}">${(state.side==='against'?r.shots_against:r.shots)??'—'}</td><td>${fmt(r.expected)}</td><td>${fmt(r.residual)}</td><td>${f.forecast?`<span title="${esc(f.forecast.model+' · cutoff '+f.forecast.as_of+' · '+f.forecast.generated)}">${esc(f.forecast.snapshot)}<br><small>${f.forecast.timing==='retrospective'?'Rebuilt after kickoff':f.forecast.timing==='before_kickoff'?'Generated before kickoff':'Generation time unknown'}</small></span>`:`<span${f.forecast_error?' class="zbad" role="alert"':''}>${esc(f.forecast_error||(r.points===null?'Domestic leagues only':'No retained pre-match forecast'))}</span>`}</td></tr>`;}).join('')}</tbody></table></div><p class="note">Open a fixture for its match evidence and shots. Atlas shows retained season shot locations for the selected club.</p><button id="studio-atlas" class="ghost">${esc(club.team)} · Tactical Atlas</button>`;root.querySelectorAll('[data-studio-match]').forEach(b=>b.onclick=()=>ctx.openMatch(data.fixtures.find(f=>f.id===b.dataset.studioMatch)));q('#studio-atlas').onclick=()=>ctx.openAtlas(club.team,state.competition);}
 render();save();return()=>{dead=true;};
}
