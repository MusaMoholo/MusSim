// Match evidence views/selectors. Source normalization and cutoff gates live on the read server.
import {esc,pct,kickoffLabel,followingScope,clubId,fixtureInstant,fixtureHtml,fixtureSentence,shortTeamName,teamCode,POSITION_NAMES} from './workspace.mjs';
import {H2H_LIMIT,VENUE_LIMIT,venueSummary,restDays} from './head-to-head.mjs';
export const SECTIONS=[['preview','Preview'],['timeline','Timeline'],['chances','Chances'],['stats','Stats'],['impact','Season impact']];
export const fixtureKey=f=>[f.home,f.away,f.kickoff.slice(0,10)].join('|');
export const ukDay=(value,competition='')=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(fixtureInstant(value,competition)));
export function agendaRows(result,data,players,badges,following,options={}){
 const {period='week',competition='all',scope='all',date=''}=options,cutoff=result.as_of,follow=followingScope(result,players,following,badges);
 const shift=days=>new Date(Date.parse(cutoff+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
 return (data?.fixtures||[]).filter(f=>{
  const day=f.kickoff.slice(0,10);
  if(competition!=='all'&&f.competition!==competition)return false;
  if(scope==='following'&&(!follow.active||!(follow.clubs.has(clubId(f.home,badges))||follow.clubs.has(clubId(f.away,badges))||follow.races.some(r=>r.competition===f.competition))))return false;
  if(period==='day')return ukDay(f.kickoff,f.competition)===date;
  if(period==='recent')return Boolean(f.result)&&day<=cutoff&&day>shift(-7);
  return !f.result&&day>cutoff&&(period==='season'||day<=shift(period==='month'?30:7));
 }).sort((a,b)=>fixtureInstant(a.kickoff,a.competition)-fixtureInstant(b.kickoff,b.competition)||a.competition.localeCompare(b.competition)||a.home.localeCompare(b.home)||a.away.localeCompare(b.away));
}
export function replayFrames(facts){
 const times=new Map([[0,{order:0,label:'Start'}]]);
 for(const row of [...(facts?.events||[]),...(facts?.shots||[])])times.set(row.order,{order:row.order,label:row.label});
 return [...times.values()].sort((a,b)=>a.order-b.order);
}
export function atFrame(facts,order=Infinity){
 const events=(facts?.events||[]).filter(e=>e.order<=order),shots=(facts?.shots||[]).filter(s=>s.order<=order),goals=[0,0],xg=[0,0],unknown=[0,0];
 for(const e of events)if(e.type==='Goal'&&e.side)goals[e.side==='home'?0:1]++;
 for(const s of shots)if(!s.own_goal){const i=s.side==='home'?0:1;if(s.xg==null)unknown[i]++;else xg[i]+=s.xg;}
 return {events,shots,goals,xg,unknown};
}
export function eventLabel(e){
 if(e.type==='Substitution')return (e.swap||[]).map(p=>p.name).filter(Boolean).join(' ↔ ')||'Substitution';
 if(e.type==='Card')return [e.player,e.card?e.card+' card':'Card'].filter(Boolean).join(' · ');
 if(e.type==='Goal')return e.player+(e.own_goal?' · own goal':' · goal')+(!e.own_goal&&e.assist?.name?' · assist '+e.assist.name:'');
 return [e.player,e.text||e.type].filter(Boolean).join(' · ');
}
export function headerHtml(data,section,{label=c=>c,badge=()=>'',selected=Infinity}={}){
 const f=data.fixture,coverage=data.facts?.coverage,final=f.result?f.result.join('–'):'v',pens=data.facts?.shootout_score;
 const cutoff=['chances','timeline'].includes(section)&&Number.isFinite(selected)&&validGoalLog(data)&&replayFrames(data.facts).at(-1).order>selected;
 const score=cutoff?atFrame(data.facts,selected).goals.join('–'):final;
 return `<div class="panel centre-header"><div class="home-section-head"><div><div class="eyebrow">MATCH CENTRE</div><h2>${badge(f.home)}<button class="text-button" data-team="${esc(f.home)}">${esc(f.home)}</button> <span class="centre-score">${score}</span> ${badge(f.away)}<button class="text-button" data-team="${esc(f.away)}">${esc(f.away)}</button></h2></div><button class="ghost" id="centre-back">Back to Home</button></div>
 <p class="note"><b>${esc(label(f.competition))}</b> · ${esc(kickoffLabel(f.kickoff,f.competition))} · ${data.mode==='played'?(cutoff?'replay score above · final '+final:'recorded result')+(f.outcome==='afterextratime'?' after extra time':f.outcome==='penalties'?' before shootout':''):'forecast preview'}${pens?' · shootout '+pens.join('–'):''}</p>
 <p class="note">Snapshot ${esc(data.snapshot)} · data through ${esc(data.as_of)}${data.evidence?' · retained match evidence':''}</p>
 ${data.facts?.issues?.length?`<p class="note zbad" role="alert">${data.facts.issues.map(esc).join(' · ')}</p>`:''}
 <div class="centre-coverage">${[['timeline','Events'],['shotmap','Shots'],['lineup','Lineups'],['players','Players']].map(([key,name])=>`<span class="pill ${coverage?.[key]?'on':''}">${name}: ${coverage?.[key]?'covered':data.mode==='preview'?'after play':'unavailable'}</span>`).join('')}</div>
 <div class="row centre-sections"><div><label for="centre-section">Section</label><select id="centre-section">${SECTIONS.map(([id,name])=>`<option value="${id}"${section===id?' selected':''}${data.mode==='preview'&&!['preview','impact'].includes(id)?' disabled':''}>${name}</option>`).join('')}</select></div></div></div>`;
}
export function shotPosition(shot){
 // Source y rises from the lower touchline; SVG y rises down the page.
 // Convert that axis first, then rotate away shots through 180 degrees.
 return shot.side==='away'?{x:105-shot.x,y:shot.y}:{x:shot.x,y:68-shot.y};
}
export function pitchHtml(data,order,colors){
 const shots=atFrame(data.facts,order).shots,positioned=shots.filter(s=>s.x!=null&&s.y!=null),f=data.fixture;
 const marks=positioned.map(s=>{const p=shotPosition(s),assist=s.goal&&!s.own_goal?(data.facts.events||[]).find(e=>e.type==='Goal'&&!e.own_goal&&e.shot_id===s.id&&e.side===s.side)?.assist:null;return `<g data-pitch-x="${p.x}" data-pitch-y="${p.y}" data-shot-side="${s.side}" data-replay-order="${s.order}" data-shot="${esc(s.id)}"${s.order===order?' data-cutoff-shot="true"':''} role="button" tabindex="0" data-keyboard-action="shot" data-tip="${esc('<b>'+esc(s.player)+'</b> · '+s.label+'<br>'+esc(s.own_goal?'Own goal':s.outcome||'Shot')+(assist?.name?'<br>Assist · '+esc(assist.name):'')+' · shot xG '+(s.xg==null?'unavailable':s.xg.toFixed(3)))}"><circle cx="${p.x}" cy="${p.y}" r="${s.goal?1.6:1.1}" fill="${colors[s.side==='home'?0:1]}" stroke="${s.goal?'var(--ink)':'var(--panel)'}" stroke-width="${s.goal?.6:.25}"/><circle cx="${p.x}" cy="${p.y}" r="3" fill="transparent"/></g>`;}).join('');
 return `<p class="note"><b>Shot positions</b> · ${positioned.length}/${shots.length} located · goals outlined · goal assists in tooltips · own goals included</p><div class="pitch-key"><span style="color:${colors[1]}">← ${esc(f.away)} <small>attacks left</small></span><span style="color:${colors[0]}">${esc(f.home)} → <small>attacks right</small></span></div>
 <svg class="match-pitch" viewBox="-3 -3 111 74" role="img" aria-label="Shot positions at replay cutoff; home attacks right, away attacks left"><rect width="105" height="68" rx=".4"/><path d="M-1.8 30.34H0M-1.8 30.34V37.66H0M106.8 30.34H105M106.8 30.34V37.66H105M52.5 0V68M0 13.84H16.5V54.16H0M105 13.84H88.5V54.16H105M0 24.84H5.5V43.16H0M105 24.84H99.5V43.16H105"/><circle cx="52.5" cy="34" r="9.15"/>${marks}</svg>`;
}
export function replayHtml(data,index,colors,breakdown=''){
 if(!data.facts?.coverage.timeline&&!data.facts?.coverage.shotmap)return '<div class="panel"><p class="note">Replay unavailable: no retained events or shot map.</p></div>';
 const frames=replayFrames(data.facts),at=Math.min(Math.max(index,0),frames.length-1),frame=frames[at],value=atFrame(data.facts,frame.order);
 const known=value.xg.map((v,i)=>value.unknown[i]&&!value.shots.some(s=>s.side===reviewSides[i]&&!s.own_goal&&s.xg!=null)?'—':v.toFixed(2));
 const facts=data.facts,score=!facts.coverage.timeline?'Goal events unavailable':(facts.coverage.goals_reconcile?'Score at cutoff':'Recorded goal events')+' '+value.goals.join('–');
 return `<div class="panel" data-match-replay="${frame.order}"><div class="home-section-head"><h2>${esc(frame.label)}${frame.label==='Start'?'':"′"}</h2><span class="note review-clock" role="status">${score} · ${facts.coverage.shotmap?'known shot xG '+known.join('–'):'shot xG unavailable'}</span></div>
 ${value.events.filter(e=>e.order===frame.order&&e.type==='Goal').map(e=>`<p class="note"><b>${esc(data.fixture[e.side]||'Goal')}</b> · ${esc(eventLabel(e))}</p>`).join('')}
 <label for="centre-replay">Replay cutoff · match-minute steps</label><input id="centre-replay" class="replay-slider" type="range" min="0" max="${frames.length-1}" value="${at}" aria-valuetext="${esc(frame.label)} minutes">
 <div class="row"><button class="ghost" data-replay-step="-1"${at===0?' disabled':''}>Previous</button><button class="ghost" data-replay-step="1"${at===frames.length-1?' disabled':''}>Next</button><button class="ghost" data-replay-end${at===frames.length-1?' disabled':''}>Full match</button></div>
 <p class="note">Clock order keeps added time within its half · shootouts excluded · source order within a minute is unknown${value.unknown.some(Boolean)?' · '+value.unknown.join('/')+' home/away shots missing xG':''}</p>
 ${breakdown}<div class="centre-replay-grid"><div>${facts.coverage.shotmap?pitchHtml(data,frame.order,colors):'<p class="note">Shot positions unavailable: no retained shot map.</p>'}</div><div class="centre-event-list"><h3>Events</h3>${value.events.map(e=>`<button class="event-row ${e.type==='Goal'?'event-goal':''}" data-replay-order="${e.order}" data-event="${esc(e.id)}"${e.order===frame.order?' aria-current="step"':''}><b>${esc(e.label)}′</b><span>${esc(eventLabel(e))}</span><small>${esc(e.side?data.fixture[e.side]:'')}</small></button>`).join('')||'<p class="note">No recorded events by this cutoff.</p>'}</div></div></div>`;
}
export function timelineHtml(data,index,colors,options={}){return replayHtml(data,index,colors)+(options.usage||'')+playersHtml(data,options);}
// Starting XI on a pitch, one per side, from the formation slots FotMob lists (each side attacks right from its own view: x runs
// from its goal to the opposing one, y from the player's left to right). Older retained matches have no places and draw nothing.
export const PITCH_W=105,PITCH_H=68;
export function formationBoard(data,side){
 const starters=(data.facts?.players||[]).filter(p=>p.side===side&&p.starter&&Array.isArray(p.at));
 return starters.length>=7?starters.map(p=>({id:p.id,name:p.name,slot:p.slot??null,x:p.at[0]*PITCH_W,y:p.at[1]*PITCH_H,rating:Number.isFinite(p.rating)?p.rating:null,goals:p.goals>0?p.goals:0})):[];
}
export const PITCH_LINES=`<rect x="0" y="0" width="${PITCH_W}" height="${PITCH_H}" rx="1"/><line x1="52.5" y1="0" x2="52.5" y2="${PITCH_H}"/><circle cx="52.5" cy="34" r="9.15"/><rect x="0" y="13.84" width="16.5" height="40.32"/><rect x="${PITCH_W-16.5}" y="13.84" width="16.5" height="40.32"/><rect x="0" y="24.84" width="5.5" height="18.32"/><rect x="${PITCH_W-5.5}" y="24.84" width="5.5" height="18.32"/>`;
export const pitchName=n=>{const last=String(n||'').trim().split(/\s+/).slice(-1)[0]||'';return last.length>11?last.slice(0,10)+'…':last;};
// One pitch of dots ({id,name,slot,x,y,rating,goals?,title?,extra?}; x, y in metres on 105 x 68, attacking right). Match Centre draws one per side and
// the club Lineups view draws its usual XI with it: caption is HTML, aria is text, dot extra is a pre-escaped attribute string.
export function pitchBoardHtml(dots,{caption,aria,ratingColor=null,attrs=''}){
 return `<figure class="fpitch"${attrs}><figcaption>${caption}</figcaption><svg viewBox="-2 -2 ${PITCH_W+4} ${PITCH_H+7}" role="img" aria-label="${esc(aria)}"><g class="fp-lines">${PITCH_LINES}</g>${dots.map(d=>`<g data-pitch-player="${esc(d.id)}" data-slot="${d.slot??''}"${d.extra||''}><title>${d.title!=null?esc(d.title):esc(d.name)+(d.rating!=null?' · rating '+d.rating.toFixed(1):'')+(d.goals?' · '+d.goals+(d.goals===1?' goal':' goals'):'')}</title><circle class="fp-dot" cx="${d.x.toFixed(2)}" cy="${d.y.toFixed(2)}" r="3.6"${d.rating!=null&&ratingColor?` style="--rc:${ratingColor(d.rating)}"`:''}/><text class="fp-rtg" x="${d.x.toFixed(2)}" y="${(d.y+1.1).toFixed(2)}">${d.rating!=null?d.rating.toFixed(1):''}</text><text class="fp-name" x="${d.x.toFixed(2)}" y="${(d.y+7.2).toFixed(2)}">${esc(pitchName(d.name))}</text>${d.goals?`<circle class="fp-goal" cx="${(d.x+3.4).toFixed(2)}" cy="${(d.y-3.4).toFixed(2)}" r="1.6"/>`:''}</g>`).join('')}</svg></figure>`;
}
export function formationHtml(data,{ratingColor=null}={}){
 const f=data.facts;if(!f?.players)return '';
 const boards=['home','away'].map(side=>{
  const dots=formationBoard(data,side);if(!dots.length)return '';
  return pitchBoardHtml(dots,{caption:`<b>${esc(data.fixture[side])}</b>${f.formations?.[side]?' · '+esc(f.formations[side]):''}`,aria:`${data.fixture[side]} starting positions${f.formations?.[side]?', '+f.formations[side]:''}`,ratingColor,attrs:` data-formation-side="${side}"`});
 }).join('');
 return boards?`<div class="centre-formations" data-centre-formations>${boards}</div><p class="note">Starting positions as FotMob lists them · each side attacks right · dot = match rating, name below · gold dot = goals</p>`:'';
}
export function playersHtml(data,{ratingColor=null,positionOf=null}={}){
 if(!data.facts?.coverage.players)return '<div class="panel"><p class="note">Player evidence unavailable for this match.</p></div>';
 const f=data.facts;
 return `<div class="panel centre-players" id="centre-players"><h2>Players & lineups</h2><p class="note"><b>Full-match stats</b> · independent of replay cutoff · xG includes penalties · xA expected assists · RTG FotMob match rating (0–10, provider-computed) · — unavailable · bench minutes are not inferred · goals exclude own goals and shootouts</p>${formationHtml(data,{ratingColor})}<div class="centre-player-grid">${['home','away'].map(side=>`<section><h3>${esc(data.fixture[side])}${f.formations[side]?' · '+esc(f.formations[side]):''}</h3><div class="scroll"><table><thead><tr><th class="team">Player</th><th title="FotMob match rating, 0–10">RTG</th><th>MIN</th><th>Goals</th><th>xG</th><th>Assists</th><th>xA</th><th>Shots</th></tr></thead><tbody>${f.players.filter(p=>p.side===side).sort((a,b)=>Number(b.starter)-Number(a.starter)||a.name.localeCompare(b.name)||a.id.localeCompare(b.id)).map(p=>`<tr data-match-player="${esc(p.id)}"><td class="team"><button class="text-button" data-player="${esc(p.id)}">${esc(p.name)}</button>${positionOf?.(p.id)?` <abbr class="pos" data-pos="${positionOf(p.id)}" title="${esc(POSITION_NAMES[positionOf(p.id)])}">${positionOf(p.id)}</abbr>`:''}<small class="note">${p.starter===true?'<span class="sep"> · </span>Starter':p.starter===false?'<span class="sep"> · </span>Bench':''}</small></td><td data-match-player-rating="${p.rating??''}">${Number.isFinite(p.rating)?`<span class="rtg"${ratingColor?` style="--rc:${ratingColor(p.rating)}"`:''}>${p.rating.toFixed(1)}</span>`:'—'}</td>${['minutes','goals','xg','assists','xa','shots'].map(k=>`<td data-match-player-stat="${k}" data-value="${p[k]??''}">${p[k]==null?'—':['xg','xa'].includes(k)?p[k].toFixed(2):p[k]}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`).join('')}</div></div>`;
}
export function curveData(data,{code=team=>team}={}){
 const facts=data.facts,frames=replayFrames(facts),names=[data.fixture.home,data.fixture.away];
 const goals=(facts?.events||[]).filter(e=>e.type==='Goal'&&['home','away'].includes(e.side)).map(e=>{
  const team=data.fixture[e.side],score=atFrame(facts,e.order).goals.join('–'),scoreLabel=score.replaceAll('–','-')+' · '+names.map(code).join('-'),label=e.label+'′ · '+e.player+(e.own_goal?' · own goal':' · goal')+' · '+team+' · '+scoreLabel;
  return {id:e.id,team,index:frames.findIndex(f=>f.order===e.order),text:score,label,tip:'<b>'+esc(team)+'</b><br>'+esc(e.label)+'′ · '+esc(e.player)+(e.own_goal?' · own goal':' · goal')+(!e.own_goal&&e.assist?.name?'<br>Assist · '+esc(e.assist.name):'')+'<br>'+esc(scoreLabel)};
 });
 return {goals,frames,labels:frames.map((f,i)=>i===0?'Start':i===frames.length-1||i%8===0?f.label:''),
  vals:new Map(names.map((name,i)=>[name,frames.map(f=>atFrame(facts,f.order).xg[i])]))};
}
// The stored match facts already exclude shootouts. A clock label is a
// bucket, not a sequence. Goal events carry the beneficiary, including own
// goals. For a scoring attempt, exclude its resulting goal from prior scores.
const reviewSides = ['home','away'];
const stateRows = [['leading','Leading'],['level','Level'],['trailing','Trailing'],['uncertain','Unclear']];
const newState = () => ({attempts:0,known:0,xg:0});
function validGoalLog(data) {
  const {facts,fixture}=data;
  if(!facts?.coverage?.timeline || !facts.coverage.goals_reconcile || !Array.isArray(fixture.result))return false;
  const goals=facts.events.filter(e=>e.type==='Goal');
  return goals.every(g=>reviewSides.includes(g.side) && Number.isFinite(g.order))
    && reviewSides.every((side,i)=>goals.filter(g=>g.side===side).length===fixture.result[i]);
}
function stateBefore(shot,goals) {
  let gap=0;
  const atMinute=[];
  for(const g of goals) {
    if(g.order<shot.order)gap+=g.side===shot.side?1:-1;
    else if(g.order===shot.order)atMinute.push(g);
  }
  if(shot.goal) {
    // A unique unlinked goal in the same minute for the same side also
    // excludes that goal from the possible pre-shot score. No assist inferred.
    const matches=atMinute.filter(g=>g.side===shot.side && !g.own_goal && (!g.shot_id || g.shot_id===shot.id));
    if(!matches.length)return 'uncertain';
    atMinute.splice(atMinute.indexOf(matches[0]),1);
  }
  // Earliest and latest possible swings when several events have the same
  // minute. Classify only if every feasible pre-shot score gives one state.
  const low=gap-atMinute.filter(g=>g.side!==shot.side).length;
  const high=gap+atMinute.filter(g=>g.side===shot.side).length;
  return low>0?'leading':high<0?'trailing':low===0&&high===0?'level':'uncertain';
}
export function gameStates(data,order=Infinity) {
  const facts=data.facts;
  if(!facts?.coverage?.shotmap)return {reason:'No shot map retained.'};
  if(!validGoalLog(data))return {reason:'A complete goal timeline matching the recorded result is needed.'};
  const goals=facts.events.filter(e=>e.type==='Goal');
  const sideRows=()=>Object.fromEntries([...stateRows.map(([key])=>key),'total'].map(key=>[key,newState()]));
  const rows={home:sideRows(),away:sideRows()};
  for(const shot of facts.shots) {
    if(shot.own_goal||shot.order>order)continue;
    if(!reviewSides.includes(shot.side)||!Number.isFinite(shot.order)||
       (shot.xg!=null&&(!Number.isFinite(shot.xg)||shot.xg<0||shot.xg>1)))
      return {reason:'Invalid attempt data in this snapshot.'};
    const group=rows[shot.side];
    for(const cell of [group[stateBefore(shot,goals)],group.total]) {
      cell.attempts++;
      if(shot.xg!=null){cell.known++;cell.xg+=shot.xg;}
    }
  }
  return {rows};
}
function stateTable(data,frame,colors) {
  const {rows,reason}=gameStates(data,frame.order);
  if(reason)return `<p class="note" role="status">Score breakdown unavailable. ${esc(reason)}</p>`;
  const ambiguous=reviewSides.some(side=>rows[side].uncertain.attempts);
  const headings=reviewSides.map(side=>{
    const name=esc(data.fixture[side]), code=esc(teamCode(data.fixture[side]));
    const short=teamCode(data.fixture.home)!==teamCode(data.fixture.away);
    return `<th colspan="2" scope="colgroup" data-review-side="${side}">${short?`<span class="state-name">${name}</span><abbr class="state-code" title="${name}" aria-label="${name}">${code}</abbr>`:name}</th>`;
  }).join('');
  function cells({attempts,known,xg}) {
    const value=known||!attempts ? xg.toFixed(2) : '—';
    return `<td>${attempts}</td><td>${value}${known<attempts?` <small title="${known} of ${attempts} shots with xG">(${known}/${attempts})</small>`:''}</td>`;
  }
  const body=[...stateRows,['total','All shots']].filter(([key])=>key!=='uncertain'||ambiguous)
    .map(([key,label])=>`<tr data-review-state="${key}" class="state-${key}"><td>${label}</td>${cells(rows.home[key])}${cells(rows.away[key])}</tr>`).join('');
  return `<section class="review-states" style="--home-colour:${colors[0]};--away-colour:${colors[1]}">
    <h3>Score before each attempt</h3>
    <div class="scroll"><table aria-label="Attempts and known shot xG by score at the replay cutoff">
      <thead><tr><th></th>${headings}</tr><tr><th>State</th><th>Shots</th><th>Known xG</th><th>Shots</th><th>Known xG</th></tr></thead>
      <tbody>${body}</tbody></table></div>
    <p class="note">Through the selected minute. ${ambiguous?'Unclear includes shots where same-minute order or a missing goal link could change the state. ':''}${reviewSides.some(s=>rows[s].total.known<rows[s].total.attempts)?'Fractions show shots with xG out of all attempts.':''}</p>
  </section>`;
}
export function reviewHtml(data,index,colors,curve,chart) {
  const at=index>=0?Math.min(index,curve.frames.length-1):curve.frames.length-1;
  const frame=curve.frames[at];
  const missing=data.facts.shots.filter(s=>!s.own_goal&&s.xg==null).length;
  const goals=curve.goals.map(g=>`<button class="ghost" data-goal-frame="${g.index}" aria-label="${esc(g.label)}" aria-pressed="${g.index===at}">${esc(curve.frames[g.index].label)}′ · ${esc(g.text)}</button>`).join('');
  return `<section class="panel"><h2>Chances</h2>
    <p class="note">Full match · known shot xG · penalties included · own goals and shootouts excluded. ${missing?`${missing} ${missing===1?'shot':'shots'} missing xG. `:''}Minutes with events are evenly spaced.</p>
    ${chart}
    ${goals?`<p class="note">Select a goal to replay through that minute. Scores are home–away at the end of the minute.</p><div class="match-goals">${goals}</div>`:''}
    </section>${replayHtml(data,at,colors,stateTable(data,frame,colors))}`;
}
export function wireReview(root,index,go) {
  for(const el of root.querySelectorAll('#lcmatch [data-line-event],[data-goal-frame]')) {
    const target=Number(el.dataset.lineIndex??el.dataset.goalFrame);
    if(el.hasAttribute('data-line-event')) {
      el.setAttribute('role','button');
      el.setAttribute('aria-pressed',String(target===index));
      el.onkeydown=ev=>{
        if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();el.onclick();}
      };
    }
    el.onclick=()=>{
      go(target,true);
      const tip=document.getElementById('vtip');
      if(tip)tip.hidden=true;
      root.querySelector('[data-match-replay]')?.scrollIntoView({block:'start'});
    };
  }
  // The chart scales down on phones. Give each plotted goal a 44px tap
  // target, choosing the closest centre where neighbouring targets overlap.
  const svg=root.querySelector('#lcmatch');
  if(svg)svg.onclick=event=>{
    if(event.target.closest('[data-line-event]'))return;
    let best=null, distance=Infinity;
    for(const marker of svg.querySelectorAll('[data-line-event]')){
      const rect=marker.querySelector('circle').getBoundingClientRect();
      const dx=event.clientX-(rect.left+rect.width/2),dy=event.clientY-(rect.top+rect.height/2);
      if(Math.abs(dx)<=22&&Math.abs(dy)<=22&&dx*dx+dy*dy<distance){
        best=marker;distance=dx*dx+dy*dy;
      }
    }
    best?.onclick();
  };
  const list=root.querySelector('.centre-event-list');
  if(list?.querySelector('[aria-current=step]'))list.scrollTop=list.scrollHeight;
}

export function viewingPlan(rows,selected){
 const choices=rows.filter(f=>selected.has(f.id)).sort((a,b)=>fixtureInstant(a.kickoff,a.competition)-fixtureInstant(b.kickoff,b.competition)||a.id.localeCompare(b.id));
 return choices.map((f,i)=>({...f,clash:choices.some((other,j)=>i!==j&&Math.abs(fixtureInstant(f.kickoff,f.competition)-fixtureInstant(other.kickoff,other.competition))<120*60000)}));
}

// Read the realised outcome from retained pre-match counts/ladder, never fit a new distribution.
export function realisedForecast(data){
 const actual=data.fixture,pre=data.pre_match,f=pre?.fixture;
 if(!actual.result||!f?.ladder)return null;
 const competition=actual.competition||'',cup=/Cup|Copa|Coppa|Pokal|Coupe/.test(competition),unknownBasis=cup&&pre.payload<11&&f.score_basis!=='90min';
 let score=actual.result;
 if(['afterextratime','penalties'].includes(actual.outcome)){
  if(!data.facts?.coverage.timeline||!data.facts.coverage.goals_reconcile)score=null;
  else{score=[0,0];for(const e of data.facts.events)if(e.type==='Goal'&&['FirstHalf','SecondHalf'].includes(e.period)&&e.side)score[e.side==='home'?0:1]++;}
 }
 if(!score||unknownBasis)return {score:null,reason:unknownBasis?'The historical forecast does not establish a 90-minute score basis.':'The recorded final includes extra time; a reconciled event timeline is needed to recover the 90-minute score.'};
 const [h,a]=score,margin=h-a,index=margin>0?0:margin<0?2:1,L=f.ladder;
 const valid=v=>Number.isFinite(v)&&v>=0&&v<=1;
 const outcomeValue=L[['h1','d','a1'][index]],band=margin===0?'d':(margin>0?'h':'a')+Math.min(Math.abs(margin),3),m=Math.abs(margin);
 const marginValue=margin===0?L.d:m>=3?L[band]:L[band]-L[(margin>0?'h':'a')+(m+1)];
 let exact=null,source='not-retained',bound=null,count=null;
 const cap=f.score_cap,grid=f.score_counts,n=f.n;
 const complete=Number.isInteger(cap)&&cap>0&&Number.isInteger(n)&&n>0&&Array.isArray(grid)&&grid.length===cap+1&&grid.every(r=>Array.isArray(r)&&r.length===cap+1&&r.every(v=>Number.isInteger(v)&&v>=0))&&grid.flat().reduce((a,b)=>a+b,0)===n;
 if(complete){if(h<cap&&a<cap){count=grid[h][a];exact=count/n;source='full-grid';}else source='overflow';}
 else{
  const top=(f.top||[]).filter(([s,p])=>valid(p)),hit=top.find(([s])=>s===score.join('-'));
  if(hit){exact=hit[1];source='retained-score';}
  else if(top.length)bound=Math.min(...top.map(([,p])=>p),...(valid(outcomeValue)?[outcomeValue]:[]),...(valid(marginValue)?[marginValue]:[]));
 }
 return {score,index,exact,exact_source:source,bound,count,n,cap,
  outcome:{label:index===1?'Draw':actual[index===0?'home':'away']+' win',value:valid(outcomeValue)?outcomeValue:null},
  margin:{label:index===1?'Level':actual[index===0?'home':'away']+' by '+(m>=3?'3+':m),value:valid(marginValue)?marginValue:null}};
}
export function realisedHtml(data){
 const r=realisedForecast(data);if(!r)return '';
 if(!r.score)return `<section class="match-section"><h3>How the result was priced</h3><p class="note">${esc(r.reason)} Probabilities unavailable for a comparable actual score.</p></section>`;
 const f=data.fixture,exact=r.exact==null?'—':pct(r.exact),explain=r.exact_source==='full-grid'?`${r.count.toLocaleString()} of ${r.n.toLocaleString()} simulated matches`:r.exact_source==='retained-score'?'Exact score retained in the pre-match forecast':r.exact_source==='overflow'?`${r.cap}+ goals share an overflow bin; an exact score is unavailable`:`Score not retained in this older forecast${r.bound==null?'':' · probability at most '+pct(r.bound)}`;
 return `<section class="match-section" data-realised-score="${r.score.join('-')}"><h3>How the result was priced</h3><p class="note"><b>Actual after 90 minutes</b> · ${esc(f.home)} ${r.score.join('–')} ${esc(f.away)} · probabilities from the saved pre-match forecast · shootout excluded</p><div class="centre-odds realised-odds"><div><span>Exact score · ${r.score.join('–')}</span><strong data-realised-prob="score" data-value="${r.exact??''}">${exact}</strong><small>${esc(explain)}</small></div><div><span>Result · ${esc(r.outcome.label)}</span><strong data-realised-prob="result" data-value="${r.outcome.value??''}">${r.outcome.value==null?'—':pct(r.outcome.value)}</strong></div><div><span>Goal margin · ${esc(r.margin.label)}</span><strong data-realised-prob="margin" data-value="${r.margin.value??''}">${r.margin.value==null?'—':pct(r.margin.value)}</strong><small>${r.index===1?'Level score':Math.abs(r.score[0]-r.score[1])>=3?'Three or more goals':'Exactly this winning margin'}</small></div></div><p class="note">Three views of the same outcome · do not add them together${r.exact===0?' · zero simulated occurrences does not mean impossible':''}</p></section>`;
}

// Head to head and venue form (pre_match.h2h and pre_match.context[team].venue_form, built from the master results strictly
// before kickoff); rest days come from the existing form list. Open for an upcoming match, folded once it has been played.
const seasonName=s=>`${s}/${String(s+1).slice(-2)}`;
export function h2hHtml(data,{label=c=>c,badge=()=>''}={}){
 const pre=data.pre_match,h=pre?.h2h,context=pre?.context,{home,away}=data.fixture,open=data.mode==='preview'?' open':'';
 if(!pre)return '';
 const known=v=>Number.isFinite(v);
 if(!h||!context)return `<details class="match-support" data-centre-h2h="unavailable"${open}><summary>Head to head &amp; venue form</summary><p class="note">Not in this response. Use Update app, or restart the laptop server, to see it.</p></details>`;
 const n=h.meetings,share=v=>(n?100*v/n:0).toFixed(2),name=t=>esc(shortTeamName(t));
 const tally=n?`<div class="hda" role="img" aria-label="${esc(`${home} ${h.home_wins} wins, ${h.draws} draws, ${away} ${h.away_wins} wins`)}"><i class="h" style="width:${share(h.home_wins)}%"></i><i class="d" style="width:${share(h.draws)}%"></i><i class="a" style="width:${share(h.away_wins)}%"></i></div><div class="hda-key"><span>${name(home)} ${h.home_wins}</span><span>Draws ${h.draws}</span><span>${name(away)} ${h.away_wins}</span></div>`:'';
 const lead=n?`${n} meeting${n===1?'':'s'}${h.first_season==null?'':` since ${seasonName(h.first_season)}`} · every competition · score as played, a shootout is not counted`:'No earlier meeting between these clubs in the retained seasons (every competition).';
 const xg=m=>known(m.home_xg)&&known(m.away_xg)?`xG ${m.home_xg.toFixed(1)}–${m.away_xg.toFixed(1)}`:'';
 const list=h.last.length?`<h4>${n>H2H_LIMIT?`Latest ${h.last.length} of ${n} meetings`:'Meetings'}, newest first</h4><ul class="fixture-list" data-h2h-list="${h.last.length}">${h.last.map(m=>`<li data-h2h-row="${esc(m.kickoff)}" data-h2h-home="${esc(m.home)}" data-h2h-away="${esc(m.away)}" data-h2h-score="${m.home_goals}-${m.away_goals}" data-h2h-xg="${xg(m)?m.home_xg+'|'+m.away_xg:''}">${fixtureHtml(m,label(m.competition),{badge,metadata:[xg(m)]})}</li>`).join('')}</ul>`:'';
 const day=(value,competition)=>Number.isFinite(fixtureInstant(value,competition))?ukDay(value,competition):null;
 const venue=(team,role)=>{
  const v=venueSummary(context[team]?.venue_form||[],team);
  const chips=v.rows.map(r=>{const score=r.gf===null||r.ga===null?'':`${r.gf}-${r.ga}`;return `<li class="vf-chip res-${(r.result||'u').toLowerCase()}" data-vf-result="${r.result||''}" data-vf-score="${score}" data-vf-kickoff="${esc(r.entry.kickoff)}" data-vf-opponent="${esc(r.opponent)}" title="${esc(fixtureSentence(r.entry,label(r.entry.competition)))}"><b>${r.result||'?'}</b><span>${score?score.replace('-','–'):'?'}</span>${badge(r.opponent)}<abbr title="${esc(r.opponent)}">${esc(teamCode(r.opponent))}</abbr></li>`;}).join('');
  const summary=v.n?`<p class="note" data-vf-summary="${esc(team)}" data-vf-n="${v.n}" data-vf-gf="${v.gf??''}" data-vf-ga="${v.ga??''}" data-vf-xgf="${v.xgf??''}" data-vf-xga="${v.xga??''}">Last ${v.n} ${role==='home'?'home':'away'} · W${v.wins} D${v.draws} L${v.losses}${v.gf===null?'':` · goals ${v.gf}–${v.ga}`}${v.xgf===null?(v.n===VENUE_LIMIT?' · xG not known for all five':''):` · mean xG ${v.xgf.toFixed(2)} for, ${v.xga.toFixed(2)} against`}</p>`:'';
  return `<div data-vf-team="${esc(team)}" data-vf-venue="${role}"><h3>${esc(team)} <span class="note">${role==='home'?'at home':'away from home'}</span></h3>${v.n?`<ul class="vf-chips">${chips}</ul>${summary}`:'<p class="note">No earlier match at this venue is retained.</p>'}</div>`;
 };
 const rest=[home,away].map(team=>{const prev=context[team]?.form?.[0],days=prev?restDays(day(prev.kickoff,prev.competition),day(data.fixture.kickoff,data.fixture.competition)):null;return `${name(team)} <b data-rest-team="${esc(team)}" data-rest-days="${days??''}">${days===null?'—':`${days} day${days===1?'':'s'}`}</b>`;});
 return `<details class="match-support" data-centre-h2h="1" data-h2h-meetings="${n}" data-h2h-home-wins="${h.home_wins}" data-h2h-draws="${h.draws}" data-h2h-away-wins="${h.away_wins}" data-h2h-first-season="${h.first_season??''}"${open}><summary>Head to head &amp; venue form</summary><div class="match-support-body"><h3>Head to head</h3>${tally}<p class="note">${lead}</p>${list}<h3>Venue form</h3><div class="grid2">${venue(home,'home')}${venue(away,'away')}</div><p class="note" data-h2h-rest="1">Days since each side’s previous match this season (UK calendar days): ${rest.join(' · ')}</p></div></details>`;
}

// Atlas normalizes each attempt toward the right-hand goal, for both For and Against.
export const ATLAS_COLUMNS=7,ATLAS_ROWS=4;
export function atlasSelection(data,{competition='all',side='for',venue='all',since=null,period='season',type='all',bin=''}={}){
 const matches=(data?.matches||[]).filter(m=>{
  const f=m.fixture;return Boolean(f.result)&&f.kickoff.slice(0,10)<=data.as_of&&(competition==='all'||f.competition===competition)&&(venue==='all'||(f.home===data.team?'home':'away')===venue)&&(period==='season'||since&&(period==='before'?f.kickoff.slice(0,10)<=since:f.kickoff.slice(0,10)>since));
 }),covered=matches.filter(m=>m.coverage?.shotmap),universe=covered.flatMap(m=>m.shots.filter(s=>!s.own_goal&&(side==='for'?(m.fixture[s.side]===data.team):(m.fixture[s.side]!==data.team))&&(type==='all'||s.situation===type)).map(s=>{
  const located=Number.isFinite(s.x)&&Number.isFinite(s.y),x=located?s.x:null,y=located?68-s.y:null,col=located?Math.min(ATLAS_COLUMNS-1,Math.floor(x/105*ATLAS_COLUMNS)):null,row=located?Math.min(ATLAS_ROWS-1,Math.floor(y/68*ATLAS_ROWS)):null;
  return {...s,uid:m.fixture.id+'|'+s.id,fixture:m.fixture,px:x,py:y,bin:located?col+'-'+row:null};
 })),bins=Array.from({length:ATLAS_ROWS*ATLAS_COLUMNS},(_,i)=>{const col=i%ATLAS_COLUMNS,row=Math.floor(i/ATLAS_COLUMNS),id=col+'-'+row,shots=universe.filter(s=>s.bin===id);return {id,col,row,count:shots.length,xg:shots.reduce((n,s)=>n+(s.xg??0),0),unknown:shots.filter(s=>s.xg==null).length};}),shots=bin?universe.filter(s=>s.bin===bin):universe;
 return {team:data?.team,side,matches,covered:covered.length,unavailable:matches.length-covered.length,universe,shots,bins,located:shots.filter(s=>s.px!=null).length,knownXg:shots.reduce((sum,s)=>sum+(s.xg??0),0),unknownXg:shots.filter(s=>s.xg==null).length,goals:shots.filter(s=>s.goal).length,selectedMatches:new Set(shots.map(s=>s.fixture.id)).size};
}
export function atlasPitchHtml(selection,{chart='atlas',bin='',color='#d49356',maxXg=null}={}){
 const max=maxXg??Math.max(0,...selection.bins.map(b=>b.xg));
 const cells=chart==='density'?selection.bins.map(b=>`<g role="button" tabindex="0" data-atlas-bin="${b.id}" data-bin-count="${b.count}" data-bin-xg="${b.xg}" aria-label="Region ${b.id}: ${b.count} shots, known xG ${b.xg.toFixed(2)}" data-tip="${esc('<b>'+b.count+' shots</b><br>Known shot xG '+b.xg.toFixed(2)+' · '+b.unknown+' missing xG')}"><rect x="${b.col*15}" y="${b.row*17}" width="15" height="17" fill="${color}" fill-opacity="${b.count?.12+(max?b.xg/max:0)*.65:.02}" stroke="${b.id===bin?'var(--ink)':'var(--line)'}" stroke-width="${b.id===bin?.8:.15}"/>${b.count?`<text x="${b.col*15+7.5}" y="${b.row*17+9}" text-anchor="middle" fill="var(--ink)" font-size="3">${b.count}</text>`:''}</g>`).join(''):selection.shots.filter(s=>s.px!=null).map(s=>{
 const tip=esc('<b>'+esc(s.player)+'</b> · '+esc(s.label)+'′<br>'+esc(s.fixture.home)+' '+s.fixture.result.join('–')+' '+esc(s.fixture.away)+'<br>'+esc(kickoffLabel(s.fixture.kickoff,s.fixture.competition))+' · '+esc(s.situation||'Type unavailable')+'<br>Shot xG '+(s.xg==null?'unavailable':s.xg.toFixed(3)));
 return `<g role="button" tabindex="0" data-atlas-shot="${esc(s.uid)}" data-atlas-x="${s.px}" data-atlas-y="${s.py}" data-tip="${tip}" aria-label="${esc(s.player+' '+s.label+' minutes, '+(s.goal?'goal':'shot'))}">${s.goal?`<path d="M${s.px} ${s.py-1.5}l1.5 1.5l-1.5 1.5l-1.5-1.5Z" fill="${color}" stroke="var(--ink)" stroke-width=".5"/>`:`<circle cx="${s.px}" cy="${s.py}" r="${s.xg==null?.8:.6+Math.sqrt(s.xg)*1.8}" fill="${color}" fill-opacity=".75"/>`}<circle cx="${s.px}" cy="${s.py}" r="2.3" fill="transparent"/></g>`;
 }).join('');
 return `<svg class="match-pitch atlas-pitch" viewBox="-3 -3 111 74" role="img" aria-label="${esc(selection.team+' '+selection.side+' shot map; every attempt attacks right')}"><rect width="105" height="68"/>${cells}<g fill="none" stroke="var(--dim)" stroke-width=".3" pointer-events="none"><path d="M52.5 0V68M0 13.84H16.5V54.16H0M105 13.84H88.5V54.16H105M0 24.84H5.5V43.16H0M105 24.84H99.5V43.16H105M105 30.34H106.8V37.66H105"/><circle cx="52.5" cy="34" r="9.15"/></g></svg>`;
}
