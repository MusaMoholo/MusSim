// Club lineups from retained match records (/api/lineups?team=): the usual XI on a pitch, formations with results, the season lineup
// grid and rotation. Pure: no DOM globals and no fetch; the page passes the payload it loaded. Node can import it (audits).
//
// DEFINITIONS (the panels' headline numbers; also written to data- attributes)
//   scope      the club's played fixtures (through the cutoff) in the chosen competition scope. Only the club's own side is read.
//   lineup     the club's side lists at least one starter (starter === true).   placed  a lineup with at least 7 starters that carry a
//              place (`at`). Matches with neither stay in every table and the grid; they can only say who did not start.
//   result     the recorded result before any shootout: W/D/L and 3/1/0 points, as the club's Schedule view reads it.
//   formation  the club side's formation string. A match without one counts in the totals and is left out of the formation rows.
//   appearance a starter (even with minutes unknown), a substitute with minutes > 0 ("came on"), or a player with minutes > 0 and no
//              starter flag ("role unknown", shown dashed and counted apart from Starts and Subs). An unused substitute did not play.
//   Usual XI   pool = matches with a formation and >= 7 placed starters. F = the most frequent formation in the pool (ties: the formation
//              of the most recent match). Slots = the 11 slots occupied in most F matches (ties: lower slot id). Per slot the player with
//              the most starts in it (ties: more minutes there, then name, then id). Slots are processed by descending winning count
//              (ties: lower slot id) and a player already chosen is skipped for the next candidate. He is drawn at the mean `at` of his
//              starts in that slot and coloured by his mean rating over them (rated starts only). A slot with no candidate left is not
//              drawn and is said.
//   Grid       rows = players with an appearance (starts, then known minutes, then name); columns = scope matches, oldest first.
//              MIN is a total only when every appearance has minutes; otherwise a dash beside the known-only sum. Avg RTG is the mean over
//              rated appearances.
//   Rotation   covered match = the club's side names exactly 11 starters. Changes = starters who were not in the previous covered match's
//              XI, over consecutive covered matches (a pair can span a match with no named XI); unchanged = pairs with 0 changes.
import {esc,teamCode,fixtureInstant,POSITION_CODES,POSITION_NAMES} from './workspace.mjs';
import {pitchBoardHtml,fixtureKey,ukDay,PITCH_W,PITCH_H} from './match-centre.mjs';
import {dayLabel} from './player-form.mjs';

export const MIN_PLACED=7,XI_SIZE=11,REGULAR_STARTS=10;
const finite=Number.isFinite,sum=a=>a.reduce((s,v)=>s+v,0),mean=a=>a.length?sum(a)/a.length:null;
const attr=v=>v==null?'':String(v),pctText=v=>v==null?'—':Math.round(100*v)+'%';
const hasPlace=p=>Array.isArray(p.at)&&p.at.length===2&&p.at.every(finite);

// The club's played fixtures in scope, oldest first, each with its own side's lineup facts.
export function clubMatches(data,team,inScope=()=>true){
 const recs=[];
 for(const m of data?.matches||[]){
  const f=m.fixture;
  if(!f?.result||f.kickoff.slice(0,10)>data.as_of||![f.home,f.away].includes(team)||!inScope(f.competition))continue;
  const side=f.home===team?'home':'away',home=side==='home',gf=f.result[home?0:1],ga=f.result[home?1:0],mine=(m.players||[]).filter(p=>p.side===side);
  const starters=mine.filter(p=>p.starter===true),placed=starters.filter(hasPlace),xg=Array.isArray(f.xg)&&f.xg.length===2&&f.xg.every(v=>finite(v)&&v>=0)?f.xg:null;
  const formation=typeof m.formations?.[side]==='string'&&m.formations[side].trim()?m.formations[side].trim():null;
  recs.push({fixture:f,id:f.id,key:fixtureKey(f),side,home,opponent:f[home?'away':'home'],gf,ga,res:gf>ga?'W':gf<ga?'L':'D',points:gf>ga?3:gf===ga?1:0,
   xgFor:xg?xg[home?0:1]:null,xgAgainst:xg?xg[home?1:0]:null,formation,players:mine,starters,placed,hasLineup:starters.length>0,hasPlaced:placed.length>=MIN_PLACED,
   hasPlayers:mine.length>0,unavailable:m.unavailable||null,xi:starters.length===XI_SIZE?new Set(starters.map(p=>p.id)):null,
   t:fixtureInstant(f.kickoff,f.competition)});
 }
 return recs.sort((a,b)=>a.t-b.t||a.fixture.competition.localeCompare(b.fixture.competition)||a.fixture.home.localeCompare(b.fixture.home)||a.fixture.away.localeCompare(b.fixture.away));
}

