// One competition scope from clubLineups. Only an identified XI can establish
// both the presence and the absence of a starter. Roles describe this start.
import {esc,fixtureHtml,ROLE_NAMES,POSITION_CODES} from './workspace.mjs';
import {XI_SIZE} from './lineups.mjs';

const groups={both:'Together',first:'A only',second:'B only',neither:'Neither'};
const validId=id=>typeof id==='string' && id.trim()!=='' && id!=='0';
const byStarts=(a,b)=>b.starts-a.starts || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
const knownXg=r=>[r.xgFor,r.xgAgainst].every(x=>Number.isFinite(x)&&x>=0);
const rate=x=>x==null?'—':x.toFixed(2);

// The same slot rules as player_positions.role_of. Only wide midfield needs
// the listed position. Use the exact listing day, never a later or modal role.
export function startRole(p,day,ledger) {
  const slot=p?.slot;
  if(!Number.isInteger(slot)||slot<11)return null;
  if(slot===11)return 'GK';
  const line=Math.floor(slot/10), x=slot%10, outer=[1,2,8,9].includes(x), wide=x===3||x===7;
  if(line===3)return outer?'FB':'CB';
  if(line===5)return outer?'FB':'DM';
  if(line===6||line===7){
    if(!outer)return line===6?'DM':'CM';
    const flat=ledger?.players?.[p.id];
    if(!Array.isArray(flat))return null;
    const listed=[];
    for(let i=0;i<flat.length;i+=2)
      if(ledger.dates?.[flat[i]]===day)listed.push((ledger.codes||POSITION_CODES)[flat[i+1]]);
    if(listed.length!==1||!POSITION_CODES.includes(listed[0]))return null;
    return listed[0]==='DF'?'FB':'W';
  }
  if(line===8)return wide||outer?'W':'AM';
  if(line===9)return wide?'W':'AM';
  if(line===10)return wide||outer?'W':'ST';
  return line===11?'ST':null;
}

function summary(rows) {
  const n=rows.length, xgKnown=rows.filter(row=>knownXg(row.rec)).length;
  const mean=key=>n?rows.reduce((s,r)=>s+r.rec[key],0)/n:null;
  return {n,xgKnown,rows,gf:mean('gf'),ga:mean('ga'),
    xgf:xgKnown===n?mean('xgFor'):null,xga:xgKnown===n?mean('xgAgainst'):null};
}

export function partnerships(view,{first='',second='',asOf,ledger}={}) {
  const records=view.recs.filter(r=>r.fixture.kickoff.slice(0,10)<=asOf);
  const pool=new Map(), eligible=[], excluded=[], seen=new Set(), duplicates=new Set();
  for(const {key} of records){
    if(seen.has(key))duplicates.add(key);
    seen.add(key);
  }
  for(const rec of records) {
    const {starters,fixture}=rec;
    const lineup=new Map(starters.map(p=>[p.id,p]));
    const invalid=starters.length!==XI_SIZE || lineup.size!==XI_SIZE || starters.some(p=>!validId(p.id));
    const issue=duplicates.has(rec.key)?'Repeated fixture':invalid?'Incomplete XI':
      ![rec.gf,rec.ga].every(x=>Number.isInteger(x)&&x>=0)?'Incomplete score':null;
    if(issue){excluded.push({rec,issue});continue;}
    eligible.push({rec,lineup,day:fixture.kickoff.slice(0,10)});
    for(const p of starters){
      const prior=pool.get(p.id);
      pool.set(p.id,{id:p.id,name:p.name||prior?.name||p.id,starts:(prior?.starts||0)+1});
    }
  }
  const players=[...pool.values()].sort(byStarts);
  const base={scope:records.length,n:eligible.length,players,excluded};
  if(players.length<2)return base;
  const a=pool.get(first)||players[0];
  const partners=players.filter(p=>p!==a).map(p=>({...p,
    shared:eligible.filter(m=>m.lineup.has(a.id)&&m.lineup.has(p.id)).length}))
    .sort((x,y)=>y.shared-x.shared||byStarts(x,y));
  const b=partners.find(p=>p.id===second)||partners[0];
  const buckets={both:[],first:[],second:[],neither:[]}, shapes=new Map();
  for(const {rec,lineup,day} of eligible){
    const left=lineup.get(a.id),right=lineup.get(b.id);
    const key=left?(right?'both':'first'):(right?'second':'neither');
    const row={rec,left:startRole(left,day,ledger),right:startRole(right,day,ledger)};
    buckets[key].push(row);
    if(key==='both'){
      const parts=[rec.formation,row.left,row.right], group=JSON.stringify(parts);
      if(!shapes.has(group))shapes.set(group,{parts,rows:[]});
      shapes.get(group).rows.push(row);
    }
  }
  const structures=[...shapes.values()].map(s=>({...summary(s.rows),parts:s.parts}))
    .sort((x,y)=>y.n-x.n||JSON.stringify(x.parts).localeCompare(JSON.stringify(y.parts)));
  return {...base,a,b,partners,structures,
    changed:Boolean((first&&a.id!==first)||(second&&b.id!==second)),
    splits:Object.entries(buckets).map(([key,rows])=>({key,...summary(rows)}))};
}

