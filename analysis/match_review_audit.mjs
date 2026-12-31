// Node-only checks for the score immediately before each shot.
// An optional NDJSON file of retained {fixture,facts} rows checks real matches.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {gameStates,curveData,headerHtml,reviewHtml} from '../scripts/webapp/match-centre.mjs';

const goal=(side,order,id,own_goal=false)=>({type:'Goal',side,order,id:'goal:'+id,shot_id:id,own_goal,label:String(order),player:id});
const shot=(side,order,id,xg,isGoal=false,own_goal=false)=>({side,order,id,xg,goal:isGoal,own_goal,x:80,y:20,label:String(order),player:id});
const data={fixture:{home:'Alpha',away:'Beta',competition:'English Premier League',kickoff:'2026-10-21 15:00:00',result:[2,2]},mode:'played',
  facts:{coverage:{timeline:true,shotmap:true,goals_reconcile:true},events:[
    goal('home',15,'a'),goal('home',20,'b',true),goal('away',45,'c'),goal('away',80,'d')],
  shots:[shot('away',2,'s1',null),shot('home',15,'a',.23,true),shot('away',15,'s2',.15),
    shot('away',20,'b',.5,true,true),shot('home',20,'s3',.46),shot('away',45,'c',.75,true),
    shot('away',80,'d',.17,true),shot('away',80,'s4',null),shot('home',90,'s5',.1)]}};
const final=gameStates(data).rows;
assert.deepEqual(final.home.level,{attempts:2,known:2,xg:.23+.1});
assert.deepEqual(final.home.leading,{attempts:1,known:1,xg:.46});
assert.deepEqual(final.home.total,{attempts:3,known:3,xg:.23+.46+.1});
assert.deepEqual(final.away.uncertain,{attempts:2,known:1,xg:.15});
assert.deepEqual(final.away.level,{attempts:1,known:0,xg:0});
assert.deepEqual(final.away.trailing,{attempts:2,known:2,xg:.75+.17});
const reversed=structuredClone(data);
reversed.facts.shots.reverse();reversed.facts.events.reverse();
assert.deepEqual(gameStates(reversed,15),gameStates(data,15));
const multi=structuredClone(data);
multi.facts.events[2].order=80;multi.facts.shots[5].order=80;
assert.deepEqual(gameStates(multi).rows.away.trailing,final.away.trailing); // 0–2 or 1–2 before either goal
const tie=structuredClone(data);
tie.facts.events[2].order=15;tie.facts.shots[5].order=15;
assert.equal(gameStates(tie,15).rows.away.uncertain.attempts,2);
assert.equal(gameStates(tie,15).rows.home.uncertain.attempts,1);
for(const change of [d=>d.facts.events.pop(),d=>d.facts.coverage.timeline=false,d=>d.facts.shots[1].xg=1.1]){
  const broken=structuredClone(data);change(broken);assert.ok(gameStates(broken).reason);
}
const curve=curveData(data),first=curve.goals[0].index;
const html=reviewHtml(data,first,['red','blue'],curve,'');
assert.match(html,/data-match-replay="15"/);
assert.ok(html.includes(`data-goal-frame="${first}"`));
assert.match(html,/Score at cutoff 1–0/);
assert.match(html,/data-review-state="uncertain"/);
assert.match(html,/data-shot="a"/);
assert.doesNotMatch(html,/data-shot="b"/);
assert.match(headerHtml(data,'chances',{selected:15}),/class="centre-score">1–0</);
assert.match(headerHtml(data,'timeline',{selected:20}),/class="centre-score">2–0</);

let matches=0,frames=0,withheld=0;
function reconcile(d,order,rows) {
  for(const side of ['home','away']){
    const shots=d.facts.shots.filter(s=>s.side===side&&!s.own_goal&&s.order<=order);
    const xg=shots.filter(s=>Number.isFinite(s.xg)).map(s=>s.xg);
    const cells=['leading','level','trailing','uncertain'].map(k=>rows[side][k]);
    const sum=k=>cells.reduce((n,row)=>n+row[k],0);
    assert.equal(sum('attempts'),shots.length);
    assert.equal(sum('known'),xg.length);
    assert.ok(Math.abs(sum('xg')-xg.reduce((n,x)=>n+x,0))<1e-9);
  }
}
const broken=structuredClone(final);
broken.home.leading.attempts++;
assert.throws(()=>reconcile(data,Infinity,broken),assert.AssertionError);
for (const d of [data,...(process.argv[2]?readFileSync(process.argv[2],'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[])]) {
  if(!d.facts.coverage.goals_reconcile){assert.ok(gameStates(d).reason);withheld++;continue;}
  matches++;
  for(const order of new Set([0,...d.facts.shots.map(s=>s.order),Infinity])){
    const result=gameStates(d,order);
    assert.equal(result.reason,undefined);
    reconcile(d,order,result.rows);frames++;
  }
}
console.log(`Match review passed · ${matches} matches including synthetic · ${frames} cutoffs · ${withheld} withheld · one extra attempt caught`);
