// node analysis/club_form_windows_audit.mjs [performance.json]
// Optional file is the local /api/performance?scope=all response for a sandbox date.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {formWindows,stateFor} from '../scripts/webapp/performance-studio.mjs';

const league='English Premier League',cup='English FA Cup',day=n=>'2026-10-'+String(n).padStart(2,'0');
const games=Array.from({length:15},(_,i)=>({
 id:'game-'+(i+1),competition:league,kind:'league',kickoff:day(i+1)+' 15:00:00',
 home:i%2?'Rivers':'Heights',away:i%2?'Heights':'Rivers',
 result:[[2,0],[1,1],[0,2]][i%3],xg:[i/10,1.1],forecast:{
   wdl:[.45,.3,.25],timing:i===5?'retrospective':i===10?'unknown':'before_kickoff'}
}));
const data={as_of:day(15),all_competitions:true,competitions:[{competition:league,kind:'league',teams:['Rivers','Heights']},
 {competition:cup,kind:'cup',teams:['Rivers','Heights']}],fixtures:[
   {...games[12],competition:cup,id:'cup',kind:'cup',result:[9,0]},...games.slice().reverse()]};
const load=(source,more={})=>formWindows(source,stateFor(source,{clubs:['Heights'],competition:'all',...more}));
let checked=0;
function reconcile(window,raw,team){
 const t=window.stats;
 assert.deepEqual(t.ids,raw.map(f=>f.id));
 const totals={points:0,xgf:0,xga:0,expected:0}, valid=n=>Number.isFinite(n)&&n>=0;
 let ng=0,np=0;
 for(const f of raw){
   const i=f.home===team?0:1, diff=f.result[i]-f.result[1-i];
   totals.points+=diff===0?1:diff>0?3:0;
   if(f.xg?.length===2&&f.xg.every(valid)){ng++;totals.xgf+=f.xg[i];totals.xga+=f.xg[1-i];}
   const p=f.forecast?.wdl;
   if(p?.length===3&&p.every(v=>valid(v)&&v<=1)&&Math.abs(p[0]+p[1]+p[2]-1)<=.0002){
     np++;totals.expected+=3*p[i*2]+p[1];
   }
 }
 if(!raw.length)totals.points=null;
 if(!np||np!==raw.length)totals.expected=null;
 if(!ng||ng!==raw.length)totals.xga=totals.xgf=null;
 totals.residual=totals.expected===null?null:totals.points-totals.expected;
 assert.equal(t.forecast_n,np);assert.equal(t.xg_n,ng);
 for(const [key,value] of Object.entries(totals)){
   if(value===null)assert.equal(t[key],null);
   else assert.ok(Number.isFinite(t[key])&&Math.abs(t[key]-value)<1e-9,key+' mismatch');
 }
 checked++;
 return totals;
}
function verify(pair,raw,team='Heights'){
 const latest=reconcile(pair.latest,raw.slice(-6),team),prior=reconcile(pair.previous,raw.slice(-12,-6),team);
 for(const key of Object.keys(latest)){
   if(raw.length<12||latest[key]===null||prior[key]===null)assert.equal(pair.delta[key],null);
   else assert.ok(Math.abs(pair.delta[key]-(latest[key]-prior[key]))<1e-9,key+' change mismatch');
 }
}
const pair=load(data);
verify(pair,games);
assert.equal(pair.latest.stats.unknown_timing,1);assert.equal(pair.previous.stats.retrospective,1);
verify(load(data,{competition:league,venue:'away'}),games.filter(g=>g.away==='Heights'));
verify(load(data,{from:day(4),through:day(8)}),games.slice(3,8));
verify(load(data,{from:day(3),to:day(13)}),games.slice(2,13));
assert.equal(load(data,{competition:cup}),null);
assert.equal(load(data,{clubs:['Rivers','Heights']}),null);
assert.equal(load(data,{to:day(16)}),null);
const partial=structuredClone(data);
partial.fixtures[1].xg=[null,0];
partial.fixtures[3].forecast=null;
partial.fixtures[9].forecast.wdl=[.7,null,.3];
verify(load(partial),partial.fixtures.slice(1).reverse());
assert.equal(load(partial).previous.rows.filter(r=>r.issue).length,1);
const duplicate=structuredClone(data);duplicate.fixtures.push(duplicate.fixtures[1]);
assert.match(load(duplicate).error,/Repeated/);
// Inject a wrong venue assignment and require the independent scoring test to fail.
const mutant=structuredClone(pair);
mutant.latest.stats.expected+=3*(.45-.25);
assert.throws(()=>verify(mutant,games),/expected mismatch/);
if(process.argv[2]){
 const payload=JSON.parse(readFileSync(process.argv[2],'utf8'));
 for(const c of payload.competitions.filter(c=>c.kind==='league'))for(const team of c.teams){
   const rows=payload.fixtures.filter(f=>f.competition===c.competition&&(f.home===team||f.away===team))
     .sort((a,b)=>a.kickoff.localeCompare(b.kickoff)||a.id.localeCompare(b.id));
   verify(load(payload,{clubs:[team],competition:c.competition}),rows,team);
 }
}
console.log('Club form passed '+checked+' windows. Venue fault caught.');
