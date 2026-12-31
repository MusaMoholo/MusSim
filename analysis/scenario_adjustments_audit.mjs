// Offline Scenario Lab, joint fixture samples and the older stored-marginal fallback.
// Usage: node analysis/scenario_adjustments_audit.mjs [projection.json ...]   (default: newest retained snapshot)
// Then mutates a private copy of the module five ways and requires every deliberate fault to be caught.
import {readFileSync,readdirSync,existsSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {calculate,schedule,finishSampler} from '../scripts/webapp/scenario-run-in.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),source=path.join(root,'scripts/webapp/scenario-lab.mjs');
const SIMS=3000;
function newestProjections(){
 const dir=path.join(root,'data/snapshots');if(!existsSync(dir))return[];
 for(const date of readdirSync(dir).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d)).sort().reverse()){
  const file=path.join(dir,date,'projection.json');if(!existsSync(file))continue;
  const data=JSON.parse(readFileSync(file,'utf8'));
  if((data.leagues||[]).some(b=>b.teams.every(t=>t.pts?.dist?.length)))return[file];
 }
 return[];
}
const files=process.argv.slice(2).length?process.argv.slice(2):newestProjections();
if(!files.length){console.log('skip    scenario adjustment identities (no retained snapshot with stored points distributions)');process.exit(0);}
const blocks=files.flatMap(f=>JSON.parse(readFileSync(f,'utf8')).leagues.filter(b=>b.teams.every(t=>t.pts?.dist?.length&&Array.isArray(t.dist))));
if(!blocks.length)throw new Error('no league block carries stored points and position distributions');

