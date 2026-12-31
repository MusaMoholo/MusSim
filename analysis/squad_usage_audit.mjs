// node analysis/squad_usage_audit.mjs [sandbox-club-lineups.json]
// Independently count the side's player lines, never reading grid totals.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fixtureInstant} from '../scripts/webapp/workspace.mjs';
import {clubLineups} from '../scripts/webapp/lineups.mjs';
import {squadUsage,usageHtml} from '../scripts/webapp/squad-usage.mjs';

const team='East', other='West', england='English Premier League', spain='Spanish La Liga';
const player='0007', cutoff='2026-10-31';
const base={asOf:cutoff,player,label:x=>x,badge:()=>''};
function match(day,minutes,role='start',competition=england,time='15:00:00'){
  const kickoff='2026-10-'+String(day).padStart(2,'0')+' '+time;
  const [home,away,side]=day%2===0?[team,other,'home']:[other,team,'away'];
  const players=Array.from({length:role==='start'?10:11},(_,i)=>({
    id:String(100+i),name:'Name '+i,starter:true,minutes:90,side}));
  players.push({id:player,name:'Same Name',starter:role==='start',minutes,side});
  players.push({id:'7',name:'Same Name',starter:false,minutes:3,side});
  players.push({id:'99',name:'Opponent',starter:true,minutes:90,side:side==='home'?'away':'home'});
  return {fixture:{id:day,competition,home,away,kickoff,result:[0,0]},players};
}
const matches=[
  match(3,90),match(4,90),match(18,40,'sub',spain,'00:30:00'), // still 17 Oct in London
  match(18,90),match(21,0,'sub'),match(24,80),match(25,15,'sub'), // BST ends on the 25th
  match(31,90)
];
const view=(games=matches)=>clubLineups({as_of:cutoff,matches:games.slice().reverse()},team);
const club=view(), result=squadUsage(club,base);
const counts=usage=>usage.periods.map(w=>[w.start,w.end,w.games.length,w.apps,w.starts,w.minutes,w.minRest]);
assert.deepEqual(counts(result),[
  ['2026-10-18',cutoff,5,4,3,275,1],['2026-10-04',cutoff,7,6,4,405,1]
]);
assert.equal(result.rest,0);
assert.equal(result.players.some(p=>p.id==='99'),false);
assert.equal(squadUsage(club,{...base,player:'7'}).periods[0].minutes,15);
const before=matches.at(-1).fixture;
const pre=squadUsage(club,{...base,before,window:14});
assert.equal(pre.detail.days,14);
assert.equal(pre.rest,6);
assert.deepEqual(counts(pre),[
  ['2026-10-17','2026-10-30',5,4,2,225,1],['2026-10-03','2026-10-30',7,6,4,405,1]
]);
const future=structuredClone(matches);
future.at(-1).players.push({id:'12345',name:'Later arrival',side:'away',starter:false,minutes:1});
future.at(-1).players.find(p=>p.id===player).name='Later name';
const html=usageHtml(view(future),{...base,before,window:14});
assert.doesNotMatch(html,/Later|12345/);
assert.match(html,/data-selected="0007"/);
assert.match(html,/data-player="0007"/);
assert.equal((html.match(/data-centre="/g)||[]).length,5);
for(const m of pre.detail.games)assert.ok(html.includes(`data-centre="${m.record.key}" data-centre-comp="${m.record.fixture.competition}"`));
assert.match(usageHtml(club,{...base,player:'absent'}),/No recorded appearance/);
const missing=structuredClone(matches);
missing[3].players.find(p=>p.id===player).minutes=null;
const noMinutes=squadUsage(view(missing),base).periods[0];
assert.equal(noMinutes.minutes,null);assert.equal(noMinutes.knownMinutes,185);
assert.equal(noMinutes.minuteCount,3);assert.equal(noMinutes.starts,3);
assert.match(usageHtml(view(missing),base),/missing minutes/);
const gap=structuredClone(matches);
gap[4].players=[];gap[4].unavailable='unavailable';
const partial=squadUsage(view(gap),base).periods[0];
assert.equal(partial.incomplete,1);
for(const key of ['minutes','starts','apps','minRest'])assert.equal(partial[key],null);
assert.equal(partial.games[2].gap,null);
const early=squadUsage(club,{...base,before,asOf:'2026-10-23'});
assert.ok(early.detail.partial);assert.equal(early.rest,null);assert.equal(early.detail.minutes,null);
assert.ok(early.detail.games.every(m=>m.day<='2026-10-23'));
const unknown=structuredClone(matches);
delete unknown[6].players.find(p=>p.id===player).starter;
const uncertain=squadUsage(view(unknown),base).periods[0];
assert.equal(uncertain.starts,null);assert.equal(uncertain.apps,4);assert.equal(uncertain.unknown,1);
assert.match(squadUsage(view([...matches,matches[0]]),base).error,/twice/);
assert.match(squadUsage(club,{...base,asOf:'2026-02-30'}).error,/cutoff/);

// Derive UK date labels independently of the selector, including local midnight.
const dates=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',day:'2-digit',month:'2-digit',year:'numeric'});
const ukDay=f=>dates.format(fixtureInstant(f.kickoff,f.competition)).split('/').reverse().join('-');
let checks=0;
function reconcile(usage,records,team,id,end){
  for(const period of usage.periods){
    const games=records.filter(r=>{
      const n=(Date.parse(end)-Date.parse(ukDay(r.fixture)))/86400000;
      return n>=0&&n<period.days;
    });
    assert.equal(period.games.length,games.length);
    if(!period.covered)continue;
    const apps=[];
    for(const m of games){
      const side=m.fixture.home===team?'home':'away';
      const p=m.players.find(p=>p.side===side&&p.id===id);
      if(p&&(p.starter===true||p.minutes>0))apps.push({p,day:Date.parse(ukDay(m.fixture))});
    }
    apps.sort((a,b)=>a.day-b.day);
    assert.equal(period.apps,apps.length);
    const starts=apps.every(({p})=>typeof p.starter==='boolean')?apps.filter(({p})=>p.starter).length:null;
    assert.equal(period.starts,starts);
    const minutes=apps.every(({p})=>Number.isFinite(p.minutes))?apps.reduce((n,{p})=>n+p.minutes,0):null;
    assert.equal(period.minutes,minutes,'minute total');
    const rest=apps.slice(1).map((a,i)=>(a.day-apps[i].day)/86400000);
    assert.equal(period.minRest,rest.length?Math.min(...rest):null);
    checks++;
  }
}
reconcile(result,matches,team,player,cutoff);
reconcile(pre,matches,team,player,'2026-10-30');
const regular=matches.filter(g=>g.fixture.competition===england);
const clean=squadUsage(view(regular),base);
reconcile(clean,regular,team,player,cutoff);
const mutant=structuredClone(clean);
mutant.periods[0].minutes+=1;
assert.throws(()=>reconcile(mutant,regular,team,player,cutoff),/minute total/);
if(process.argv[2]){
  const input=JSON.parse(readFileSync(process.argv[2],'utf8'));
  const name=input.scope.team, v=clubLineups(input,name);
  const latest=[...v.recs].reverse().find(r=>r.fixture.kickoff.slice(0,10)<=input.as_of);
  for(const before of [null,latest?.fixture]){
    const end=before?new Date(Date.parse(ukDay(before))-86400000).toISOString().slice(0,10):input.as_of;
    const ctx={asOf:input.as_of,before};
    for(const p of squadUsage(v,ctx).players){
      reconcile(squadUsage(v,{...ctx,player:p.id}),input.matches,name,p.id,end);
    }
  }
}
console.log(`Squad usage passed ${checks} independent windows and UK boundary, role, cutoff and coverage checks. Minute fault caught.`);
