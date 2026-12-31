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
import {esc,teamCode,fixtureInstant} from './workspace.mjs';
import {pitchBoardHtml,fixtureKey,PITCH_W,PITCH_H} from './match-centre.mjs';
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
