// Optional argument is the directory of smoke renderer inputs.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {roundOpponents,routesHtml,tieEvidence} from '../scripts/webapp/knockout-routes.mjs';

const pick='A',comp='English League Cup';
const input={P:{names:['B','C'],worlds:20,rounds:['SF','F'],teams:{A:{
  SF:{top:[[0,1,.5]]},F:{top:[[1,.3,.667],[0,.1,.5]],other:[.1,.5,2]}}}},
  pick,kind:'cup',spec:{stages:[['F','Final']]},block:{competition:comp,worlds:20,teams:[{team:'A',p_sf:1,p_f:.5,p_win:.3}]},
  fixtures:[],ctx:{stage:'F',opponent:'C'}};
const round=roundOpponents(input.P,pick,'F',input.block);
// 10 finals among 20 seasons. Against C, 4 wins and 2 losses in 6 meetings.
assert.equal(round.count,10);
assert.equal(round.plays,.5);
assert.deepEqual(round.opponents.map(row=>row.meetings),[6,2,2]);
assert.deepEqual(round.opponents.map(row=>row.ifPlaying),[.6,.2,.2]);
const markup=routesHtml(input);
assert.match(markup,/data-stage="SF"/); // trimmed from overview
assert.match(markup,/data-ko-meet>30.0%/);
assert.match(markup,/data-ko-through>66.7%/);
assert.match(markup,/data-ko-exit>10.0%/);
assert.doesNotMatch(markup,/data-centre=/);
const pooled=routesHtml({...input,ctx:{stage:'F',opponent:'@other'}});
assert.match(pooled,/Pooled opponents/);
assert.match(pooled,/data-ko-through>50.0%/);
assert.match(pooled,/2 other clubs/);
assert.doesNotMatch(pooled,/data-centre=/);
const legacy=structuredClone(input);
legacy.P.teams.A.F.top[0][0]='C';
assert.equal(routesHtml(legacy),markup);
assert.match(routesHtml({...input,ctx:{stage:'F',opponent:'retired'}}),/selection is unavailable/);

const leg1={competition:comp,away:'A',home:'B',kickoff:'2027-01-13 19:45:00',result:[2,1]};
const leg2={competition:comp,home:'A',away:'B',kickoff:'2027-02-02 20:00:00',p_occurs:1};
const semi={...input,ctx:{stage:'SF'},fixtures:[leg2,leg1,{...leg1,competition:'Premier League'}]};
const sf=roundOpponents(input.P,pick,'SF');
const evidence=t=>tieEvidence(t,'SF',sf);
assert.deepEqual(evidence(semi).aggregate,[1,2]);
assert.equal(evidence(semi).complete,false);
const semiHtml=routesHtml(semi);
assert.match(semiHtml,/data-ko-aggregate><b>Aggregate 1–2/);
assert.match(semiHtml,/data-centre="B\|A\|2027-01-13"/);
assert.match(semiHtml,/data-centre="A\|B\|2027-02-02"/);
assert.match(semiHtml,/Confirmed fixture/);
assert.equal(evidence({...semi,fixtures:[leg2]}).aggregate,undefined);
const tied=evidence({...semi,fixtures:[leg1,{...leg2,result:[2,1],outcome:'penalties'}]});
assert.deepEqual(tied.aggregate,[3,3]);
assert.equal(tied.complete,true);
assert.ok(evidence({...semi,fixtures:[leg1,leg1]}).warning);
assert.ok(evidence({...semi,fixtures:[leg1,{...leg2,result:[-1,2]}]}).warning);
assert.equal(evidence({...semi,fixtures:[{...leg2,p_occurs:.9}]}).legs.length,0);

const european={...semi,kind:'uefa',ctx:{handover:{playing:[{label:'SF',drawn:true,leg1:'2027-01-13'}]}},
  fixtures:[leg2,leg1,{...leg1,round:7,kickoff:'2026-11-03 20:00:00'}]};
