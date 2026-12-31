// Paths store round marginals. Never multiply adjacent rounds to make up
// joint routes, or assign the pooled opponents' share to a particular club.
import {esc, fixtureHtml, fixtureInstant, pct as percent} from './workspace.mjs';
import {fixtureKey} from './match-centre.mjs';

const otherKey='@other';
const probability=p=>Number.isFinite(p)&&p>=0&&p<=1;
const stageNames={PO:'Knockout play-off',R64:'Round of 64',R32:'Round of 32',R16:'Round of 16',QF:'Quarter-final',SF:'Semi-final',F:'Final'};
// Same two-leg rounds as cup_bracket.CUP_RULES and uefa_bracket.STAGE_SHAPE.
const doubleSemis=new Set(['English League Cup','Spanish Copa del Rey','Italian Coppa Italia']);
const isTwoLeg=(kind,comp,key)=>kind==='uefa'?['PO','R16','QF','SF'].includes(key):key==='SF'&&doubleSemis.has(comp);
const error=reason=>({reason,opponents:[]});

// A meeting is stored to 4 places, passage given a meeting to 3. Report
// counts only when the number of simulated meetings is uniquely determined.
function support(p,worlds) {
  if(!Number.isSafeInteger(worlds)||worlds<=0)return null;
  const min=Math.ceil((p-.00005)*worlds-1e-9), max=Math.floor((p+.00005)*worlds+1e-9);
  return min===max?min:null;
}
export function roundOpponents(P,pick,key,block) {
  const raw=P?.teams?.[pick]?.[key];
  if(!raw)return error('No opponent detail retained for this round.');
  const invalid=()=>error('Inconsistent opponent data. Conditional chances unavailable.');
  if(!Array.isArray(raw.top)||raw.top.length===0||
    (P.worlds!=null&&(!Number.isSafeInteger(P.worlds)||P.worlds<=0)))return invalid();
  if(block?.worlds!=null&&P.worlds!=null&&block.worlds!==P.worlds)return invalid();
  const opponents=[], seen=new Set([pick,otherKey]);
  for(const row of raw.top) {
    if(!Array.isArray(row)||row.length!==3)return invalid();
    const [ref,meet,through]=row;
    const name=Number.isInteger(ref)&&ref>=0?P.names?.[ref]:ref;
    if(typeof name!=='string'||!name.trim()||seen.has(name))return invalid();
    seen.add(name);
    opponents.push({key:name,name,meet,through});
  }
  if(raw.other!=null) {
    if(!Array.isArray(raw.other)||raw.other.length!==3)return invalid();
    const [meet,through,count]=raw.other;
    if(!Number.isSafeInteger(count)||count<1)return invalid();
    opponents.push({key:otherKey,name:count+' other '+(count===1?'club':'clubs'),meet,through,count});
  }
  for(const row of opponents){
    if(!probability(row.meet)||!probability(row.through))return invalid();
    row.meetings=support(row.meet,P.worlds);
    if(row.meet===0)return error('A meeting has no measurable support. Conditional chances unavailable.');
    if(row.meetings!==null&&(row.meetings<(row.count||1)||
       Math.abs(Math.round(row.through*row.meetings)/row.meetings-row.through)>.000500001))return invalid();
    if(P.worlds && Math.abs(Math.round(row.meet*P.worlds)/P.worlds-row.meet)>.000050001)return invalid();
  }
  const count=opponents.every(row=>row.meetings!==null)?opponents.reduce((n,row)=>n+row.meetings,0):null;
  const plays=count!==null?count/P.worlds:opponents.reduce((x,row)=>x+row.meet,0);
  if(!(plays>0)||plays>1+1e-12)return invalid();
  // Check the denominator against independent reach data. In a cup with
  // byes, teams can reach a round without playing it. Older cups omit byes.
  const team=block?.teams?.find(t=>t.team===pick);
  const reach=key==='PO'?team?.p_mid??team?.p_po:team?.['p_'+key.toLowerCase()];
  const canSkip=key!=='F'&&!Number.isInteger(block?.rounds)&&(!block?.bye_slots||block.bye_slots[key]);
  const tolerance=(opponents.length+1)*.00005+1e-10;
  if(reach!=null&&(!probability(reach)||plays>reach+tolerance||
      (!canSkip&&plays<reach-tolerance)))return invalid();
  const i=P.rounds?.indexOf(key)??-1;
  const next=i>=0?P.rounds[i+1]:null;
  const target=key==='F'?team?.p_win:next?team?.['p_'+next.toLowerCase()]:null;
  if(target!=null){
    const through=opponents.reduce((s,row)=>s+row.meet*row.through,0);
    const allowed=tolerance+.0005*plays+.00005;
    // Top-eight UEFA clubs reach the last 16 directly. A later cup
    // entry or a bye also bypasses the preceding tie.
    const top8=key==='PO'?team.p_top8:0;
    const exact=!canSkip&&top8!=null&&!block?.late_entrants?.[next];
    if(!probability(target)||top8!=null&&!probability(top8)||through>target+allowed||
        (exact&&Math.abs(through+top8-target)>allowed))return invalid();
  }
  for(const row of opponents)row.ifPlaying=count!==null?row.meetings/count:row.meet/plays;
  return {plays,count,opponents};
}

