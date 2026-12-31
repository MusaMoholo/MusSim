// node analysis/partnerships_audit.mjs [club-lineups.json [position-ledger.json]]
// The optional response is a retained /api/lineups?team=… snapshot.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {clubLineups} from '../scripts/webapp/lineups.mjs';
import {partnerships,partnershipsHtml,startRole} from '../scripts/webapp/partnerships.mjs';

const near=(value,expected)=>expected===null?assert.equal(value,null):
  assert.ok(Number.isFinite(value)&&Math.abs(value-expected)<1e-10,`${value} vs ${expected}`);
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const counts=['both','first','second','neither'];

// Independent reference reads the team side and the two corresponding raw
// score/xG positions. Unknown starter flags never establish an appearance.
function reconcile(raw,view,team,ctx) {
  const v=partnerships(view,ctx), sets=counts.map(()=>[]);
  assert.equal(v.a.id,ctx.first);assert.equal(v.b.id,ctx.second);
  for(const m of raw.matches){
    const f=m.fixture, side=f.home===team?'home':'away', i=side==='home'?0:1;
    if(f.kickoff.slice(0,10)>ctx.asOf||!f.result)continue;
    const ids=m.players.filter(p=>p.side===side&&p.starter===true).map(p=>p.id);
    if(ids.length!==11||new Set(ids).size!==11||ids.some(id=>!id||id==='0'))continue;
    const a=ids.includes(ctx.first),b=ids.includes(ctx.second);
    const xg=f.xg?.length===2 && f.xg.every(x=>Number.isFinite(x)&&x>=0)?f.xg:null;
    sets[a?(b?0:1):(b?2:3)].push({id:f.id,gf:f.result[i],ga:f.result[1-i],xgf:xg?.[i],xga:xg?.[1-i]});
  }
  for(const [i,key] of counts.entries()){
    const row=v.splits.find(r=>r.key===key), expected=sets[i], n=expected.length;
    assert.equal(row.n,n);
    assert.deepEqual(row.rows.map(r=>r.rec.id).sort(),expected.map(f=>f.id).sort());
    assert.equal(row.xgKnown,expected.filter(f=>f.xgf!=null).length);
    for(const field of ['gf','ga','xgf','xga']){
      const values=expected.map(f=>f[field]);
      near(row[field],n&&values.every(Number.isFinite)?values.reduce((a,b)=>a+b,0)/n:null);
    }
  }
  assert.equal(v.n,sets.flat().length);
  assert.equal(v.scope,v.n+v.excluded.length);
  assert.deepEqual(v.structures.flatMap(s=>s.rows.map(r=>r.rec.id)).sort(),sets[0].map(r=>r.id).sort());
  return v;
}

const team='Home', first='101', second='110', asOf='2026-01-10', ctx={asOf,first,second,label:x=>x,badge:()=>''};
const raw={as_of:'2026-01-12',matches:[]};
for(const [i,bits] of [3,3,3,2,2,1,0,1,2,3,3].entries()){
  const side=i%2?'away':'home', other='Other '+i;
  const ids=[...(bits&2?[first]:[]),...(bits&1?[second]:[])];
  while(ids.length<11)ids.push(String(1000+ids.length));
  if(i===7)ids.pop();if(i===8)ids[9]=ids[10];if(i===9)ids[4]='';
  const players=ids.map(id=>({side,id,name:id===first||id===second?'Same <label>':id,starter:true,slot:i===2?null:id===first?34:103}));
  for(const id of [first,second])if(!ids.includes(id))players.push({side,id,name:id,starter:false,minutes:54});
  players.push({side:i%2?'home':'away',id:'3000',name:'Opponent',starter:true});
  const day='2026-01-'+String(i+1).padStart(2,'0');
  raw.matches.push({players,formations:{[side]:i===2?null:'4-3-3'},fixture:{
    id:String(i),competition:'English Premier League',kickoff:day+' 17:00:00',
    home:i%2?other:team,away:i%2?team:other,result:[i,1],xg:i===3?[1,null]:[0,1.2]}});
}
const view=clubLineups(raw,team);
const out=reconcile(raw,view,team,ctx);
assert.deepEqual(out.splits.map(s=>s.n),[3,2,1,1]);
assert.deepEqual(out.structures.map(s=>[s.n,...s.parts]),[[2,'4-3-3','CB','W'],[1,null,null,null]]);
assert.equal(out.scope,10);
assert.equal(out.splits[1].xgKnown,1);
const html=partnershipsHtml(view,ctx);
assert.ok(html.includes('Same &lt;label> · 101')&&html.includes('Same &lt;label> · 110'));
assert.equal((html.match(/data-centre="/g)||[]).length,10);
assert.ok(!html.includes('Other 10')&&!html.includes('Opponent'));
assert.equal(partnerships(view,{...ctx,second:first}).changed,true);
assert.ok(partnershipsHtml({recs:[]},ctx).includes('No complete starting XIs'));

// A wide slot is ambiguous without a position on that exact day.
const ledger={dates:['2026-01-02','2026-01-06'],players:{101:[0,1,1,2]}}, p={slot:71,id:first};
assert.equal(startRole(p,'2026-01-01',ledger),null);
assert.equal(startRole(p,'2026-01-02',ledger),'FB');
assert.equal(startRole(p,'2026-01-06',ledger),'W');
assert.equal(startRole(p,'2026-01-02'),null);
assert.equal(startRole({id:first,slot:null},'2026-01-02',ledger),null);

// Inject a side reversal that leaves the fixture population unchanged.
const bad=structuredClone(view);
bad.recs[1].xgFor=bad.recs[1].xgAgainst;
assert.throws(()=>reconcile(raw,bad,team,ctx),assert.AssertionError);

let pairs=0,roles=0;
if(process.argv[2]){
  const data=read(process.argv[2]), team=data.scope.team, actual=clubLineups(data,team);
  const loaded=process.argv[3]?read(process.argv[3]):null, ledger=loaded?.ledger||loaded;
  const options={asOf:data.as_of,ledger};
  const {players}=partnerships(actual,options);
  assert.ok(players.length>=11);
  for(const [i,a] of players.entries())for(const b of players.slice(i+1)){
    reconcile(data,actual,team,{...options,first:a.id,second:b.id});pairs++;
  }
  if(ledger)for(const rec of actual.recs)for(const p of rec.starters){
    const day=rec.fixture.kickoff.slice(0,10), stored=ledger.roles?.[p.id]||[];
    const k=stored.findIndex((v,j)=>j%2===0&&ledger.dates[v]===day);
    if(k<0||p.slot==null)continue;
    assert.equal(startRole(p,day,ledger),ledger.role_codes[stored[k+1]]);roles++;
  }
}
console.log('Partnerships passed. Exact XI splits, dated roles, strict xG, side-reversal fault caught.'+(pairs?` ${pairs} retained pairs and ${roles} role checks.`:''));