// Enumerate every result for a tiny league independently of the convolution.
function checkRunIn() {
 const block={competition:'English Premier League',teams:['A','B','C'].map(team=>({team,now:{pts:3,pl:2}}))};
 const gw={fixtures:[['A','B'],['B','C'],['C','A']].map(([home,away],i)=>({
   home,away,round:i+1,kickoff:'2027-01-0'+(i+1)+' 15:00:00',ladder:{h1:0.5,d:0.3,a1:0.2}
 }))};
 const games=schedule(block,gw),near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10, `${a} vs ${b}`);
 const cases=[[],[['A',-3]],[['B',-3]],[['A',-1],['B',2],['C',-5]]];
 const sample=finishSampler(block,games,300);
 for(const changes of cases)for(const a of [-1,0,1,2])for(const b of [-1,0,1,2])for(const c of [-1,0,1,2]){
   const states=[a,b,c],picks=new Map(games.flatMap((g,i)=>states[i]<0?[]:[[g.id,states[i]]]));
   const expected={ahead:0,behind:0,level:0,reach:0,A:0,B:0,C:0};
   for(let n=0;n<27;n++){
     const table={A:3,B:3,C:3};let weight=1;
     for (const [name,adjustment] of changes) table[name]+=adjustment;
     gw.fixtures.forEach((g,i)=>{
       const result=Math.floor(n/3**i)%3;
       weight*=states[i]<0?[.5,.3,.2][result]:Number(states[i]===result);
       if(result===1){table[g.home]++;table[g.away]++;}
       else table[result===0?g.home:g.away]+=3;
     });
     for(const team of Object.keys(table))expected[team]+=weight*table[team];
     expected[table.A>table.B?'ahead':table.A<table.B?'behind':'level']+=weight;
     if(table.A>=6)expected.reach+=weight;
   }
   const got=calculate(block,games,picks,'A','B',6,new Map(changes));
   const {rows}=sample(picks,new Map(changes));
   for(const row of rows) {
     near(row.points.scenario,expected[row.team]);
     near(row.dist.scenario.reduce((a,b)=>a+b),1);
     if(picks.size===3){
       const above=rows.filter(x=>expected[x.team]>expected[row.team]).length;
       const below=rows.filter(x=>expected[x.team]<expected[row.team]).length;
       row.dist.scenario.forEach((v,i)=>{if(i<above||i>=3-below)near(v,0);});
     }
   }
   for(let i=0;i<3;i++)near(rows.reduce((s,r)=>s+r.dist.scenario[i],0),1);
   for(const key of ['ahead','behind','level','reach'])near(got[key],expected[key]);
   for(const row of got.table)near(row.expected,expected[row.team]);
   near(got.expected,expected.A);
 }
 for(const change of [['A',101],['A',1.5],['B',NaN],['Other',-1]]){
   assert.throws(()=>calculate(block,games,new Map(),'A','B',6,new Map([change])));
 }
 assert.throws(()=>calculate(block,games,new Map([[999,1]]),'A','B',6),/unavailable/);
 for(const corrupt of [g=>g[0].ladder.a1=1.4,g=>g[0].ladder.d=null,g=>g.pop(),g=>g.push(g[0])]){
   const bad=structuredClone(gw);corrupt(bad.fixtures);assert.throws(()=>schedule(block,bad));
 }
 let checked=0;
 for(const file of files){
   const dir=path.dirname(file),packed=path.join(dir,'gw.json.gz'),plain=path.join(dir,'gw.json');
   if(!existsSync(packed)&&!existsSync(plain))continue;
   const gw=JSON.parse(existsSync(packed)?gunzipSync(readFileSync(packed)):readFileSync(plain));
   for(const league of JSON.parse(readFileSync(file)).leagues){
     const raw=gw.leagues?.[league.competition];
     if(!raw?.fixtures||!league.teams.every(t=>t.now))continue;
     const games=schedule(league,raw),[club,rival]=league.teams.map(t=>t.team);
     const base=calculate(league,games,new Map(),club,rival,70);
     const draws=calculate(league,games,new Map(games.map(g=>[g.id,1])),club,rival,70);
     near(base.ahead+base.behind+base.level,1);
     for(const t of league.teams){
       const row=base.table.find(r=>r.team===t.team);
       assert.ok(Math.abs(row.expected-t.mean_pts)<=0.061,`${t.team} points do not reconcile with saved forecasts`);
       near(draws.table.find(r=>r.team===t.team).expected,t.now.pts+2*(league.teams.length-1)-t.now.pl);
     }
     const simulate=finishSampler(league,games,2000);
     const picks=new Map(games.slice(0,10).map((g,i)=>[g.id,i%3]));
     const adj=new Map([[club,-10],[rival,3]]);
     const joint=simulate(picks,adj),neutral=simulate(new Map(),new Map());
     const alone=simulate(picks,new Map()),docked=simulate(picks,new Map([[club,-10]]));
     assert.deepEqual(simulate(picks,new Map([...adj].reverse())),joint);
     for(const row of neutral.rows)assert.deepEqual(row.dist.baseline,row.dist.scenario);
     const share=(res,team)=>res.rows.find(r=>r.team===team).dist.scenario;
     let cumulative=0;
     const after=share(docked,club);
     for(const [i,v] of share(alone,club).entries()){
       cumulative+=v-after[i];assert.ok(cumulative>=-1e-10,'deduction helped a club');
     }
     for(const [key,total] of [['title',1],['top4',4],['releg',league.relegated||0]])
       near(joint.rows.reduce((s,r)=>s+r[key].scenario,0),total);
     for(const row of joint.rows) {
       near(row.dist.scenario.reduce((s,v)=>s+v,0),1);
       near(row.dist.scenario.reduce((s,v,i)=>s+v*(i+1),0),row.position.scenario);
       near(row.points.scenario,alone.rows.find(r=>r.team===row.team).points.scenario+(adj.get(row.team)||0));
     }
     checked++;
   }
 }
 console.log(`Scenario run-in: 256 combined cases against exhaustive results, 9 invalid inputs refused, ${checked} full league checks`);
}
checkRunIn();

const lcg=seed=>()=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
const sum=a=>a.reduce((x,y)=>x+y,0);