// The agenda excludes conditional fixtures. A certain model pairing alone is
// insufficient to establish a draw. Require a stored, unambiguous knockout tie.
function namedLegs({kind,block,pick,fixtures,ctx},key,opponent) {
  if(!Array.isArray(fixtures))return [];
  const comp=block.competition, clock=f=>fixtureInstant(f.kickoff,comp);
  const stages=ctx.handover?.playing||[], i=stages.findIndex(stage=>stage.label===key);
  const phaseEnd=kind==='uefa'?Math.max(...fixtures.filter(f=>f.competition===comp&&Number.isInteger(f.round)).map(clock)):-Infinity;
  return fixtures.filter(f=>{
    if(f.competition!==comp||!((f.home===pick&&f.away===opponent)||(f.away===pick&&f.home===opponent)))return false;
    if(typeof f.kickoff!=='string'||!Number.isFinite(clock(f))||(f.p_occurs!=null&&f.p_occurs!==1)||f.stakes_unavailable==='conditional_fixture')return false;
    if(f.stage!=null)return f.stage===key;
    if(typeof f.round==='string'&&/^(?:PR[0-9]*|R[0-9]+|PO|QF|SF|F)$/.test(f.round))return f.round===key;
    if(kind!=='uefa')return true;
    if(f.round!=null||clock(f)<=phaseEnd)return false;
    // UEFA phase and qualifying games can have the same two teams.
    if(i<0)return Number.isFinite(phaseEnd)&&!stages.length;
    const day=f.kickoff.slice(0,10),next=stages[i+1]?.leg1;
    return stages[i].drawn===true&&day>=stages[i].leg1&&(!next||day<next);
  }).sort((a,b)=>clock(a)-clock(b)||a.home.localeCompare(b.home));
}
export function tieEvidence(input,key,round) {
  const {kind,block,pick}=input;
  const two=isTwoLeg(kind,block.competition,key), empty={two,legs:[]};
  const [row]=round.opponents;
  if(round.opponents.length!==1||row.count||row.meet!==1)return empty;
  const legs=namedLegs(input,key,row.name);
  if(!legs.length)return empty;
  const validScore=f=>f.result==null||Array.isArray(f.result)&&f.result.length===2&&f.result.every(v=>Number.isSafeInteger(v)&&v>=0);
  if(legs.length>(two?2:1)||!legs.every(validScore)||legs.length===2&&(
    legs[0].home!==legs[1].away||!legs[0].result&&legs[1].result||
    fixtureInstant(legs[0].kickoff,block.competition)>=fixtureInstant(legs[1].kickoff,block.competition)))
    return {...empty,warning:'Fixture order or scores are inconsistent. Tie status unavailable.'};
  const done=legs.filter(f=>f.result);
  const state={two,legs,complete:done.length===(two?2:1)};
  if(two&&done.length&&(legs.length===2||legs[0].leg===1)){
    state.aggregate=[0,0];
    for(const f of done) {
      const own=f.home===pick?0:1;
      state.aggregate[0]+=f.result[own];state.aggregate[1]+=f.result[1-own];
    }
  }
  return state;
}