export function usualXI(recs){
 const pool=recs.filter(r=>r.formation&&r.hasPlaced);
 if(!pool.length)return null;
 const byFormation=new Map();
 for(const r of pool){const e=byFormation.get(r.formation)||{formation:r.formation,matches:0,last:-Infinity};e.matches++;e.last=Math.max(e.last,r.t);byFormation.set(r.formation,e);}
 const top=[...byFormation.values()].sort((a,b)=>b.matches-a.matches||b.last-a.last||a.formation.localeCompare(b.formation))[0],fm=pool.filter(r=>r.formation===top.formation),slots=new Map();
 for(const r of fm){
  const seen=new Set();
  for(const p of r.placed){
   if(!Number.isInteger(p.slot)||seen.has(p.slot))continue;seen.add(p.slot);
   let s=slots.get(p.slot);if(!s)slots.set(p.slot,s={slot:p.slot,occupied:0,players:new Map()});
   s.occupied++;
   let c=s.players.get(p.id);if(!c)s.players.set(p.id,c={id:p.id,name:p.name,starts:0,minutes:0,at:[],ratings:[]});
   c.starts++;c.minutes+=finite(p.minutes)?p.minutes:0;c.at.push(p.at);if(finite(p.rating))c.ratings.push(p.rating);if(p.name)c.name=p.name;
  }
 }
 const chosen=[...slots.values()].sort((a,b)=>b.occupied-a.occupied||a.slot-b.slot).slice(0,XI_SIZE);
 for(const s of chosen)s.candidates=[...s.players.values()].sort((a,b)=>b.starts-a.starts||b.minutes-a.minutes||a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
 chosen.sort((a,b)=>b.candidates[0].starts-a.candidates[0].starts||a.slot-b.slot);
 const taken=new Set(),xi=[];let unresolved=0;
 for(const s of chosen){
  const c=s.candidates.find(c=>!taken.has(c.id));
  if(!c){unresolved++;continue;}
  taken.add(c.id);
  const ax=mean(c.at.map(a=>a[0])),ay=mean(c.at.map(a=>a[1]));
  xi.push({slot:s.slot,id:c.id,name:c.name,starts:c.starts,n:fm.length,share:c.starts/fm.length,minutes:c.minutes,ax,ay,x:ax*PITCH_W,y:ay*PITCH_H,rating:mean(c.ratings),rated:c.ratings.length});
 }
 xi.sort((a,b)=>a.slot-b.slot);
 return {formation:top.formation,poolMatches:pool.length,formationMatches:fm.length,slotsSeen:slots.size,unresolved,xi};
}

export function formationRows(recs){
 const rows=new Map(),withFormation=recs.filter(r=>r.formation).length;
 for(const r of recs){
  if(!r.formation)continue;
  let e=rows.get(r.formation);if(!e)rows.set(r.formation,e={formation:r.formation,matches:0,w:0,d:0,l:0,points:0,gf:0,ga:0,last:null,lastT:-Infinity,xgKnown:0,xgDiff:0});
  e.matches++;e[r.res.toLowerCase()]++;e.points+=r.points;e.gf+=r.gf;e.ga+=r.ga;
  if(r.t>e.lastT){e.lastT=r.t;e.last=r.fixture;}
  if(r.xgFor!=null){e.xgKnown++;e.xgDiff+=r.xgFor-r.xgAgainst;}
 }
 return [...rows.values()].map(e=>({...e,share:e.matches/withFormation,ppm:e.points/e.matches,xgd:e.xgKnown===e.matches?e.xgDiff/e.matches:null}))
  .sort((a,b)=>b.matches-a.matches||b.lastT-a.lastT||a.formation.localeCompare(b.formation));
}
// W-D-L, points, goals and (when every match has both sides' xG) xG difference per match for any list of matches.
export function record(recs){
 const e={matches:recs.length,w:0,d:0,l:0,points:0,gf:0,ga:0,xgKnown:0,xgDiff:0};
 for(const r of recs){e[r.res.toLowerCase()]++;e.points+=r.points;e.gf+=r.gf;e.ga+=r.ga;if(r.xgFor!=null){e.xgKnown++;e.xgDiff+=r.xgFor-r.xgAgainst;}}
 return {...e,ppm:e.matches?e.points/e.matches:null,xgd:e.matches&&e.xgKnown===e.matches?e.xgDiff/e.matches:null};
}

export function seasonGrid(recs){
 const byId=new Map();
 recs.forEach((r,i)=>{
  for(const p of r.players){
   const role=p.starter===true?'start':p.minutes>0?(p.starter===false?'sub':'unknown'):null;
   if(!role)continue;
   let row=byId.get(p.id);if(!row)byId.set(p.id,row={id:p.id,name:p.name,cells:new Map(),starts:0,subs:0,unknownRole:0,apps:0,minutesKnown:0,minutesCount:0,ratings:[]});
   if(row.cells.has(i))continue;
   if(p.name)row.name=p.name;
   const minutes=finite(p.minutes)?p.minutes:null,rating=finite(p.rating)?p.rating:null;
   row.cells.set(i,{role,minutes,rating,match:r});
   row.apps++;if(role==='start')row.starts++;else if(role==='sub')row.subs++;else row.unknownRole++;
   if(minutes!=null){row.minutesKnown+=minutes;row.minutesCount++;}
   if(rating!=null)row.ratings.push(rating);
  }
 });
 const rows=[...byId.values()].map(row=>({...row,minutes:row.minutesCount===row.apps?row.minutesKnown:null,rating:mean(row.ratings),rated:row.ratings.length}))
  .sort((a,b)=>b.starts-a.starts||b.minutesKnown-a.minutesKnown||a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
 return {rows,byId:new Map(rows.map(r=>[r.id,r]))};
}

export function rotation(recs,rows){
 const covered=recs.filter(r=>r.xi),changes=[];
 for(let i=1;i<covered.length;i++){let n=0;for(const id of covered[i].xi)if(!covered[i-1].xi.has(id))n++;changes.push(n);}
 return {used:rows.length,regulars:rows.filter(r=>r.starts>=REGULAR_STARTS).length,covered:covered.length,pairs:changes.length,changesMean:mean(changes),unchanged:changes.filter(n=>n===0).length};
}

// One call for the page: everything the Lineups view shows, from the payload loaded for the club.
export function clubLineups(data,team,inScope=()=>true){
 const recs=clubMatches(data,team,inScope);
 const grid=seasonGrid(recs),usual=usualXI(recs);
 if(usual)for(const r of usual.xi)r.seasonStarts=grid.byId.get(r.id)?.starts??0;
 const unrecorded=recs.filter(r=>!r.formation);
 return {team,recs,coverage:{scope:recs.length,lineup:recs.filter(r=>r.hasLineup).length,placed:recs.filter(r=>r.hasPlaced).length,playerLines:recs.filter(r=>r.hasPlayers).length,
   unavailable:recs.filter(r=>r.unavailable).length,withFormation:recs.length-unrecorded.length},
  usual,formations:formationRows(recs),total:record(recs),unrecorded:{...record(unrecorded)},grid,rotation:rotation(recs,grid.rows)};
}

// ---- Rendering -------------------------------------------------------------------------------------------------
const wdl=e=>`${e.w}-${e.d}-${e.l}`,num=(v,d=2)=>v==null?'—':v.toFixed(d),signed=(v,d=2)=>v==null?'—':(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(d);
const plural=(n,one,many=one+'s')=>`${n} ${n===1?one:many}`;

function coverageHtml(v){
 const c=v.coverage,head='<div class="home-section-head"><h2>Lineups</h2></div>';
 const attrs=`data-club-lineups="${esc(v.team)}" data-lu-scope="${c.scope}" data-lu-lineup="${c.lineup}" data-lu-placed="${c.placed}" data-lu-player-lines="${c.playerLines}" data-lu-unavailable="${c.unavailable}" data-lu-formation="${c.withFormation}"`;
 if(!c.scope)return `<div class="panel" ${attrs}>${head}<p class="note" data-lu-coverage>No played matches in this scope.</p></div>`;
 return `<div class="panel" ${attrs}>${head}<p class="note" data-lu-coverage><b>${plural(c.scope,'match','matches')}</b> in this scope · ${c.lineup} with a lineup · ${c.placed} with starting places (7 or more starters placed)${c.unavailable?` · ${c.unavailable} with no retained match record`:''}${c.scope>c.lineup?` · the ${c.scope-c.lineup} without a lineup still count in the tables and the grid but show no starters`:''} · FotMob lineups, rating = FotMob match rating (0–10)</p></div>`;
}
function usualHtml(v,ctx){
 const u=v.usual,head='<div class="home-section-head"><h2>Usual XI</h2></div>',c=v.coverage;
 if(!u){
  const why=!c.scope?'there are no played matches in this scope':!c.lineup?'no match in this scope has a retained lineup':!c.placed?`none of the ${c.lineup} lineups kept starting places (7 or more placed starters are needed to draw a pitch)`:'no match with starting places has a recorded formation';
  return `<div class="panel" data-lu-usual data-lu-pool="0" data-lu-xi-size="0">${head}<p class="note" data-lu-no-pitch>No usual XI: ${esc(why)}.</p></div>`;
 }
 const dots=u.xi.map(r=>({id:r.id,name:r.name,slot:r.slot,x:r.x,y:r.y,rating:r.rating,
  title:`${r.name} · ${r.starts} of ${r.n} starts in this slot${r.rating!=null?` · mean rating ${r.rating.toFixed(2)} (${r.rated} rated)`:' · unrated'}`,
  extra:` data-xi-player="${esc(r.id)}" data-xi-slot="${r.slot}" data-xi-starts="${r.starts}" data-xi-n="${r.n}" data-xi-rating="${attr(r.rating)}" data-xi-rated="${r.rated}" data-xi-x="${r.ax}" data-xi-y="${r.ay}"${r.rating==null?' style="--rc:var(--line)"':''}`}));
 const pitch=pitchBoardHtml(dots,{caption:`<b>${esc(v.team)}</b> · ${esc(u.formation)}`,aria:`${v.team} usual XI, ${u.formation}, attacking right`,ratingColor:ctx.ratingColor,attrs:' data-lu-pitch'});
 const rows=u.xi.map(r=>`<tr data-xi-row="${esc(r.id)}" data-slot="${r.slot}" data-starts="${r.starts}" data-n="${r.n}" data-season-starts="${r.seasonStarts}" data-rating="${attr(r.rating)}" data-rated="${r.rated}"><td class="team"><button class="text-button" data-player="${esc(r.id)}" title="${esc(r.name)}">${esc(r.name)}</button>${ctx.posBadge(r.id)}</td><td>${r.starts} of ${r.n}<small class="player-partial">${pctText(r.share)}</small></td><td>${r.seasonStarts}</td><td>${r.rating==null?'—':`<span class="rtg" style="--rc:${ctx.ratingColor(r.rating)}">${r.rating.toFixed(2)}</span>`}<small class="player-partial">${r.rated} rated</small></td></tr>`).join('');
 const notes=[`Formation <b>${esc(u.formation)}</b>, the most used: ${u.formationMatches} of the ${plural(u.poolMatches,'match','matches')} with starting places`,
  `each player is drawn at his mean place over his starts in that slot, dot colour and number = his mean rating there (rated starts only; grey = unrated)`,
  u.xi.length<XI_SIZE?`<b>Only ${u.xi.length} of ${XI_SIZE} slots resolve to a player</b>; the rest are not drawn`:'',
  c.scope>c.placed?`${c.scope-c.placed} of ${c.scope} matches have no starting places and are not in the pitch`:''].filter(Boolean).join(' · ');
 return `<div class="panel" data-lu-usual data-lu-formation-name="${esc(u.formation)}" data-lu-pool="${u.poolMatches}" data-lu-formation-matches="${u.formationMatches}" data-lu-xi-size="${u.xi.length}" data-lu-unresolved="${u.unresolved}">${head}<p class="note">${notes}</p><div class="lu-xi"><div class="lu-pitch">${pitch}</div><div class="scroll"><table class="lu-xi-list"><thead><tr><th class="team">Player</th><th title="Starts in this slot, of the matches played in ${esc(u.formation)}">In slot</th><th title="All starts in this scope, as in the grid below">Starts</th><th title="Mean FotMob match rating over the starts in this slot">RTG</th></tr></thead><tbody>${rows}</tbody></table></div></div></div>`;
}
function formationsHtml(v){
 const head='<div class="home-section-head"><h2>Formations</h2></div>',c=v.coverage;
 if(!c.scope)return '';
 const stats=e=>`<td>${wdl(e)}</td><td data-fm="ppm">${num(e.ppm)}</td><td>${e.gf}</td><td>${e.ga}</td><td data-fm="xgd">${e.xgd==null?'—':signed(e.xgd)}</td>`;
 const attrs=e=>`data-matches="${e.matches}" data-w="${e.w}" data-d="${e.d}" data-l="${e.l}" data-points="${e.points}" data-gf="${e.gf}" data-ga="${e.ga}" data-xgd="${attr(e.xgd)}"`;
 const body=v.formations.map(e=>`<tr data-fm-row="${esc(e.formation)}" ${attrs(e)} data-last="${esc(e.last.kickoff.slice(0,10))}"><td class="tie">${esc(e.formation)}</td><td>${e.matches}</td><td>${pctText(e.share)}</td>${stats(e)}<td title="${esc('v '+(e.last.home===v.team?e.last.away:e.last.home))}">${esc(dayLabel(e.last))}</td></tr>`).join('');
 const none=v.unrecorded.matches?`<tr class="lu-fm-none" data-fm-unrecorded ${attrs(v.unrecorded)}><td class="tie">No formation recorded</td><td>${v.unrecorded.matches}</td><td>—</td>${stats(v.unrecorded)}<td>—</td></tr>`:'';
 const total=`<tr class="player-total" data-fm-total ${attrs(v.total)}><td class="tie">All matches</td><td>${v.total.matches}</td><td></td>${stats(v.total)}<td></td></tr>`;
 const note=`${plural(c.withFormation,'match','matches')} of ${c.scope} have a recorded formation${v.unrecorded.matches?`; the other ${v.unrecorded.matches} are in the last two rows only`:''} · result before any shootout · 3 points a win, 1 a draw · xG difference shows only where every match in the row has both sides' xG`;
 return `<div class="panel" data-lu-formations data-fm-rows="${v.formations.length}" data-fm-matches="${c.withFormation}">${head}<div class="scroll"><table class="lu-formations"><thead><tr><th class="tie">Formation</th><th>Matches</th><th>Share</th><th title="Won-drawn-lost, recorded result before any shootout">W-D-L</th><th>Pts / match</th><th title="Goals for">GF</th><th title="Goals against">GA</th><th title="Expected goals for minus against, per match">xGD / match</th><th>Last used</th></tr></thead><tbody>${body}${none}${total}</tbody></table></div><p class="note">${note}</p></div>`;
}
function gridHtml(v,ctx){
 const head='<div class="home-section-head"><h2>Season lineup grid</h2></div>',c=v.coverage,g=v.grid.rows;
 if(!c.scope)return '';
 if(!g.length)return `<div class="panel" data-lu-grid data-grid-players="0" data-grid-matches="${c.scope}">${head}<p class="note">No player appearances are retained for this scope.</p></div>`;
 const opened=r=>`data-centre="${esc(r.key)}" data-centre-comp="${esc(r.fixture.competition)}"`;
 const tip=r=>`${dayLabel(r.fixture)} · ${r.home?'v':'at'} ${r.opponent} · ${r.fixture.home} ${r.fixture.result.join('–')} ${r.fixture.away} · ${ctx.label(r.fixture.competition)}`;
 const heads=v.recs.map(r=>`<th class="lu-m${r.hasPlayers?'':' lu-none'}" data-grid-match="${esc(r.id)}"><button type="button" class="lu-head" ${opened(r)} title="${esc(tip(r)+(r.hasPlayers?'':' · no player lines retained'))}" aria-label="${esc(tip(r)+'. Open match')}">${ctx.badge(r.opponent)||`<span class="lu-code">${esc(teamCode(r.opponent))}</span>`}<small>${r.home?'H':'A'}</small></button></th>`).join('');
 const roleName={start:'started',sub:'came on',unknown:'played, role not recorded'};
 const rows=g.map(p=>{
  const cells=v.recs.map((r,i)=>{
   const cell=p.cells.get(i);if(!cell)return '<td class="lu-c"></td>';
   const t=`${p.name} · ${cell.rating==null?'unrated':'rating '+cell.rating.toFixed(2)} · ${roleName[cell.role]}${cell.minutes==null?'':' · '+cell.minutes+' min'} · ${tip(r)}`;
   return `<td class="lu-c"><button type="button" class="lu-cell lu-${cell.role}${cell.rating==null?' lu-unrated':''}" ${opened(r)} data-cell="${cell.role}" data-minutes="${attr(cell.minutes)}" data-rating="${attr(cell.rating)}"${cell.rating==null?'':` style="--rc:${ctx.ratingColor(cell.rating)}"`} title="${esc(t)}" aria-label="${esc(t+'. Open match')}"></button></td>`;
  }).join('');
  const minutes=p.minutes!=null?String(p.minutes):p.minutesCount?`—<small class="player-partial">${p.minutesKnown} known · ${p.minutesCount}/${p.apps}</small>`:'—';
  return `<tr data-grid-row="${esc(p.id)}" data-starts="${p.starts}" data-subs="${p.subs}" data-unknown="${p.unknownRole}" data-apps="${p.apps}" data-minutes="${attr(p.minutes)}" data-minutes-known="${p.minutesKnown}" data-minutes-count="${p.minutesCount}" data-rating="${attr(p.rating)}" data-rated="${p.rated}"><td class="team"><button class="text-button" data-player="${esc(p.id)}" title="${esc(p.name)}">${esc(p.name)}</button>${ctx.posBadge(p.id)}</td>${cells}<td class="lu-t">${p.starts}</td><td class="lu-t">${p.subs}${p.unknownRole?`<small class="player-partial" title="Played, starter flag not recorded">+${p.unknownRole} ?</small>`:''}</td><td class="lu-t">${minutes}</td><td class="lu-t">${p.rating==null?'—':`<span class="rtg" style="--rc:${ctx.ratingColor(p.rating)}">${p.rating.toFixed(2)}</span>`}<small class="player-partial">${p.rated}/${p.apps} rated</small></td></tr>`;
 }).join('');
 const key='<div class="lu-key"><span><i class="lu-cell lu-start" style="--rc:var(--accent)"></i>Started</span><span><i class="lu-cell lu-sub" style="--rc:var(--accent)"></i>Came on</span><span><i class="lu-cell lu-unknown" style="--rc:var(--accent)"></i>Played, role not recorded</span><span><i class="lu-cell lu-start lu-unrated"></i>Unrated</span></div>';
 return `<div class="panel" data-lu-grid data-grid-players="${g.length}" data-grid-matches="${c.scope}">${head}<p class="note">${plural(g.length,'player')} · one column per match, oldest first (opponent badge, H home, A away) · colour = FotMob match rating · select a square or a badge to open the match</p>${key}<div class="scroll"><table class="lu-grid"><thead><tr><th class="team">Player</th>${heads}<th class="lu-t">Starts</th><th class="lu-t">Subs</th><th class="lu-t" title="Minutes, a total only when every appearance has minutes">MIN</th><th class="lu-t" title="Mean FotMob match rating over rated appearances">RTG</th></tr></thead><tbody>${rows}</tbody></table></div><p class="note">Subs counts players who came on; a dash in MIN means some appearance has unknown minutes, with the known-only sum beside it</p></div>`;
}
function rotationHtml(v){
 const r=v.rotation,c=v.coverage;
 if(!c.scope)return '';
 const tile=(k,val,small,extra)=>`<div><span>${k}</span><strong${extra}>${val}</strong>${small?`<small>${small}</small>`:''}</div>`;
 const attrs=`data-lu-rotation data-rot-used="${r.used}" data-rot-regulars="${r.regulars}" data-rot-covered="${r.covered}" data-rot-pairs="${r.pairs}" data-rot-changes-mean="${attr(r.changesMean)}" data-rot-unchanged="${r.unchanged}"`;
 return `<div class="panel" ${attrs}><div class="home-section-head"><h2>Rotation</h2></div><div class="club-kpis">${tile('Players used',r.used,'with an appearance','')}${tile(`${REGULAR_STARTS}+ starts`,r.regulars,'players','')}${tile('Changes per match',r.changesMean==null?'—':r.changesMean.toFixed(2),`${plural(r.pairs,'pair')} of consecutive matches`,'')}${tile('Unchanged XI',r.pairs?`${r.unchanged} of ${r.pairs}`:'—','pairs with the same eleven','')}</div><p class="note">Changes = starters who were not in the previous covered match's XI, averaged over consecutive covered matches (${r.covered} of ${c.scope} name all 11 starters; a pair can span a match with no named XI)</p></div>`;
}
export function lineupsHtml(v,ctx){return coverageHtml(v)+usualHtml(v,ctx)+formationsHtml(v)+gridHtml(v,ctx)+rotationHtml(v);}

// ---- Team of the Round (Comps -> league or UEFA competition -> Team of the Round) --------------------------------------
// Reads /api/lineups?competition=&round= (the round's played fixtures with their player lines) and the dated position ledger.
// DEFINITIONS (the view's headline numbers; also written to data- attributes)
//   round      the competition's fixtures that carry the same `round` (a league round or a UEFA league-phase matchday). Played = a
//              result with a kickoff day not after the snapshot's cutoff. A round is listed once one fixture is played. Its dates are
//              the Europe/London days of its played fixtures. Default round: the highest one whose fixtures are all played, else
//              the highest started one.
//   eligible   a player line of a played fixture of the round with minutes >= 60, a numeric rating and a position group (GK, DF, MF
//              or FW) from the dated ledger on the round's last played kickoff day (the stored match date, as the ledger dates its
//              listings; never a later day). An unknown minutes value or rating is never 60 or a rating. A rated player with 60+
//              minutes and no listed position is counted apart (`noPosition`). A player id found on two lines counts once, by his
//              best line (`duplicates`).
//   order      rating (high first), minutes (high first), goals + assists (high first; an unknown count is 0 for this ordering
//              only), name (case and accents ignored), exact name, id.
//   XI         in that order the first 1 GK, 4 DF, 3 MF and 3 FW (4-3-3 by position group). A group with fewer eligible players
//              than slots draws those it has and says so.   Top 10: the first ten eligible players of all groups together.
//   drawing    one column per group (GK, DF, MF, FW). Inside a group the picks run top to bottom (their left to right) in the order
//              of their own `at` y in the match each was picked from, evenly spaced; when any pick of a group has no place the
//              group keeps selection order. Everyone attacks right (own goal 0 to the opposing goal 1).
//   matches    played fixtures of the round in the payload; `noLineup` = no retained player line at all, `noRatings` = lines but no
//              numeric rating. Both stay out of the XI.
export const TOTR_MIN_MINUTES=60,TOTR_TOP=10,TOTR_SLOTS=[['GK',1],['DF',4],['MF',3],['FW',3]];
const TOTR_X={GK:9,DF:31,MF:57,FW:83},MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const dayText=d=>`${+d.slice(8,10)} ${MONTHS[+d.slice(5,7)-1]}`,cmpText=(a,b)=>a<b?-1:a>b?1:0;
const fold=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
export const daySpan=(first,last)=>first===last?dayText(first):first.slice(0,7)===last.slice(0,7)?`${+first.slice(8,10)}–${dayText(last)}`:`${dayText(first)}–${dayText(last)}`;
const roundOrder=(a,b)=>typeof a.round==='number'&&typeof b.round==='number'?a.round-b.round:String(a.round).localeCompare(String(b.round),undefined,{numeric:true});
// The competition's rounds that have at least one played fixture, in round order, from the snapshot's fixture list (/api/agenda).
export function roundList(fixtures,competition,asOf){
 const by=new Map();
 for(const f of fixtures||[]){
  if(f.competition!==competition||f.round==null)continue;
  const key=String(f.round);let r=by.get(key);if(!r)by.set(key,r={round:f.round,total:0,days:[]});
  r.total++;
  if(f.result&&f.kickoff.slice(0,10)<=asOf)r.days.push(ukDay(f.kickoff,f.competition));
 }
 return [...by.values()].filter(r=>r.days.length).map(r=>{r.days.sort();return {round:r.round,total:r.total,played:r.days.length,complete:r.days.length===r.total,first:r.days[0],last:r.days.at(-1)};}).sort(roundOrder);
}
export const defaultRound=rounds=>{const done=rounds.filter(r=>r.complete);return (done.length?done:rounds).at(-1)||null;};
export const roundLabel=(r,word='Round')=>`${word} ${r.round} · ${r.played} of ${r.total} played · ${daySpan(r.first,r.last)}`;
export const totrOrder=(a,b)=>b.rating-a.rating||b.minutes-a.minutes||b.ga-a.ga||cmpText(fold(a.name),fold(b.name))||cmpText(a.name,b.name)||cmpText(a.id,b.id);
// `positionFor(day)` returns the function id -> position code (or null) as of that calendar day.
export function teamOfRound(data,positionFor){
 const matches=(data?.matches||[]).filter(m=>m.fixture?.result&&m.fixture.kickoff.slice(0,10)<=data.as_of);
 const day=matches.reduce((d,m)=>m.fixture.kickoff.slice(0,10)>d?m.fixture.kickoff.slice(0,10):d,''),positionAt=positionFor(day)||(()=>null);
 const n={matches:matches.length,noLineup:0,noRatings:0,lines:0,rated:0,qualified:0,noPosition:0,duplicates:0},all=[];
 for(const m of matches){
  const f=m.fixture,players=m.players||[];
  if(!players.length){n.noLineup++;continue;}
  let any=false;
  for(const p of players){
   n.lines++;
   if(!finite(p.rating))continue;
   any=true;n.rated++;
   if(!finite(p.minutes)||p.minutes<TOTR_MIN_MINUTES||!['home','away'].includes(p.side))continue;
   n.qualified++;
   const group=positionAt(p.id);
   if(!POSITION_CODES.includes(group)){n.noPosition++;continue;}
   const home=p.side==='home',goals=finite(p.goals)?p.goals:null,assists=finite(p.assists)?p.assists:null;
   all.push({id:p.id,name:p.name||'',group,team:f[p.side],opponent:f[home?'away':'home'],home,own:f.result[home?0:1],against:f.result[home?1:0],fixture:f,key:fixtureKey(f),
    minutes:p.minutes,rating:p.rating,goals,assists,xg:finite(p.xg)?p.xg:null,xa:finite(p.xa)?p.xa:null,ga:(goals??0)+(assists??0),
    at:hasPlace(p)?p.at:null,starter:p.starter===true});
  }
  if(!any)n.noRatings++;
 }
 all.sort(totrOrder);
 const seen=new Set(),cands=[];
 for(const c of all){if(seen.has(c.id)){n.duplicates++;continue;}seen.add(c.id);cands.push(c);}
 const groups=TOTR_SLOTS.map(([code,slots])=>{
  const picks=cands.filter(c=>c.group===code).slice(0,slots);picks.forEach((c,i)=>{c.groupRank=i;});
  const placed=picks.length>0&&picks.every(c=>c.at);
  const drawn=placed?[...picks].sort((a,b)=>a.at[1]-b.at[1]||a.groupRank-b.groupRank):picks;
  drawn.forEach((c,i)=>{c.draw=i;c.x=TOTR_X[code];c.y=PITCH_H*(i+1)/(drawn.length+1);});
  return {code,slots,eligible:cands.filter(c=>c.group===code).length,picks,drawn,placed,short:picks.length<slots};
 });
 const xi=groups.flatMap(g=>g.picks);
 return {competition:data?.scope?.competition,round:data?.scope?.round,day,counts:{...n,eligible:cands.length},groups,xi,top:cands.slice(0,TOTR_TOP),cands};
}

const posAbbr=code=>code?`<abbr class="pos" data-pos="${code}" title="${esc(POSITION_NAMES[code])}">${code}</abbr>`:'';
const goalsText=c=>[c.goals>0?plural(c.goals,'goal'):'',c.assists>0?plural(c.assists,'assist'):''].filter(Boolean).join(', ');
export function roundPickerHtml(rounds,selected,word,heading){ // heading: the competition's name
 const opts=rounds.map(r=>`<option value="${esc(String(r.round))}"${String(r.round)===String(selected)?' selected':''}>${esc(roundLabel(r,word))}</option>`).join('');
 return `<div class="panel" data-totr-picker data-totr-rounds="${rounds.length}"><div class="home-section-head"><h2>${esc(heading)} · Team of the Round</h2></div><div class="row"><div><label for="totr-round">${esc(word)}</label><select id="totr-round">${opts}</select></div></div><p class="note">The best eleven by FotMob match rating in one ${word==='Matchday'?'matchday':'round'}: a record of what happened, not a forecast.</p></div>`;
}
function totrAttrs(v){
 const c=v.counts,ids=a=>a.map(x=>x.id).join(',');
 return `data-totr data-totr-comp="${esc(v.competition)}" data-totr-round="${esc(String(v.round))}" data-totr-day="${esc(v.day)}" data-totr-played="${c.matches}" data-totr-nolineup="${c.noLineup}" data-totr-noratings="${c.noRatings}" data-totr-lines="${c.lines}" data-totr-rated="${c.rated}" data-totr-qualified="${c.qualified}" data-totr-nopos="${c.noPosition}" data-totr-eligible="${c.eligible}" data-totr-dupes="${c.duplicates}" data-totr-xi="${esc(ids(v.xi))}" data-totr-top="${esc(ids(v.top))}" data-totr-short="${esc(v.groups.filter(g=>g.short).map(g=>g.code+':'+g.picks.length+'/'+g.slots).join(','))}"`;
}
function totrNotes(v,ctx){
 const c=v.counts,short=v.groups.filter(g=>g.short),unplaced=v.groups.filter(g=>g.picks.length&&!g.placed);
 const items=[
  `<b>${plural(c.matches,'match','matches')}</b> played in this ${ctx.word==='Matchday'?'matchday':'round'}${c.noLineup?` · <b>${c.noLineup} with no retained lineup data</b> (not in this XI)`:c.matches?' · every match has lineup data':''}${c.noRatings?` · <b>${plural(c.noRatings,'match','matches')} with player lines but no ratings</b> (not in this XI)`:''}`,
  `<b>Eligible</b>: played 60 or more minutes, has a FotMob rating and a position group (GK, DF, MF, FW) as listed on ${esc(dayText(v.day))}, the round's last match day · <b data-totr-eligible-count>${c.eligible}</b> players qualify`,
  `<b>${c.noPosition}</b> rated ${c.noPosition===1?'player':'players'} with 60+ minutes left out for having no listed position`,
  `<b>Order</b>: rating, then minutes, then goals + assists (unknown counts as 0 here only), then name · the XI is the best 1 goalkeeper, 4 defenders, 3 midfielders and 3 forwards (4-3-3 by position group, not the shape any team played)`,
  short.length?`<b>Short groups</b>: ${short.map(g=>`only ${g.picks.length} eligible ${g.picks.length===1?'player':'players'} for the ${g.slots} ${POSITION_NAMES[g.code].toLowerCase()} ${g.slots===1?'slot':'slots'}`).join('; ')}; drawn as they are`:'',
  `Dot colour and number = FotMob rating · gold ring = scored in the round · each group runs left to right as the players' own places in their match${unplaced.length?` (${unplaced.map(g=>g.code).join(', ')} evenly spaced: not every pick has a place)`:''}`,
  `Ratings are FotMob's published 0–10 values, not a MusSim output. This is the best by rating in this round, not a forecast.`];
 return `<ul class="totr-notes">${items.filter(Boolean).map(t=>`<li>${t}</li>`).join('')}</ul>`;
}
function totrPitch(v,ctx){
 const dots=v.groups.flatMap(g=>g.drawn).map(c=>{
  const own=`${c.own}–${c.against}`,desc=`${c.name}, ${POSITION_NAMES[c.group].toLowerCase()}, rating ${c.rating.toFixed(2)}, ${c.minutes} minutes${goalsText(c)?', '+goalsText(c):''}, from ${c.opponent} (${own})`;
  const tip=`<b>${esc(c.name)}</b> · ${esc(POSITION_NAMES[c.group])}<br>${ctx.badge(c.team)}${esc(c.team)}<br>Rating ${c.rating.toFixed(2)} · ${c.minutes} min${goalsText(c)?' · '+esc(goalsText(c)):''}<br><small>from ${esc(c.opponent)} (${own})</small>`;
  return {id:c.id,name:c.name,slot:null,x:c.x,y:c.y,rating:c.rating,title:'',
   extra:` role="button" tabindex="0" data-keyboard-action="totr-player" aria-label="${esc(desc+'. Open player')}" data-tip="${esc(tip)}" data-totr-player="${esc(c.id)}" data-totr-group="${c.group}" data-totr-rank="${c.groupRank}" data-totr-draw="${c.draw}" data-totr-rating="${c.rating}" data-totr-minutes="${c.minutes}" data-totr-goals="${attr(c.goals)}" data-totr-assists="${attr(c.assists)}" data-totr-match="${esc(c.key)}" data-totr-team="${esc(c.team)}" data-totr-placed="${c.at?1:0}"${c.goals>0?' data-totr-scored="1"':''}`};
 });
 return pitchBoardHtml(dots,{caption:`<b>${esc(ctx.title(v))}</b> · 4-3-3 by position group`,aria:`${ctx.title(v)}: the best eleven by rating, attacking right`,ratingColor:ctx.ratingColor,attrs:' data-totr-pitch'});
}
function totrTable(v,ctx){
 const head='<div class="home-section-head"><h2>Top performers</h2></div>';
 if(!v.top.length)return `<div class="panel" data-totr-top-panel data-totr-rows="0">${head}<p class="note">No eligible player in this round.</p></div>`;
 const num=(x,d)=>x==null?'—':d==null?String(x):x.toFixed(d);
 const rows=v.top.map((c,i)=>{
  const f=c.fixture,tip=`${f.home} ${f.result.join('–')} ${f.away}`;
  return `<tr data-totr-row="${esc(c.id)}" data-rank="${i+1}" data-group="${c.group}" data-rating="${c.rating}" data-minutes="${c.minutes}" data-goals="${attr(c.goals)}" data-xg="${attr(c.xg)}" data-assists="${attr(c.assists)}" data-xa="${attr(c.xa)}" data-totr-match="${esc(c.key)}"><td class="team"><span class="totr-who"><button class="text-button" data-totr-open="${esc(c.id)}" title="${esc(c.name)}">${esc(c.name)}</button>${posAbbr(c.group)}<small class="note totr-club" title="${esc(c.team)}">${ctx.badge(c.team)}${esc(teamCode(c.team))}</small></span></td><td class="tie"><button type="button" class="text-button totr-match" data-centre="${esc(c.key)}" data-centre-comp="${esc(f.competition)}" title="${esc(tip)}" aria-label="${esc(tip+'. Open match')}">${ctx.badge(f.home)}<abbr title="${esc(f.home)}">${esc(teamCode(f.home))}</abbr> <b>${f.result.join('–')}</b> ${ctx.badge(f.away)}<abbr title="${esc(f.away)}">${esc(teamCode(f.away))}</abbr></button></td><td>${c.minutes}</td><td>${num(c.goals)}</td><td>${num(c.xg,2)}</td><td>${num(c.assists)}</td><td>${num(c.xa,2)}</td><td><span class="rtg" style="--rc:${ctx.ratingColor(c.rating)}">${c.rating.toFixed(2)}</span></td></tr>`;
 }).join('');
 return `<div class="panel" data-totr-top-panel data-totr-rows="${v.top.length}">${head}<div class="scroll"><table class="totr-top"><thead><tr><th class="team">Player</th><th class="tie">Match</th><th title="Minutes played">MIN</th><th title="Goals (own goals and shootouts excluded)">G</th><th title="Expected goals, penalties included">xG</th><th title="Assists">A</th><th title="Expected assists">xA</th><th title="FotMob match rating, 0–10, to two decimals">RTG</th></tr></thead><tbody>${rows}</tbody></table></div><p class="note">The ${v.top.length} highest-ordered eligible players of all positions · the XI takes the best of each position group, so a fifth defender here is not on the pitch · — = not recorded (unknown is not 0) · xG includes penalties</p></div>`;
}
// The view for one round, from its lineups payload (the picker is drawn by the page with roundPickerHtml).
export function totrHtml(v,ctx){
 const none=v.counts.eligible===0;
 const body=none?`<p class="note" data-totr-empty>No eligible player in this round${v.counts.matches&&v.counts.noLineup===v.counts.matches?': none of its matches has retained lineup data':v.counts.rated===0?': no player line carries a rating':ctx.ledger===false?': the position ledger is not in this data':''}.</p>${totrNotes(v,ctx)}`
  :`<div class="totr-grid"><div class="totr-pitch">${totrPitch(v,ctx)}</div>${totrNotes(v,ctx)}</div>`;
 return `<div class="panel" ${totrAttrs(v)}><div class="home-section-head"><h2>Best XI · ${esc(ctx.word)} ${esc(String(v.round))}</h2></div>${body}</div>${totrTable(v,ctx)}`;
}
