// Player profile evidence from retained match records: the Shot map (from /api/atlas) and the Form & match log (from
// /api/lineups). Pure: no DOM globals and no fetch; the page passes the payloads it loaded. Node can import it (audits).
//
// DEFINITIONS (the panels' headline numbers; also written to data- attributes)
//   scope      the profile's competition/club selection: parts (competition, club). A shot or appearance counts when the
//              fixture is in the part's competition and the player stood on the part club's side. Parts without a club
//              allocation cannot be located in a match: they are counted and said, never guessed.
//   shots      non-own-goal, non-shootout shots by this EXACT player ID in scope matches whose shot map was retained, after the
//              Situation/Result filters. Source coordinates: pitch 105 x 68 m, every located shot attacks right and is drawn at (x, 68-y).
//   located    shots with a finite x and y.      goals  shots with goal=true (own goals are dropped first).
//   known xG   shots whose xg is a number; xG is the SUM OF THOSE (known only whenever some shot has no xG). Unknown xG is never zero.
//   xG/shot    xG over the known-xG shots only.   goals - xG  only when EVERY selected shot has xG, else unavailable.
//   distance   mean over located shots of sqrt((105-x)^2 + (34-y)^2) metres to the goal centre (105, 34).
//   inside box located shots with x >= 88.5 and 13.84 <= y <= 54.16, as a share of located shots.
//   behind half located shots with x < 52.5: counted in every number, not drawn (the map shows the attacking half).
//   appearance a scope match where this player ID has minutes > 0 on the part club's side (Form & match log). A total in the log
//              needs every row to have the value, otherwise it is a dash beside the known-only sum.
//   coverage   "shot data retained for n of m appearances": m = log rows, n = those whose match kept a shot map.
//
// SITUATION values found in the retained provider matches (335,771 shots): RegularPlay FastBreak IndividualPlay FromCorner SetPiece
// FreeKick ThrowInSetPiece Penalty. They map to four groups below; any other or missing value lands in "other", and the audit asserts
// no value in the data is outside this table.
import {esc,fixtureInstant,kickoffLabel,shortTeamName,teamCode} from './workspace.mjs';

export const PITCH_W=105,PITCH_H=68,GOAL=[105,34],HALF=52.5,BOX={x:88.5,y0:13.84,y1:54.16};
export const SITUATION_MAP={RegularPlay:'open',FastBreak:'open',IndividualPlay:'open',FromCorner:'set',SetPiece:'set',FreeKick:'set',ThrowInSetPiece:'set',Penalty:'penalty'};
export const SITUATION_GROUPS=[['open','Open play'],['set','Set piece'],['penalty','Penalty'],['other','Other']];
export const situationGroup=raw=>typeof raw==='string'&&Object.hasOwn(SITUATION_MAP,raw)?SITUATION_MAP[raw]:'other';
export const OUTCOME_NAMES={Goal:'Goal',AttemptSaved:'Saved or blocked',Miss:'Off target',Post:'Hit the post'};
export const COMP_CODES={'English Premier League':'PL','English FA Cup':'FAC','English League Cup':'EFL','Spanish La Liga':'LAL','Spanish Copa del Rey':'CDR','Italian Serie A':'SA','Italian Coppa Italia':'CI','French Ligue 1':'L1','French Coupe de France':'CDF','German Bundesliga':'BL','German DFB Pokal':'DFB','UEFA Champions League':'UCL','UEFA Europa League':'UEL','UEFA Conference League':'UECL'};
export const compCode=c=>COMP_CODES[c]||String(c).replace(/^(UEFA|English|Spanish|Italian|German|French) /,'').split(/\s+/).map(w=>w[0]).join('').toUpperCase().slice(0,4);
export const providerId=entityId=>String(entityId).replace(/^player:fotmob:/,'');
const finite=Number.isFinite,sum=(rows,k)=>rows.reduce((s,r)=>s+r[k],0);
const dayFormat=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',day:'numeric',month:'short'});
export const dayLabel=f=>{const t=fixtureInstant(f.kickoff,f.competition);return finite(t)?dayFormat.format(new Date(t)):'—';};

