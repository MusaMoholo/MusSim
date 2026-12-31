// Run with node analysis/scenario_cases_audit.mjs. No provider data needed.
import assert from 'node:assert/strict';
import {schedule, readCase, calculate, finishSampler, caseRanks} from '../scripts/webapp/scenario-run-in.mjs';
import {mulberry} from '../scripts/webapp/scenario-lab.mjs';

const competition='English Premier League', names=['A','B','C'];
const block={competition, teams:names.map(team=>({team,now:{pl:2,pts:3}}))};
const games=schedule(block,{fixtures:names.map((home,i)=>({
  home,away:names[(i+1)%3],kickoff:`2027-01-0${i+1} 12:00:00`,ladder:{h1:.5,d:.25,a1:.25}
}))});
const source={date:'2026-12-31',projection_sha256:'abc'};
const saved={competition,date:source.date,revision:'abc',picks:'-H',adjustments:[{team:'A',points:-2}]};
const decode=value=>readCase(block,games,source,value);
for(const bad of [{competition:'Other'},{date:'2027-01-01'},{revision:'def'},{picks:'-Z'},{picks:'H'},
  {adjustments:[...saved.adjustments,...saved.adjustments]},{adjustments:[{team:'C',points:101}]},
  {adjustments:[{team:'D',points:1}]},{adjustments:null}])assert.throws(()=>decode({...saved,...bad}));

const sims=1200, sample=finishSampler(block,games,sims);
const a=decode(saved), b=decode({...saved,picks:'-D',adjustments:[{team:'C',points:-1}]});
const arm=state=>sample(state.picks,state.adjustments);
const before=arm(a), after=arm(b);
assert.ok(caseRanks(block,before,arm(a)).every(r=>r.higher===0 && r.a===r.b));
assert.deepEqual(a.adjustments,new Map([['A',-2]]));
assert.deepEqual(b.picks,new Map([[games[0].id,1]]));

// Score each world directly from scratch, including its one common set of
// tie priorities and the random draw for each unpicked fixture.
const random=mulberry(1), totals=names.map(()=>({a:0,b:0,higher:0}));
function score(ab,bc,ca){
  const table=[3,3,3];
  for(const [home,result] of [ab,bc,ca].entries()){
    const away=(home+1)%3;
    if(result===1){table[home]++;table[away]++;}
    else table[result===0?home:away]+=3;
  }
  if(ab===0)table[0]-=2;
  else table[2]--;
  return table;
}
for(let w=0;w<sims;w++){
  const priority=names.map(()=>random());
  const [,bc,ca]=games.map(()=>{const x=random();return x<.5?0:x<.75?1:2;});
  const ranks=table=>table.map((pts,i)=>1+table.filter((v,j)=>v>pts || v===pts && priority[j]>priority[i]).length);
  const A=ranks(score(0,bc,ca)), B=ranks(score(1,bc,ca));
  for(const [i,r] of totals.entries()){
    r.a+=A[i];r.b+=B[i];r.higher+=Number(B[i]<A[i]);
  }
}
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,`Expected ${y}, got ${x}`);
function verify(second) {
  const rows=caseRanks(block,before,second);
  for(const r of rows){
    const expected=totals[names.indexOf(r.team)];
    for(const key of ['a','b','higher'])near(r[key],expected[key]/sims);
  }
}
verify(after);
// Offset B by one season. All marginal positions still agree. The paired
// chance of finishing higher must detect the changed correspondence.
const shuffled=new Uint8Array([...after.places.slice(3),...after.places.slice(0,3)]);
assert.throws(()=>verify({...after,places:shuffled}),assert.AssertionError);

// Exact probabilities use every outcome of B–C and C–A in both cases.
for(const [ab,state] of [a,b].entries()) {
  const actual=calculate(block,games,state.picks,'A','B',5,state.adjustments);
  const expected={reach:0,ahead:0,level:0,behind:0,expected:0};
  for(const bc of [0,1,2])for(const ca of [0,1,2]){
    const [A,B]=score(ab,bc,ca), weight=(bc===0?.5:.25)*(ca===0?.5:.25);
    expected[A>B?'ahead':A===B?'level':'behind']+=weight;
    expected.reach+=weight*(A>=5);
    expected.expected+=weight*A;
  }
  for(const [key,value] of Object.entries(expected))near(actual[key],value);
}
console.log('Scenario cases passed. Checked source pins, exact target and rival chances, 1,200 paired rankings and a shuffled-season fault.');