// Every check returns a list of failure strings; an empty list means the module satisfies it.
function verify(mod){
 const bad=[],note=(ok,message)=>{if(!ok&&bad.length<12)bad.push(message);return ok;};let checks=0;const check=(ok,message)=>{checks++;return note(ok,message);};
 const rnd=lcg(20261204);
 for(const block of blocks){
  const name=block.competition,n=block.teams.length,lo=n-(block.relegated||0),stored=new Map(block.teams.map(t=>[t.team,t]));
  // 1. no adjustment (or a zero one) reproduces the stored forecast bit for bit, with zero sampling error
  for(const list of [[],[{team:block.teams[0].team,points:0}]]){
   const r=mod.adjustmentImpact(block,list,{sims:SIMS});check(Boolean(r),name+': impact computed');
   for(const row of r.rows){const t=stored.get(row.team);
    const same=row.title.scenario===t.p_win&&row.top4.scenario===t.p_top4&&row.releg.scenario===t.p_releg&&(!row.ucl||row.ucl.scenario===t.p_ucl)&&row.position.scenario===t.mean_pos&&row.points.scenario===t.mean_pts&&row.dist.scenario.every((v,i)=>v===t.dist[i])&&row.title.se===0&&row.position.se===0;
    check(same,name+': zero adjustment must reproduce the stored forecast exactly ('+row.team+')');check(!row.adjusted,name+': zero adjustment must not mark '+row.team);}
  }
  // 2. random multi-club adjustments keep every figure a valid probability / position, and conserve the league's margins
  for(let rep=0;rep<8;rep++){
   const count=1+Math.floor(rnd()*4),pool=block.teams.map(t=>t.team),list=[];
   for(let k=0;k<count;k++)list.push({team:pool.splice(Math.floor(rnd()*pool.length),1)[0],points:(rnd()<.5?-1:1)*(1+Math.floor(rnd()*14))});
   const r=mod.adjustmentImpact(block,list,{sims:SIMS,seed:1+rep}),label=name+' '+JSON.stringify(list.map(a=>a.team.slice(0,3)+a.points));
   const unit=['title','top4','ucl','releg'].every(k=>r.rows.every(row=>!row[k]||[row[k].scenario,row[k].baseline].every(v=>Number.isFinite(v)&&v>=0&&v<=1)));
   check(unit,label+': probabilities must lie in [0,1]');
   check(r.rows.every(row=>row.dist.scenario.every(v=>v>=0&&Number.isFinite(v))&&row.position.scenario>=1&&row.position.scenario<=n&&row.title.se>=0),label+': distributions non-negative, positions within the table, errors non-negative');
   check(Math.abs(sum(r.rows.map(x=>x.title.scenario))-sum(block.teams.map(t=>t.p_win)))<1e-6,label+': title probabilities across the league must still sum to the stored total (one champion)');
   check(Math.abs(sum(r.rows.map(x=>x.top4.scenario))-sum(block.teams.map(t=>t.p_top4)))<1e-6,label+': top-four probabilities must still sum to the stored total (four places)');
   check(Math.abs(sum(r.rows.map(x=>x.releg.scenario))-sum(block.teams.map(t=>t.p_releg)))<1e-6,label+': relegation probabilities must still sum to the stored total');
   check(r.rows.every(row=>Math.abs(sum(row.dist.scenario)-sum(row.dist.baseline))<1e-6),label+': each club still finishes somewhere (row mass)');
   const columns=Array.from({length:n},(_,c)=>[sum(r.rows.map(x=>x.dist.scenario[c])),sum(block.teams.map(t=>t.dist[c]))]);
   check(columns.every(([a,b])=>Math.abs(a-b)<1e-6),label+': each finishing place still holds one club (column mass)');
   check(r.rows.every(row=>{const d=row.dist.scenario;return Math.abs(row.title.scenario-d[0])<1e-4&&Math.abs(row.top4.scenario-sum(d.slice(0,4)))<1e-4&&Math.abs(row.releg.scenario-sum(d.slice(lo)))<1e-4;}),label+': headline chances must equal partial sums of the finishing distribution');
   const net=new Map(r.adjustments.map(a=>[a.team,a.points]));
   check(r.rows.every(row=>row.adjusted===((net.get(row.team)||0)!==0)&&row.points.scenario===row.points.baseline+(net.get(row.team)||0)),label+': mean points move by exactly the adjustment');
  }
  // 3. docking one club never helps it (and awarding never hurts it): common random numbers make this exact per world
  const sample=[...block.teams].sort((a,b)=>a.mean_pos-b.mean_pos).filter((_,i)=>i%4===0).map(t=>t.team);
  for(const team of sample)for(const points of [-1,-6,-12,3,9]){
   const {rows}=mod.adjustmentImpact(block,[{team,points}],{sims:SIMS});
   const row=rows.find(x=>x.team===team),dir=Math.sign(points),eps=1e-6;
   check(rows.every(r=>r.dist.scenario.every(v=>v>=0)&&Math.abs(sum(r.dist.scenario)-sum(r.dist.baseline))<eps)
     &&row.dist.scenario.every((_,c)=>Math.abs(sum(rows.map(r=>r.dist.scenario[c]-r.dist.baseline[c])))<eps),
     name+': single adjustment changed a club or rank total');
   const better=(row.title.scenario-row.title.baseline)*dir>=-eps&&(row.top4.scenario-row.top4.baseline)*dir>=-eps&&(row.releg.baseline-row.releg.scenario)*dir>=-eps&&(row.position.baseline-row.position.scenario)*dir>=-eps&&(!row.ucl||(row.ucl.scenario-row.ucl.baseline)*dir>=-eps);
   check(better,name+': '+team+' '+points+' points moved the wrong way');
   let move=0;
   check(row.dist.scenario.every((v,c)=>(move+=v-row.dist.baseline[c])*dir>=-1e-9),
    name+': '+team+' '+points+' points reversed a cumulative finishing chance');
  }
  // 4. the effect is real: a heavy deduction on the best club must cost it at least a third of a place
  const best=[...block.teams].sort((a,b)=>a.mean_pos-b.mean_pos)[0],hit=mod.adjustmentImpact(block,[{team:best.team,points:-15}],{sims:SIMS}).rows.find(x=>x.team===best.team);
  check(hit.position.scenario-hit.position.baseline>.33&&hit.position.se>0,name+': a 15-point deduction on '+best.team+' must visibly change its position');
  // 5. determinism, the old single-club entry point and the stored-worlds seam
  const a=JSON.stringify(mod.adjustmentImpact(block,[{team:best.team,points:-6}],{sims:SIMS,seed:5})),b=JSON.stringify(mod.adjustmentImpact(block,[{team:best.team,points:-6}],{sims:SIMS,seed:5}));
  check(a===b,name+': same inputs must give identical output');
  const seam=JSON.stringify(mod.adjustmentImpact(block,[{team:best.team,points:-6}],{sims:SIMS,seed:5,sampler:mod.marginalSampler(block.teams,5)}));check(seam===a,name+': an explicit marginal sampler must equal the default');
  const old=mod.deductionImpact(block,best.team,6,{sims:SIMS,seed:5}),now=mod.adjustmentImpact(block,[{team:best.team,points:-6}],{sims:SIMS,seed:5});
  check(old.rows.length===n&&old.rows.filter(x=>x.target).length===1&&old.rows.find(x=>x.target).team===best.team&&old.rows.every((x,i)=>x.team===now.rows[i].team&&x.title.scenario===now.rows[i].title.scenario),name+': deductionImpact must delegate to the multi-club engine');
  check(mod.adjustmentImpact(block,[{team:'No such club',points:-3}])===null&&mod.adjustmentImpact(block,[{team:best.team,points:NaN}])===null,name+': unknown club or non-numeric points must be refused');
 }
 return{bad,checks};
}