// The profile's parts -> club -> set of competitions; parts with no club allocation are counted, not guessed.
export function scopeOf(parts){
 const clubs=new Map();let unallocated=0;
 for(const p of parts||[]){if(!p.team){unallocated++;continue;}if(!clubs.has(p.team))clubs.set(p.team,new Set());clubs.get(p.team).add(p.competition);}
 return {clubs,unallocated};
}
const playedIn=(data,m,comps)=>{const f=m.fixture;return Boolean(f?.result)&&f.kickoff.slice(0,10)<=data.as_of&&comps.has(f.competition);};
const newestFirst=(a,b)=>fixtureInstant(b.fixture.kickoff,b.fixture.competition)-fixtureInstant(a.fixture.kickoff,a.fixture.competition)||a.fixture.competition.localeCompare(b.fixture.competition)||a.fixture.home.localeCompare(b.fixture.home)||a.fixture.away.localeCompare(b.fixture.away);

// Every shot by this player in scope, with the match ids whose shot map was retained.
export function scopeShots(pid,scope,atlasByClub){
 const shots=[],covered=new Set(),seen=new Set();
 for(const [team,comps] of scope.clubs){
  const data=atlasByClub.get(team);if(!data)continue;
  for(const m of data.matches||[]){
   if(!playedIn(data,m,comps)||!m.coverage?.shotmap)continue;
   const f=m.fixture;covered.add(f.id);
   for(const s of m.shots||[]){
    if(s.player_id!==pid||s.own_goal||f[s.side]!==team)continue;
    const uid=f.id+'|'+s.id;if(seen.has(uid))continue;seen.add(uid);
    const located=finite(s.x)&&finite(s.y);
    shots.push({...s,uid,fixture:f,team,opponent:f[s.side==='home'?'away':'home'],group:situationGroup(s.situation),located,px:located?s.x:null,py:located?PITCH_H-s.y:null});
   }
  }
 }
 shots.sort((a,b)=>newestFirst(b,a)||a.order-b.order||a.id.localeCompare(b.id));
 return {shots,covered};
}
export const selectShots=(shots,{situation='all',result='all'}={})=>shots.filter(s=>(situation==='all'||s.group===situation)&&(result==='all'||(result==='goals')===s.goal));
export function shotNumbers(shots){
 const located=shots.filter(s=>s.located),known=shots.filter(s=>finite(s.xg)),xg=sum(known,'xg'),goals=shots.filter(s=>s.goal).length;
 const dist=located.map(s=>Math.hypot(GOAL[0]-s.x,GOAL[1]-s.y)),inBox=located.filter(s=>s.x>=BOX.x&&s.y>=BOX.y0&&s.y<=BOX.y1).length;
 return {shots:shots.length,located:located.length,goals,xgKnown:known.length,unknownXg:shots.length-known.length,xg,
  xgPerShot:known.length?xg/known.length:null,goalsMinusXg:shots.length&&known.length===shots.length?goals-xg:null,
  meanDistance:located.length?dist.reduce((a,b)=>a+b,0)/located.length:null,inBox,boxShare:located.length?inBox/located.length:null,
  behindHalf:located.filter(s=>s.x<HALF).length};
}