assert.deepEqual(evidence(european).aggregate,[1,2]);
assert.equal(evidence({...european,fixtures:[european.fixtures.at(-1)]}).legs.length,0);
assert.equal(evidence({...european,ctx:{handover:{playing:[{label:'SF',drawn:false}]}}}).legs.length,0);

// A bye makes an entrant's reach larger than its chance of playing.
const bye=structuredClone(input);
bye.P.teams.A.SF.top=[[0,.8,.375]];
bye.block.bye_slots={SF:1};
assert.equal(roundOpponents(bye.P,pick,'SF',bye.block).plays,.8);
bye.block.bye_slots={};
assert.ok(roundOpponents(bye.P,pick,'SF',bye.block).reason);

const mutations=[
 d=>d.P.worlds=0, d=>d.P.worlds=19, d=>d.P.teams.A.F.top[1][0]=1,
 d=>d.P.teams.A.F.top[0][0]=21, d=>d.P.teams.A.F.top[0][1]=0,
 d=>d.P.teams.A.F.other[2]=3, d=>d.P.teams.A.F.top[0][2]=1.01,
 d=>d.P.teams.A.F.top[0][2]=.7, d=>d.block.teams[0].p_f=.2,
 d=>d.P.teams.A.F.top[0][1]=1, d=>d.P.names[0]='A',
 d=>d.P.teams.A.F.other=null, d=>d.P.teams.A.F.top[0][2]=.5
];
for(const mutate of mutations) {
  const bad=structuredClone(input);mutate(bad);
  const html=routesHtml(bad);
  assert.match(html,/role="alert"/);
  assert.doesNotMatch(html,/data-ko-through|NaN|Infinity/);
}
console.log(`Knockout routes passed · aggregate states, pooled and legacy opponents, UEFA rematches · ${mutations.length} faults rejected`);

if(process.argv[2]){
  const load=file=>JSON.parse(readFileSync(`${process.argv[2]}/${file}.json`,'utf8'));
  const projection=load('projection'),paths=load('paths'),agenda=load('match-centre').agenda.fixtures;
  let rounds=0, meetings=0, confirmed=0;
  for(const [kind,blocks,bucket] of [['uefa',projection.uefa,paths.competitions],['cup',projection.cups,paths.cups]]){
    for(const block of blocks){
      const P=bucket[block.competition];
      if(!P)continue;
      const fixtures=agenda.filter(f=>f.competition===block.competition);
      const ctx={handover:projection.handover?.find(h=>h.competition===block.competition)};
      for(const t of block.teams){
        for(const [key,raw] of Object.entries(P.teams[t.team]||{})){
          const result=roundOpponents(P,t.team,key,block);
          assert.ok(!result.reason,block.competition+' '+t.team+' '+key+' '+result.reason);
          const advance=result.opponents.reduce((sum,row)=>sum+row.meet*row.through,0);
          const stage=P.rounds[P.rounds.indexOf(key)+1]||'win';
          const expected=t['p_'+stage.toLowerCase()]-(key==='PO'?t.p_top8:0);
          // Reach includes byes in a cup. No such difference in UEFA
          // knockouts after removing the play-off exemption.
          assert.ok(kind==='cup'?advance<=expected+.001:Math.abs(advance-expected)<.001);
          assert.ok(Math.abs(result.opponents.reduce((s,r)=>s+r.ifPlaying,0)-1)<1e-10);
          const tie=tieEvidence({P,block,kind,pick:t.team,fixtures,ctx},key,result);
          if(tie.legs.length){
            assert.equal(raw.top.length,1);
            assert.equal(raw.top[0][1],1);
            assert.ok(tie.legs.every(f=>fixtures.includes(f)&&(!f.p_occurs||f.p_occurs===1)));
            confirmed++;
          }
          rounds++;meetings+=result.opponents.length;
        }
      }
    }
  }
  console.log(`Knockout records · ${rounds} club rounds · ${meetings} opponent rows · ${confirmed} paired to stored fixtures`);
}