const role=code=>code?`<abbr title="${esc(ROLE_NAMES[code])}">${code}</abbr>`:'—';

export function partnershipsHtml(view,ctx) {
  const v=partnerships(view,ctx), {a,b}=v;
  const heading='<h2>Player partnerships</h2>';
  if(!a)return `<section class="panel" id="pair-panel">${heading}<p class="note">No complete starting XIs with a score in ${v.scope} matches in this scope.</p></section>`;
  const playerName=p=>v.players.some(t=>p.id!==t.id&&t.name===p.name)?p.name+' · '+p.id:p.name;
  const select=(id,letter,list,p)=>`<div>
    <label for="pair-${id}">Player ${letter}</label>
    <select id="pair-${id}">${list.map(t=>`<option value="${esc(t.id)}"${t.id===p.id?' selected':''}>${esc(playerName(t))} · ${id==='first'?t.starts+' starts':t.shared+' together'}</option>`).join('')}</select>
    <button type="button" class="text-button" data-player="${esc(p.id)}">${esc(playerName(p))} ↗</button></div>`;
  const table=(items,shape=false)=>`<div class="scroll" tabindex="0" role="region" aria-label="${shape?'Shared starts by formation and roles':'Team rates by starting pair'}">
    <table><thead><tr><th>${shape?'Shape · A / B':'Starts'}</th><th>Games</th><th>GF</th><th>GA</th><th>xGF</th><th>xGA</th></tr></thead>
    <tbody>${items.map(g=>`<tr${shape?' data-pair-shape':` data-pair-split="${g.key}"`} data-known="${g.xgKnown}">
      <th scope="row">${shape?`${esc(g.parts[0]||'—')}<small>${role(g.parts[1])} / ${role(g.parts[2])}</small>`:groups[g.key]}</th>
      <td>${g.n}</td><td>${rate(g.gf)}</td><td>${rate(g.ga)}</td><td>${rate(g.xgf)}${g.xgKnown<g.n?`<small>${g.xgKnown}/${g.n}</small>`:''}</td><td>${rate(g.xga)}</td>
    </tr>`).join('')}</tbody></table></div>`;
  const fixtures=({key,rows})=>rows.length?`<details data-pair-group="${key}">
    <summary>${groups[key]||'Excluded'} · ${rows.length}</summary>
    ${rows.slice().reverse().map(({rec,left,right,issue})=>{
      const xg=knownXg(rec)?`xG for ${rate(rec.xgFor)} · against ${rate(rec.xgAgainst)}`:'xG unavailable';
      const roles=[key==='both'||key==='first'?'A '+(left||'—'):'',key==='both'||key==='second'?'B '+(right||'—'):''].filter(Boolean);
      const metadata=issue?[issue]:[rec.formation||'Unknown shape',...roles,xg];
      return `<button type="button" class="fixture-link" data-centre="${esc(rec.key)}" data-centre-comp="${esc(rec.fixture.competition)}">
        ${fixtureHtml(rec.fixture,ctx.label(rec.fixture.competition),{badge:ctx.badge,metadata})}</button>`;
    }).join('')}</details>`:'';
  return `<section class="panel" id="pair-panel" data-first="${esc(a.id)}" data-second="${esc(b.id)}">
    <div class="home-section-head">${heading}<span class="note">${v.n}/${v.scope} matches with a full XI and score</span></div>
    ${v.changed?'<p class="note" role="status">The saved pair is unavailable here. Showing an eligible pair.</p>':''}
    <div class="pair-chooser">${select('first','A',v.players,a)}${select('second','B',v.partners,b)}</div>
    <h3>${esc(view.team)} per game</h3>
    ${table(v.splits)}
    <p class="note">Full games grouped by who started. A player could have come on later or been outside the squad. These figures describe team results, without measuring shared minutes or player impact.</p>
    ${v.splits.some(g=>g.n!==g.xgKnown)?'<p class="note">xG requires both teams in every game. Fractions show games with complete xG.</p>':''}
    ${v.structures.length?`<h3>Shared starts by formation</h3>${table(v.structures,true)}
      <p class="note">Roles for A / B are inferred from starting slots. A dash means the formation or role is unknown.</p>`:'<p class="note">No shared starts in these lineups.</p>'}
    <h3>Open a match</h3>
    ${v.splits.map(fixtures).join('')}${fixtures({key:'excluded',rows:v.excluded})}
  </section>`;
}