// Appearances (minutes > 0) of this player in scope matches, newest first, from the lineups payloads.
export function matchLog(pid,scope,lineupsByClub){
 const rows=[],seen=new Set();let noPlayerData=0,unknownMinutes=0;
 for(const [team,comps] of scope.clubs){
  const data=lineupsByClub.get(team);if(!data)continue;
  for(const m of data.matches||[]){
   if(!playedIn(data,m,comps))continue;
   if(!m.players?.length){noPlayerData++;continue;}
   const f=m.fixture,p=m.players.find(x=>x.id===pid&&f[x.side]===team);
   if(!p)continue;
   if(!(p.minutes>0)){if(p.minutes==null)unknownMinutes++;continue;}
   if(seen.has(f.id))continue;seen.add(f.id);
   const home=p.side==='home',gf=f.result[home?0:1],ga=f.result[home?1:0];
   rows.push({fixture:f,uid:f.id,team,home,opponent:f[home?'away':'home'],starter:typeof p.starter==='boolean'?p.starter:null,
    minutes:p.minutes,goals:p.goals??null,xg:p.xg??null,assists:p.assists??null,xa:p.xa??null,shots:p.shots??null,rating:finite(p.rating)?p.rating:null,
    gf,ga,res:gf>ga?'W':gf<ga?'L':'D',penalties:f.outcome==='penalties'});
  }
 }
 rows.sort(newestFirst);
 return {rows,noPlayerData,unknownMinutes};
}
export function logTotals(rows){
 const out={appearances:rows.length};
 for(const k of ['minutes','goals','xg','assists','xa','shots']){const known=rows.filter(r=>r[k]!=null);out[k]={total:rows.length&&known.length===rows.length?sum(rows,k):null,observed:known.length?sum(known,k):null,known:known.length};}
 const rated=rows.filter(r=>r.rating!=null);out.rating={mean:rated.length?sum(rated,'rating')/rated.length:null,rated:rated.length};
 return out;
}
// One call for the page: everything both panels show, from the payloads loaded for the scope's clubs.
export function evidenceView(pid,parts,atlasByClub,lineupsByClub,filters={}){
 const scope=scopeOf(parts),all=scopeShots(pid,scope,atlasByClub),log=matchLog(pid,scope,lineupsByClub),selected=selectShots(all.shots,filters);
 const groups=SITUATION_GROUPS.map(([id,name])=>({id,name,count:selectShots(all.shots,{result:filters.result}).filter(s=>s.group===id).length}));
 return {pid,scope,all:all.shots,shots:selected,numbers:shotNumbers(selected),groups,filters,log,totals:logTotals(log.rows),
  shotCovered:log.rows.filter(r=>all.covered.has(r.uid)).length};
}

