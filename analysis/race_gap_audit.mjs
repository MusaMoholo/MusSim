// Exhaustively score a small league. Compare each UK day's marginal against
// the chart without using its convolution, signs, date grouping or quantiles.
import assert from 'node:assert/strict';
import {gapPath} from '../scripts/webapp/scenario-run-in.mjs';

const competition='Spanish La Liga';
const block={competition,teams:[
  {team:'A',now:{pl:1,pts:3}}, {team:'B',now:{pl:2,pts:1}}, {team:'C',now:{pl:1,pts:1}}
]};
const game=(home,away,kickoff,h1,d,round)=>({home,away,kickoff,round,ladder:{h1,d,a1:1-h1-d}});
const games=[game('A','C','2027-03-27 18:00:00',.65,.2,2),
  game('B','A','2027-03-28 00:15:00',.51,.29,3), // still Saturday in London
  game('C','B','2027-03-28T23:15:00Z',.46,.32,4), // Monday after BST starts
  game('C','A','2027-04-01 20:00:00',.2,.27,4)];
const gw={fixtures:games.slice().reverse()};
const path=gapPath(block,gw,'A','B');
assert.deepEqual(path.map(p=>[p.day,p.played,p.rivalPlayed,p.games.length]),
  [[null,1,2,0],['2027-03-27',3,3,2],['2027-03-29',3,4,1],['2027-04-01',4,4,1]]);
for (const [k,count] of [0,2,3,4].entries()) {
  const worlds=[];
  for(let n=0;n<3**count;n++){
    const scores={A:3,B:1,C:1};
    let weight=1;
    for(let j=0;j<count;j++){
      const {home,away,ladder}=games[j], result=Math.floor(n/3**j)%3;
      weight*=[ladder.h1,ladder.d,ladder.a1][result];
      if(result===1){scores[home]++; scores[away]++;}
      else scores[result===0?home:away]+=3;
    }
    worlds.push({gap:scores.A-scores.B,weight});
  }
  const cdf=x=>worlds.reduce((s,w)=>s+(w.gap<=x?w.weight:0),0);
  const pt=path[k];
  assert.ok(Math.abs(pt.mean-worlds.reduce((s,w)=>s+w.gap*w.weight,0))<1e-9,'Expected gap on '+pt.day);
  for (const [x,p] of [[pt.low,.1],[pt.high,.9]])
    assert.ok(cdf(x)>=p-1e-12 && cdf(x-1)<p-1e-12,'Quantile on '+pt.day);
}
const reverse=gapPath(block,gw,'B','A');
path.forEach((pt,k)=>assert.ok(Math.abs(pt.mean+reverse[k].mean)<1e-9));
assert.throws(()=>gapPath(block,gw,'A','A'),/different/);
for(const change of [fs=>fs.pop(), fs=>fs.push(fs[0]), fs=>fs[1].kickoff='', fs=>fs[0].ladder.d=2]){
  const bad=structuredClone(gw);
  change(bad.fixtures);
  assert.throws(()=>gapPath(block,bad,'A','B'),/incomplete|repeated|kickoff|probabilities/);
}
console.log('Gap path passed across 118 score combinations, UK dates, shared fixtures, missing and invalid inputs.');