function tieHtml(input,stage,selected) {
  const {pick,block,ctx}=input, {badge=()=>'',label=c=>c,pct=percent}=ctx;
  const {two,legs,aggregate,complete,warning}=stage.tie;
  const named=!selected.count;
  const match=legs.length>0?(complete?'Played':'Confirmed fixture'):
    !named?'Pooled opponents':selected.meet===1?'Unverified pairing':'Possible tie';
  const format=two?'Two legs':'One match';
  const fixtures=legs.map((f,i)=>{
    const metadata=two&&legs.length===2?['Leg '+(i+1)]:[];
    return `<button class="fixture-link" data-centre="${esc(fixtureKey(f))}" data-centre-comp="${esc(block.competition)}">${fixtureHtml(f,label(block.competition),{badge,metadata})}</button>`;
  }).join('');
  let progress='';
  if(aggregate){
    const difference=aggregate[0]-aggregate[1];
    const situation=difference>0?'lead by '+difference:difference<0?'trail by '+(-difference):'are level';
    progress=`<p data-ko-aggregate><b>Aggregate ${aggregate.join('–')}</b> · ${esc(pick)} ${situation} ${complete?'after both legs':'after leg one'}.${complete&&!difference?' A shootout is outside this score.':''}</p>`;
  } else if(two&&legs.length===1){
    progress='<p class="note">One leg listed. No complete aggregate available.</p>';
  }
  const advance=stage.key==='F'?'Win final':'Go through';
  const support=selected.meetings===null?'Meeting counts unavailable.':`${selected.meetings.toLocaleString('en-GB')} of ${input.P.worlds.toLocaleString('en-GB')} simulations include this ${named?'tie':'group'}.`;
  return `<div class="ko-detail" aria-live="polite">
    <div class="eyebrow">${match} · ${format}</div>
    <h2>${badge(pick)}${esc(pick)} <span>vs</span> ${named?badge(selected.name):''}${esc(selected.name)}</h2>
    ${warning?`<p class="note zbad" role="alert">${warning}</p>`:''}
    ${fixtures}${progress}
    <div class="ko-rates">
      <div>Meet overall<strong data-ko-meet>${pct(selected.meet)}</strong></div>
      <div>${advance} if paired<strong data-ko-through>${pct(selected.through)}</strong></div>
      <div>Exit here vs ${named?'this club':'this group'}<strong data-ko-exit>${pct(selected.meet*(1-selected.through))}</strong></div>
    </div>
    <p class="note">${support} Advancement uses meetings only. Exit uses all simulations.${named?'':' The group has no individual split.'}</p>
  </div>`;
}
export function routesHtml(input) {
  const {P,pick,spec,block,kind,ctx}=input, {stage='',opponent='',pct=percent,badge=()=>''}=ctx;
  const path=P?.teams?.[pick];
  if(!path)return '<p class="note">No round detail for this club.</p>';
  const names=new Map(spec.stages);
  // The overview funnel omits stages already reached with certainty. Paths
  // can still name the opponents in those rounds, including upcoming legs.
  const order=P.rounds||(kind==='cup'?block.rounds:[...names.keys()]);
  const stages=order.filter(key=>Object.hasOwn(path,key)).map(key=>{
    const round=roundOpponents(P,pick,key,block);
    return {key,name:stageNames[key]||names.get(key)||key,round,tie:tieEvidence(input,key,round)};
  });
  if(!stages.length)return '<p class="note">No retained opponents for this club.</p>';
  const current=stages.find(s=>s.key===stage)||stages.find(s=>s.tie.legs.length&&!s.tie.complete)||stages.find(s=>!s.tie.complete)||stages.at(-1);
  const controls=stages.map(s=>`<button class="ghost" data-stage="${esc(s.key)}" aria-pressed="${s===current}" aria-label="${esc(s.name)} · ${s.round.reason?'unavailable':pct(s.round.plays)}">
    ${esc(s.key)}<b>${s.round.reason?'—':pct(s.round.plays)}</b></button>`).join('');
  const {round}=current;
  const stale=stage&&current.key!==stage||opponent&&!round.opponents.some(row=>row.key===opponent);
  const selected=round.opponents.find(row=>row.key===opponent)||round.opponents[0];
  const opponents=round.opponents.map(row=>`<button class="ghost" data-opponent="${esc(row.key)}" aria-pressed="${selected===row}">
    <span>${row.count?'':badge(row.name)}${esc(row.name)}</span><b>${pct(row.ifPlaying)}</b></button>`).join('');
  const invalid=stages.filter(s=>s.round.reason).map(s=>s.key);
  const warning=invalid.length?`<p role="alert" class="note zbad">Round data unavailable for ${invalid.map(esc).join(', ')}. Check the stored forecast.</p>`:'';
  return `<section class="ko-routes" aria-label="Knockout route">
    <h3>Chance of playing each round</h3>
    <div class="ko-stages">${controls}</div>${warning}
    ${stale?'<p class="note" role="status">That selection is unavailable here. Showing a retained pairing.</p>':''}
    <h2>${esc(current.name)}</h2>
    ${round.reason?`<p class="note">${esc(round.reason)}</p>`:`<div class="ko-split">
      <div class="ko-pairs"><p class="note">Opponent if ${esc(pick)} play this round</p>${opponents}</div>
      ${tieHtml(input,current,selected)}
    </div>`}
    <p class="note">Each round stands alone. Picking a tie does not change later draws. Only rounds with retained opponents appear.</p>
  </section>`;
}