const mod=await import(pathToFileURL(source).href+'?real');
const real=verify(mod);
if(real.bad.length){console.error('FAIL scenario adjustment identities:\n  '+real.bad.join('\n  '));process.exit(1);}

// Deliberate faults: each private mutation of the module must make at least one identity fail.
const text=readFileSync(source,'utf8'),scratch=mkdtempSync(path.join(tmpdir(),'scenario-fault-'));
const faults=[
 ['adjustment applied with the wrong sign','(a?shift[i]:0)','(a?-shift[i]:0)'],
 ['negative probabilities no longer clipped','if(x<0){clipped=true;return 0;}return x;','return x;'],
 ['finishing margins no longer raked','pass<500','pass<0'],
 ['relegation zone off by one place','lo=n-(block.relegated||0),','lo=n-(block.relegated||0)-1,'],
 ['adjustment silently dropped','shift[i]+=p;','shift[i]+=p*0;'],
];
const caught=[];
try{
 for(const [label,from,to] of faults){
  if(text.split(from).length!==2)throw new Error('fault anchor must occur exactly once: '+label);
  const file=path.join(scratch,'fault-'+caught.length+'.mjs');writeFileSync(file,text.replace(from,to));
  let result;try{result=verify(await import(pathToFileURL(file).href));}catch(error){result={bad:['threw '+error.message]};}
  if(!result.bad.length){console.error('FAIL deliberate fault escaped: '+label);process.exit(1);}
  caught.push(label);
 }
}finally{rmSync(scratch,{recursive:true,force:true});}
console.log(`scenario adjustments: ${blocks.length} leagues, ${real.checks} identity checks passed; ${caught.length}/${faults.length} deliberate faults caught (${caught.join('; ')})`);