// ---- Rendering -------------------------------------------------------------------------------------------------
const num=(v,d=2)=>v==null?'—':v.toFixed(d),attr=v=>v==null?'':String(v);
const signed=(v,d=2)=>v==null?'—':(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(d);
const LINES=`<g fill="none" stroke="var(--dim)" stroke-width=".3" pointer-events="none"><path d="M52.5 0V68M52.5 24.85A9.15 9.15 0 0 1 52.5 43.15M105 13.84H88.5V54.16H105M105 24.84H99.5V43.16H105M105 30.34H106.8V37.66H105M88.5 26.69A9.15 9.15 0 0 0 88.5 41.31"/><circle cx="94" cy="34" r=".35" fill="var(--dim)"/></g>`;
const radius=s=>s.xg==null?1:Math.max(.35,2.6*Math.sqrt(s.xg));
function shotMark(s){
 const r=radius(s),kind=(s.xg==null?'ps-unk ':'')+(s.goal?'ps-goal':'ps-miss'),f=s.fixture,score=f.result.join('–');
 const tip='<b>'+esc(s.opponent)+'</b> · '+esc(s.label)+'′<br>'+esc(f.home)+' '+score+' '+esc(f.away)+'<br>'+esc(kickoffLabel(f.kickoff,f.competition))+'<br>'+esc(OUTCOME_NAMES[s.outcome]||s.outcome||'Shot')+' · '+esc(s.situation||'situation unavailable')+'<br>Shot xG '+(s.xg==null?'unavailable':s.xg.toFixed(3));
 return `<g role="button" tabindex="0" data-keyboard-action="shot" data-player-shot="${esc(s.uid)}" data-shot-x="${s.px}" data-shot-y="${s.py}" data-shot-goal="${s.goal?1:0}" data-shot-xg="${attr(s.xg)}" data-tip="${esc(tip)}" aria-label="${esc((s.goal?'Goal':'Shot')+' v '+s.opponent+', '+s.label+' minutes, xG '+(s.xg==null?'unavailable':s.xg.toFixed(2))+'. Open match')}"><circle class="${kind}" cx="${s.px}" cy="${s.py}" r="${r.toFixed(2)}"/><circle cx="${s.px}" cy="${s.py}" r="${Math.max(r,2.2).toFixed(2)}" fill="transparent"/></g>`;
}
export function halfPitchHtml(shots,name){
 const drawn=shots.filter(s=>s.located&&s.px>=HALF).sort((a,b)=>Number(a.goal)-Number(b.goal)||(b.xg??0)-(a.xg??0));
 return `<svg class="match-pitch atlas-pitch player-pitch" viewBox="49 -3 60.5 74" role="img" aria-label="${esc(name)} shots in the attacking half; every shot attacks right"><rect x="52.5" y="0" width="52.5" height="68"/>${drawn.map(shotMark).join('')}${LINES}</svg>`;
}
const KEY=`<div class="pshot-key"><span><svg viewBox="0 0 10 10"><circle class="ps-goal" cx="5" cy="5" r="3.4"/></svg>Goal</span><span><svg viewBox="0 0 10 10"><circle class="ps-miss" cx="5" cy="5" r="3.4"/></svg>Not a goal</span><span><svg viewBox="0 0 10 10"><circle class="ps-unk ps-miss" cx="5" cy="5" r="2.6"/></svg>xG unknown</span><span>Dot area = xG</span></div>`;

export function shotMapHtml(view,{name,select,scopeLine,compChoices,compValue}){
 const {numbers:n,all,shots,filters}=view,done=view.log.rows.length;
 const tile=(k,v,small,extra='')=>`<div><span>${k}</span><strong${extra}>${v}</strong>${small?`<small>${small}</small>`:''}</div>`;
 const kpis=`<div class="club-kpis pshot-kpis">${tile('Shots',n.shots,`${n.located} located`,' data-kpi="shots"')}${tile('Goals',n.goals,'',' data-kpi="goals"')}${tile(n.unknownXg?'xG (known only)':'xG',n.xgKnown||!n.shots?n.xg.toFixed(2):'—',`${n.xgKnown} of ${n.shots} shots with xG`,' data-kpi="xg"')}${tile('xG / shot',num(n.xgPerShot),'known only',' data-kpi="xg-per-shot"')}${tile('Goals − xG',signed(n.goalsMinusXg),n.shots&&n.goalsMinusXg==null?'needs xG on every shot':'',' data-kpi="goals-minus-xg"')}${tile('Mean distance',n.meanDistance==null?'—':n.meanDistance.toFixed(1)+' m',`${n.located} located shots`,' data-kpi="distance"')}${tile('Inside the box',n.boxShare==null?'—':(100*n.boxShare).toFixed(0)+'%',n.located?`${n.inBox} of ${n.located}`:'',' data-kpi="box"')}</div>`;
 const attrs=`data-player-shots="${esc(view.pid)}" data-situation="${esc(filters.situation||'all')}" data-result="${esc(filters.result||'all')}" data-shots="${n.shots}" data-located="${n.located}" data-goals="${n.goals}" data-xg-known="${n.xgKnown}" data-xg-unknown="${n.unknownXg}" data-xg="${n.xg}" data-xg-per-shot="${attr(n.xgPerShot)}" data-goals-minus-xg="${attr(n.goalsMinusXg)}" data-mean-distance="${attr(n.meanDistance)}" data-box-share="${attr(n.boxShare)}" data-in-box="${n.inBox}" data-behind-half="${n.behindHalf}" data-all-shots="${all.length}" data-covered="${view.shotCovered}" data-appearances="${done}"`;
 const controls=`<div class="row player-studio-controls pshot-controls">${select('player-shot-comp','Competition',compChoices,compValue)}${select('player-shot-situation','Situation',[['all','All situations'],...view.groups.map(g=>[g.id,`${g.name} · ${g.count}`])],filters.situation||'all')}${select('player-shot-result','Result',[['all','All shots'],['goals','Goals'],['notgoals','Not goals']],filters.result||'all')}</div>`;
 const coverage=`<p class="note" data-shots-coverage>Shot data retained for ${view.shotCovered} of ${done} appearances${view.scope.unallocated?` · ${view.scope.unallocated} club stint${view.scope.unallocated>1?'s':''} without a club allocation cannot be located`:''}</p>`;
 const head=`<div class="home-section-head"><h2>Shot map</h2></div>`;
 let body;
 if(!all.length)body=`<p class="note" data-shots-empty="1">${done?'No shots by this player in the retained shot maps of this scope.':'No retained shot data for this player in this scope.'} Own goals and shootouts are never included.</p>`;
 else if(!shots.length)body=`${kpis}<p class="note" data-shots-empty="1">No shots match these filters.</p>`;
 else body=`<div class="pshot-layout"><div class="pshot-pitch">${halfPitchHtml(shots,name)}</div><div class="pshot-side">${KEY}${kpis}<p class="note">Attacking half only · every shot attacks right · xG includes penalties · a goal with unknown xG is a filled dashed ring · select a shot to open the match at that minute · ${n.behindHalf} located shot${n.behindHalf===1?'':'s'} from behind halfway not drawn</p></div></div>`;
 return `<div class="panel" ${attrs}>${head}${controls}<p class="note">${esc(scopeLine)} · own goals and shootouts excluded</p>${coverage}${body}</div>`;
}

const strip=(rows,ratingColor)=>rows.slice(0,10).map(r=>`<button type="button" class="form-chip${r.rating==null?' unrated':''}" data-form-match="${esc(r.fixture.home+'|'+r.fixture.away+'|'+r.fixture.kickoff.slice(0,10))}" data-form-comp="${esc(r.fixture.competition)}" data-rating="${attr(r.rating)}"${r.rating==null?'':` style="--rc:${ratingColor(r.rating)}"`} title="${esc((r.rating==null?'Unrated':'Rating '+r.rating.toFixed(1))+' · '+(r.home?'v ':'at ')+r.opponent+' · '+dayLabel(r.fixture))}" aria-label="${esc((r.rating==null?'Unrated':'Rating '+r.rating.toFixed(1))+', '+(r.home?'home v ':'away at ')+r.opponent+', '+dayLabel(r.fixture)+'. Open match')}"><b>${r.rating==null?'—':r.rating.toFixed(1)}</b><small>${esc(teamCode(r.opponent))}</small></button>`).join('');
export function formLogHtml(view,{profile,label,badge,ratingColor}){
 const {rows,noPlayerData,unknownMinutes}=view.log,t=view.totals,head='<div class="home-section-head"><h2>Form & match log</h2></div>';
 const pg=profile.goals,pm=profile.minutes;
 const identity=t.goals.total!=null&&t.minutes.total!=null&&pg.total!=null&&pm.total!=null?(Math.abs(t.goals.total-pg.total)<1e-9&&Math.abs(t.minutes.total-pm.total)<1e-9?'ok':'differs'):'n/a';
 const attrs=`data-player-form="${esc(view.pid)}" data-log-appearances="${rows.length}" data-log-goals="${attr(t.goals.total)}" data-log-minutes="${attr(t.minutes.total)}" data-log-goals-known="${attr(t.goals.observed)}" data-log-minutes-known="${attr(t.minutes.observed)}" data-profile-goals="${attr(pg.total)}" data-profile-minutes="${attr(pm.total)}" data-profile-appearances="${profile.appearances}" data-log-ratings="${rows.map(r=>r.rating??'').join(',')}" data-identity="${identity}"`;
 if(!rows.length)return `<div class="panel" ${attrs}>${head}<p class="note">No appearances with retained lineup evidence in this scope.${noPlayerData?` ${noPlayerData} scope match${noPlayerData>1?'es have':' has'} no retained player lines.`:''}</p></div>`;
 const cell=(k,d)=>{const e=t[k];return `<td data-log-total="${k}" data-total="${attr(e.total)}" data-observed="${attr(e.observed)}" data-known="${e.known}" data-n="${rows.length}">${e.total==null?'—':d?e.total.toFixed(d):e.total}${e.total==null&&e.observed!=null?`<small class="player-partial">${d?e.observed.toFixed(d):e.observed} known · ${e.known}/${rows.length}</small>`:''}</td>`;};
 const body=rows.map(r=>{
  const f=r.fixture,opp=shortTeamName(r.opponent),vals=[['minutes',r.minutes,0],['goals',r.goals,0],['xg',r.xg,2],['assists',r.assists,0],['xa',r.xa,2],['shots',r.shots,0]];
  return `<tr class="form-row" tabindex="0" role="button" data-form-row="${esc(r.uid)}" data-form-match="${esc(f.home+'|'+f.away+'|'+f.kickoff.slice(0,10))}" data-form-comp="${esc(f.competition)}" data-starter="${r.starter==null?'':r.starter?1:0}" ${vals.map(([k,v])=>`data-${k}="${attr(v)}"`).join(' ')} data-rating="${attr(r.rating)}" aria-label="${esc(f.home+' '+f.result.join('–')+' '+f.away+', '+dayLabel(f)+'. Open match')}"><td class="team">${esc(dayLabel(f))}</td><td class="tie" title="${esc(r.opponent)}">${badge(r.opponent)}${esc(opp)} <small class="note">${r.home?'H':'A'}</small></td><td class="tie" title="${esc(label(f.competition))}">${esc(compCode(f.competition))}</td><td><span class="rtg res res-${r.res.toLowerCase()}" title="${esc(r.res==='W'?'Won':r.res==='L'?'Lost':'Drew')}${r.penalties?' · level after extra time, decided on penalties':''}">${r.res} ${r.gf}–${r.ga}</span></td><td>${r.starter==null?'—':r.starter?'Start':'Sub'}</td>${vals.map(([,v,d])=>`<td>${v==null?'—':d?v.toFixed(d):v}</td>`).join('')}<td>${r.rating==null?'—':`<span class="rtg" style="--rc:${ratingColor(r.rating)}">${r.rating.toFixed(1)}</span>`}</td></tr>`;
 }).join('');
 const totals=`<tr class="player-total"><td class="team">Totals</td><td class="tie">${rows.length} appearances</td><td></td><td></td><td></td>${cell('minutes',0)}${cell('goals',0)}${cell('xg',2)}${cell('assists',0)}${cell('xa',2)}${cell('shots',0)}<td data-log-total="rating" data-mean="${attr(t.rating.mean)}" data-rated="${t.rating.rated}" data-n="${rows.length}">${t.rating.mean==null?'—':t.rating.mean.toFixed(2)}<small class="player-partial">mean · ${t.rating.rated}/${rows.length} rated</small></td></tr>`;
 const notes=[`${identity==='ok'?`<span data-identity-line="ok">Agrees with the profile totals above: ${t.goals.total} goals, ${t.minutes.total} minutes.</span>`:identity==='differs'?`<b class="zbad" data-identity-line="differs">The log and the profile totals differ: goals ${t.goals.total} v ${pg.total}, minutes ${t.minutes.total} v ${pm.total}.</b>`:`<span data-identity-line="n/a">Not compared with the profile: ${pg.total==null||pm.total==null?'the profile total is incomplete':'a log total is incomplete'}.</span>`}`,
  noPlayerData?`${noPlayerData} scope match${noPlayerData>1?'es have':' has'} no retained player lines.`:'',unknownMinutes?`${unknownMinutes} listed appearance${unknownMinutes>1?'s have':' has'} unknown minutes and ${unknownMinutes>1?'are':'is'} not in the log.`:'',
  rows.length<profile.appearances?`The profile lists ${profile.appearances} appearances; ${profile.appearances-rows.length} have no minutes or no retained lineup.`:''].filter(Boolean).join(' · ');
 return `<div class="panel" ${attrs}>${head}<p class="note"><b>Last ${Math.min(10,rows.length)} appearances, newest first</b> · chip = match rating (FotMob, 0–10) · select one to open the match</p><div class="form-strip">${strip(rows,ratingColor)}</div><div class="scroll"><table class="form-log"><thead><tr><th class="team">Date</th><th class="tie">Opponent</th><th class="tie">Comp</th><th title="Recorded result from this club's side, before any shootout">Result</th><th title="Started or came on">S/S</th><th>MIN</th><th title="Goals, own goals and shootouts excluded">G</th><th title="Expected goals, penalties included">xG</th><th title="Assists">A</th><th title="Expected assists">xA</th><th title="Shots">Sh</th><th title="FotMob match rating">RTG</th></tr></thead><tbody>${body}${totals}</tbody></table></div><p class="note">A total shows only when every appearance has the value; otherwise a dash and the known-only sum · — unknown, never zero · ${notes}</p></div>`;
}
