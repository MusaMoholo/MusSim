// Offline league scenarios. Keep the same fixture population in both arms.
// Picks fix one shared outcome for the two participants, including head-to-head games.
import {fixtureInstant, fixtureHtml, teamCode} from './workspace.mjs';

import {adjustmentImpact, renderFinishes, mulberry} from './scenario-lab.mjs';

const points = [[3, 0], [1, 1], [0, 3]];
const probability = p => Number.isFinite(p) && p >= 0 && p <= 1;
const involves = (game, team) => game.home === team || game.away === team;
const error = message => { throw new Error(message); };

export function schedule(block, gw) {
  const {competition, teams} = block;
  if (!Array.isArray(gw?.fixtures) || !teams?.length || !teams.every(t => Number.isInteger(t.now?.pts) && Number.isInteger(t.now.pl)))
    error('This date has no complete league table and fixture list. Choose another snapshot.');
  const names = teams.map(t => t.team).sort();
  const games = [], seen = new Set();
  for (const fixture of gw.fixtures) {
    if (fixture.result) continue;
    const {home, away, ladder, kickoff} = fixture;
    const homeId = names.indexOf(home), awayId = names.indexOf(away);
    // The ordered pair occurs once per league season. Index by full names on the pinned
    // snapshot so URL length stays bounded even when the entire run-in is picked.
    const id = homeId * names.length + awayId;
    if (homeId < 0 || awayId < 0 || home === away || seen.has(id))
      error('A pairing is missing or repeated. The run-in cannot be calculated.');
    seen.add(id);
    const p = [ladder?.h1, ladder?.d, ladder?.a1], sum = p[0] + p[1] + p[2];
    if (!p.every(probability) || Math.abs(sum - 1) > 0.00010001)
      error(`Missing or invalid result probabilities for ${home} v ${away}.`);
    const instant = fixtureInstant(kickoff, competition);
    games.push({...fixture, competition, id, instant, p: p.map(x => x / sum)});
  }
  if (new Set(names).size !== names.length || teams.some(t =>
    games.filter(g => involves(g, t.team)).length + t.now.pl !== 2 * (teams.length - 1)))
    error('This date has an incomplete run-in. Choose a snapshot with all remaining games.');
  return games.sort((a,b) => (a.instant || Infinity) - (b.instant || Infinity) || a.id - b.id);
}

// Convolve the distribution of remaining points (or the difference in points).
// A direct meeting moves the gap by +3, 0 or −3 in ONE step. Only distinct games
// are treated as independent. No sampled seasons, tie-breaks or qualification rules.
function distribution(games, picks, club, rival, start, observe) {
  let mass = new Map([[start, 1]]);
  for (const g of games) {
    const home = Number(g.home === club) - Number(g.home === rival);
    const away = Number(g.away === club) - Number(g.away === rival);
    if (!home && !away) continue;
    const next = new Map();
    points.forEach(([h,a], i) => {
      const weight = picks.has(g.id) ? Number(picks.get(g.id) === i) : g.p[i];
      if (!weight) return;
      const step = home * h + away * a;
      for (const [pts, chance] of mass)
        next.set(pts + step, (next.get(pts + step) || 0) + weight * chance);
    });
    mass = next;
    observe?.(g, mass);
  }
  return mass;
}

const ukDay = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'});

// A point on the chart is the close of a UK match day. Keep the joint gap
// distribution until then, including every fixture on that day exactly once.
export function gapPath(block, gw, club, rival) {
  const row = name => block.teams.find(t => t.team === name);
  const games = schedule(block, gw).filter(g => involves(g,club) || involves(g,rival));
  if (club === rival || !row(club) || !row(rival)) error('Choose two different clubs in this league.');
  let played = row(club).now.pl, rivalPlayed = row(rival).now.pl;
  const start = row(club).now.pts - row(rival).now.pts;
  const path = [{day:null, played, rivalPlayed, games:[], mean:start, low:start, high:start}];
  const days = games.map(g => {
    if (!Number.isFinite(g.instant)) error(`Missing kickoff for ${g.home} v ${g.away}. A dated comparison is unavailable.`);
    return ukDay.format(g.instant);
  });
  let batch = [], i = 0;
  distribution(games, new Map(), club, rival, start, (game, mass) => {
    const day = days[i++];
    batch.push(game);
    if (involves(game,club)) played++;
    if (involves(game,rival)) rivalPlayed++;
    if (day === days[i]) return;
    const sorted = [...mass].sort(([a],[b]) => a-b);
    const quantile = q => {
      let sum = 0;
      for (const [value,p] of sorted) if ((sum += p) >= q - 1e-12) return value;
    };
    path.push({day, games:batch, played, rivalPlayed, low:quantile(.1), high:quantile(.9),
      mean:sorted.reduce((sum,[value,p]) => sum + value*p, 0)});
    batch = [];
  });
  return path;
}

function validated(block, games, picks, adjustments) {
  const teams = new Set(block.teams.map(t => t.team));
  const byID = new Map(games.map(g => [g.id, g]));
  for (const [id,i] of picks) if (!points[i] || !Number.isInteger(i) || !byID.has(id))
    error('A saved pick is unavailable for this snapshot.');
  if (!(adjustments instanceof Map) || adjustments.size > 6) error('Adjust up to six clubs.');
  for (const [team,n] of adjustments) if (!teams.has(team) || !Number.isInteger(n) || Math.abs(n)>100)
    error('Choose a club and up to 100 whole points.');
}

export function calculate(block, games, picks, club, rival, target, adjustments=new Map()) {
  validated(block, games, picks, adjustments);
  const rows = new Map(block.teams.map(t => {
    const shift = adjustments.get(t.team) || 0;
    return [t.team, {team:t.team, now:t.now.pts, shift, expected:t.now.pts+shift, picked:0}];
  }));
  if (!rows.has(club) || !rows.has(rival) || rival === club || !Number.isInteger(target)) error('Select two different clubs and a points target.');
  for (const g of games) {
    [g.home, g.away].forEach((team, side) => {
      const row = rows.get(team);
      if (picks.has(g.id)) {
        row.expected += points[picks.get(g.id)][side];
        row.picked++;
      } else {
        row.expected += 3 * g.p[side * 2] + g.p[1];
      }
    });
  }
  const own = rows.get(club), other = rows.get(rival);
  let reach = 0, ahead = 0, level = 0, behind = 0;
  for (const [pts,p] of distribution(games, picks, club, null, own.now + own.shift)) if (pts >= target) reach += p;
  for (const [gap,p] of distribution(games, picks, club, rival, own.now + own.shift - other.now - other.shift)) {
    if (gap > 0) ahead += p;
    else if (gap === 0) level += p;
    else behind += p;
  }
  const table = [...rows.values()].sort((a,b) => b.expected - a.expected || a.team.localeCompare(b.team));
  return {table, expected:own.expected, reach, ahead, level, behind};
}

// Build once per open lab and pinned schedule, only on request. Each sample has one
// result per fixture and one random tie priority per club, shared by both rankings.
// Changing a pick replaces the sampled points for both sides. No independent club
// totals, no transfer of a change from one population to another.
export function finishSampler(block, games, sims=10000) {
  const teams=block.teams, n=teams.length, index=new Map(teams.map((t,i)=>[t.team,i]));
  const ucl=block.ucl_spots||0, relegated=block.relegated||0, random=mulberry(1);
  const pairs=games.map(g=>({id:g.id,h:index.get(g.home),a:index.get(g.away),p:g.p,draw:new Uint8Array(sims)}));
  const base=new Float64Array(n*sims), place=new Uint8Array(n*sims), order=Array.from(index.values());
  const ranks=()=>Array.from({length:n},()=>new Uint32Array(n)), original=ranks();
  for(let w=0;w<sims;w++){
    const offset=w*n;
    for(let i=0;i<n;i++)base[offset+i]=teams[i].now.pts+random();
    for(const g of pairs){
      const x=random(), r=g.draw[w]=x<g.p[0]?0:x<g.p[0]+g.p[1]?1:2;
      base[offset+g.h]+=points[r][0];
      base[offset+g.a]+=points[r][1];
    }
    order.sort((a,b)=>base[offset+b]-base[offset+a]||a-b);
    for(let r=0;r<n;r++){place[offset+order[r]]=r;original[order[r]][r]++;}
  }
  const [club,rival]=teams.map(t=>t.team);
  const means=(picks,adj)=>new Map(calculate(block,games,picks,club,rival,0,adj).table.map(r=>[r.team,r.expected]));
  const originalMean=means(new Map(),new Map());
  return (picks,adj)=>{
    const expected=means(picks,adj), after=ranks(), scores=new Float64Array(n);
    const shift=teams.map(t=>adj.get(t.team)||0);
    const places=new Uint8Array(n*sims);
    const locked=pairs.filter(g=>picks.has(g.id)).map(g=>({...g,value:points[picks.get(g.id)]}));
    const squares=Array.from({length:n},()=>({position:0,title:0,top4:0,ucl:0,releg:0}));
    for(let w=0;w<sims;w++){
      const offset=w*n;
      for(let i=0;i<n;i++)scores[i]=base[offset+i]+shift[i];
      for(const g of locked){
        const prior=points[g.draw[w]];
        scores[g.h]+=g.value[0]-prior[0];
        scores[g.a]+=g.value[1]-prior[1];
      }
      order.sort((a,b)=>scores[b]-scores[a]||a-b);
      for(let r=0;r<n;r++){
        const i=order[r], b=place[offset+i], sq=squares[i];
        places[offset+i]=r;
        after[i][r]++;
        sq.position+=(r-b)**2;
        sq.title+=(r===0)!==(b===0);
        sq.top4+=(r<4)!==(b<4);
        sq.ucl+=(r<ucl)!==(b<ucl);
        sq.releg+=(r>=n-relegated)!==(b>=n-relegated);
      }
    }
    const rows=teams.map(({team},i)=>{
      const dist={baseline:Array.from(original[i],x=>x/sims),scenario:Array.from(after[i],x=>x/sims)};
      const measure=(key,f)=>{
        const baseline=f(dist.baseline),scenario=f(dist.scenario);
        return {baseline,scenario,se:Math.sqrt(Math.max(0,squares[i][key]/sims-(scenario-baseline)**2)/sims)};
      };
      const share=(a,l,r)=>a.slice(l,r).reduce((s,x)=>s+x,0);
      return {team,adjusted:!!shift[i],adjustment:shift[i],dist,
        points:{baseline:originalMean.get(team),scenario:expected.get(team),se:0},
        position:measure('position',a=>a.reduce((s,v,k)=>s+v*(k+1),0)),
        title:measure('title',a=>a[0]),top4:measure('top4',a=>share(a,0,4)),
        ucl:ucl?measure('ucl',a=>share(a,0,ucl)):null,
        releg:measure('releg',a=>share(a,n-relegated,n))};
    }).sort((a,b)=>a.position.scenario-b.position.scenario||a.team.localeCompare(b.team));
    return {rows,sims,uclSpots:ucl,relegated,joint:true,places};
  };
}

// A saved reference contains assumptions only. Both arms answer the same
// question (club, rival and target) and must resolve on this exact forecast.
function encodePicks(picks,size) {
  const codes=Array(size*size).fill('-');
  for (const [id,i] of picks) codes[id]='HDA'[i];
  return codes.join('').replace(/-+$/,'');
}
function pinCase(block,source,picks,adjustments) {
  return {competition:block.competition,date:source.date,revision:source.projection_sha256,
    picks:encodePicks(picks,block.teams.length),
    adjustments:Array.from(adjustments,([team,points])=>({team,points}))};
}
export function readCase(block,games,source,saved) {
  if (!source.date || !source.projection_sha256 || saved?.date!==source.date ||
      saved?.revision!==source.projection_sha256 || saved?.competition!==block.competition)
    error('Cases require the same league, snapshot date and forecast revision.');
  if (typeof saved.picks!=='string' || saved.picks.length>block.teams.length**2 ||
      !Array.isArray(saved.adjustments) || saved.adjustments.length>6)
    error('Saved case is incomplete.');
  const picks=new Map(), adjustments=new Map();
  for (let id=0; id<saved.picks.length; id++)
    if (saved.picks[id]!=='-') picks.set(id,'HDA'.indexOf(saved.picks[id]));
  for (const item of saved.adjustments) {
    if (!item?.points || adjustments.has(item.team)) error('Saved case has invalid points changes.');
    adjustments.set(item.team,item.points);
  }
  validated(block,games,picks,adjustments);
  return {picks,adjustments};
}

// Fraction of paired seasons in which B finishes higher, including those
// with identical random tie priorities. Marginal ranks alone cannot give it.
export function caseRanks(block,a,b) {
  const n=block.teams.length;
  const byClub=sample=>new Map(sample.rows.map(r=>[r.team,r.position.scenario]));
  const before=byClub(a), after=byClub(b);
  return block.teams.map(({team},i)=>{
    let higher=0;
    for(let j=i;j<a.places.length;j+=n) if(b.places[j]<a.places[j]) higher++;
    return {team,a:before.get(team),b:after.get(team),higher:higher/a.sims};
  }).sort((a,b)=>a.b-b.b||a.team.localeCompare(b.team));
}

const pct = value => (100 * value).toFixed(1) + '%';
const signed = value => Math.abs(value) < 0.05 ? '0.0' : (value > 0 ? '+' : '−') + Math.abs(value).toFixed(1);
const delta = (value, unit = '') => `<span class="${Math.abs(value)<0.05?'sc-flat':value>0?'sc-good':'sc-bad'}">${signed(value)}${unit}</span>`;
const choices = ['Home', 'Draw', 'Away'];

export function mountRunIn(host, ctx) {
  const {block, gw, source, esc, badge, label, fixture, onChange, state} = ctx;
  let games=[], unavailable='';
  try { games=schedule(block,gw); }
  catch (e) {
    if (!block.teams?.every(t=>t.pts?.dist?.length)) throw e;
    unavailable=e.message;
  }
  const teams = block.teams.map(t => t.team).sort((a,b) => a.localeCompare(b));
  const max = 6 * (teams.length - 1) + 100; // A positive points adjustment can exceed the unadjusted ceiling.
  const saved = state?.competition === block.competition && state.date === source.date && state.revision === source.projection_sha256 ? state : null;
  const entry = fixture && games.find(g => g.home === fixture.home && g.away === fixture.away && g.instant === fixtureInstant(fixture.kickoff, block.competition));
  const legacy = ctx.adjust?.competition===block.competition && (!state || saved) ? ctx.adjust : null;
  const initial = saved?.club || legacy?.focus || legacy?.adj?.[0]?.team;
  let club = entry?.home || (teams.includes(initial) ? initial : block.teams[0].team);
  const mean = team => block.teams.find(t => t.team === team).mean_pts;
  const nearest = () => teams.filter(t => t !== club).sort((a,b) => Math.abs(mean(a)-mean(club)) - Math.abs(mean(b)-mean(club)) || a.localeCompare(b))[0];
  let rival = entry?.away || (teams.includes(saved?.rival) && saved.rival !== club ? saved.rival : nearest());
  const defaultTarget = () => Math.min(max, Math.ceil((mean(club) || 0) / 5) * 5);
  let target = saved?.club === club && Number.isInteger(saved?.target) && saved.target >= 0 && saved.target <= max ? saved.target : defaultTarget();
  const rounds = [...new Set(games.map(g => g.round).filter(Number.isInteger))].sort((a,b) => a-b);
  const filters = () => [['both','Both clubs'],['club',club],['rival',rival],['picked','My picks'],...rounds.map(r => [String(r),'Gameweek '+r])];
  let filter = !entry && filters().some(([key]) => key === saved?.filter) ? saved.filter : 'both';
  let first = entry?.id ?? saved?.first, limit = 6, picks = new Map(), undo = [];
  let notice = fixture && !entry ? 'That match is unavailable on this date. Showing the remaining games.' : '';
  if (saved?.picks && !unavailable) {
    for (const g of games) {
      const code = saved.picks[g.id];
      if (['H','D','A'].includes(code)) picks.set(g.id, 'HDA'.indexOf(code));
    }
    if (typeof saved.picks !== 'string' || saved.picks.replaceAll('-', '').length !== picks.size) {
      notice = 'Some saved results no longer match this fixture list. All picks were cleared.';
      picks.clear();
    }
  }
  let adjustments=new Map(), editClub=!entry && teams.includes(saved?.editor)?saved.editor:club;
  let sort=saved?.sort || legacy?.sort, sampler=null, finishes=null;
  let showFinishes=!!(unavailable || saved?.finishes || legacy?.adj?.length);
  let warning=unavailable && saved?.picks ? 'Saved fixture picks are unavailable on this date.' : '';
  const restored=saved?.adjustments ?? legacy?.adj ?? [];
  try {
    if (!Array.isArray(restored)) error('Invalid adjustments');
    for (const entry of restored) {
      if (!entry?.points || adjustments.has(entry.team)) error('Invalid adjustment');
      adjustments.set(entry.team,entry.points);
    }
    validated(block,games,picks,adjustments);
  } catch {
    warning='Saved points changes could not be applied to this league. Review the scenario.';
    adjustments.clear();
  }
  const list=()=>Array.from(adjustments,([team,points])=>({team,points}));
  const q = id => host.querySelector('#ri-' + id);
  const options = (rows, value) => rows.map(([v,title]) => `<option value="${esc(v)}"${v===value?' selected':''}>${esc(title)}</option>`).join('');
  const clubOptions = skip => teams.filter(t => t !== skip).map(t => [t,t]);
  const name = t => `<span class="sc-club">${badge(t)}<span class="sc-name">${esc(t)}</span><abbr class="sc-code" title="${esc(t)}" aria-label="${esc(t)}">${esc(teamCode(t))}</abbr></span>`;
  // Examples change just the named clubs. Picks and other clubs' adjustments survive.
  const ranked=(field,dir)=>[...block.teams].sort((a,b)=>dir*(a[field]-b[field])||a.team.localeCompare(b.team));
  const [leader,second]=ranked('p_win',-1), byPlace=ranked('mean_pos',1), danger=ranked('p_releg',-1)[0];
  const examples=[[[leader.team,-6]],[[leader.team,-3],[second.team,3]]];
  if (byPlace.length>=5) examples.push([[byPlace[3].team,-3],[byPlace[4].team,3]]);
  if (danger.p_releg>0) examples.push([[danger.team,6]]);
  const exampleLabel=entries=>entries.map(([team,n])=>team+' '+(n<0?'−':'+')+Math.abs(n)).join(' · ');
  const persist = () => {
    const current=pinCase(block,source,picks,adjustments);
    if(unavailable && typeof saved?.picks==='string')current.picks=saved.picks;
    if(reference)current.reference=pinCase(block,source,reference.picks,reference.adjustments);
    onChange({...current,club,rival,target,filter,first,editor:editClub,finishes:showFinishes,sort});
  };

  host.innerHTML = `<section class="panel ri-top">
    <div class="ri-heading"><h2>Scenario Lab</h2><span class="note">Results through ${esc(ctx.cutoff)}</span></div>
    <div class="ri-controls">
      <div><label for="ri-club">Club</label><select id="ri-club">${options(clubOptions(),club)}</select></div>
      <div><label for="ri-rival">Rival</label><select id="ri-rival"></select></div>
      <div><label for="ri-target">Target pts</label><input id="ri-target" type="number" inputmode="numeric" min="0" max="${max}" step="1" value="${target}"></div>
    </div>
    <div class="ri-actions">
      <button type="button" class="ghost" id="ri-adjust" aria-controls="ri-editor" aria-expanded="false">Adjust points</button>
      <button type="button" class="ghost" id="ri-undo">Undo</button>
      <button type="button" class="ghost" id="ri-clear">Clear all</button>
    </div>
    <section id="ri-editor" aria-label="Points adjustment" hidden>
      <div class="ri-edit-line">
        <div><label for="sc-club">Change points for</label><select id="sc-club">${options(clubOptions(),editClub)}</select></div>
        <div><label for="sc-kind">Action</label><select id="sc-kind"><option value="-1">Deduct</option><option value="1">Award</option></select></div>
        <div><label for="sc-points">Points</label><input type="number" inputmode="numeric" min="0" max="100" step="1" id="sc-points" placeholder="0"></div>
        <button type="button" id="ri-apply">Apply</button>
      </div>
      <div class="ri-presets" aria-label="Quick adjustments">${[-3,-6,-9,-10,-12,-15,3,6].map(v=>`<button type="button" class="sc-chip" data-sc-key="${v<0?'d':'a'}${Math.abs(v)}" data-sc-points="${v}">${v<0?'−':'+'}${Math.abs(v)}</button>`).join('')}</div>
      <select id="ri-example" aria-label="Apply an example points change">${options([['','Try an example…'],...examples.map((a,i)=>[String(i),exampleLabel(a)])],'')}</select>
      <p class="note">Up to six clubs, 100 points each. A preset or example replaces the points change for each named club.</p>
    </section>
    <ul id="ri-applied" class="sc-applied" aria-label="Points changes"></ul>
    <p id="ri-warning" class="note" role="alert"></p>
    <section id="ri-cases" aria-label="Compare scenarios">
      <div id="ri-case-start" class="ri-links">
        <button type="button" class="ghost" id="ri-freeze">Save A &amp; edit B</button>
        <select id="ri-case-saved" aria-label="Use a saved scenario as A"></select>
      </div>
      <div id="ri-case-live" hidden>
        <div class="ri-links">
          <b>Editing B</b>
          <button type="button" class="ghost" id="ri-case-swap">Swap A &amp; B</button>
          <button type="button" class="ghost" id="ri-case-stop">Keep B only</button>
        </div>
        <p class="note">Picks and points changes update B. Both cases use the selected club, rival and target. Save this view to keep the pair.</p>
      </div>
      <p id="ri-case-alert" role="alert" class="note zbad"></p>
    </section>
    <div id="ri-impact" tabindex="-1" role="status" aria-live="polite"></div>
    <div id="ri-case-details" hidden>
      <details id="ri-case-diff"><summary></summary><div class="ri-case-list"></div></details>
      <details id="ri-case-ranks"><summary>All clubs · finishing positions</summary>
        <div class="scroll" role="region" tabindex="0" aria-label="Paired finishing positions">
          <table><thead><tr><th class="team">Club</th><th>A</th><th>B</th><th>Gain</th><th>Higher</th></tr></thead><tbody></tbody></table>
        </div>
        <p class="note">Mean place over 10,000 shared seasons. Gain is places climbed in B. Higher is the share finishing above their own A position, with identical tie-breaks.</p>
      </details>
    </div>
    <div class="ri-links">
      <button class="ghost" id="ri-chances" aria-controls="ri-finish" aria-expanded="false">Finishing chances</button>
      <button class="ghost" id="ri-see-picks" aria-label="Jump to pick results">Picks ↓</button>
      <button class="ghost" id="ri-see-table" aria-label="Jump to projected points table">Table ↓</button>
    </div>
    <details class="ri-method"><summary>How the estimates work</summary>
      <p>Base starts with points earned and the stored win, draw and loss chances. Each pick fixes a single result for both clubs. Each points change applies once to the final total. Unpicked fixtures are independent.</p>
      <p>The target and head-to-head chances use the full distribution of points. Level means equal points before tie-breaks. Finishing places use paired samples from that same fixture list with random tie-breaks. Estimates can differ from Forecast Overview.</p>
    </details>
    <div id="ri-finish" hidden></div>
  </section>
  <div class="ri-columns" id="ri-columns">
    <section class="panel ri-fixtures" id="ri-fixtures">
      <div class="ri-heading"><h2>Pick results</h2><button class="ghost" id="ri-clear-picks">Clear picks</button></div>
      <div class="ri-heading"><select id="ri-filter" aria-label="Show fixtures"></select><button class="ghost" id="ri-wins"></button></div>
      <p class="note" id="ri-info"></p>
      <button id="ri-jump" hidden></button>
      <div id="ri-games"></div><button class="ghost" id="ri-more">More fixtures</button>
    </section>
    <div><section class="panel ri-league" id="ri-league" tabindex="-1">
      <div class="ri-heading"><h2>Projected points</h2><span class="note" id="ri-count"></span></div>
      <div class="scroll" tabindex="0" role="region" aria-label="League by expected final points">
        <table><thead><tr><th class="team">Club</th><th>Base</th><th title="Change from picked results">Picks</th><th title="Points adjustments">Adj.</th><th>Final</th><th>Δ</th></tr></thead><tbody id="ri-table"></tbody></table>
      </div><p class="note">Base + picks + adjustments = final points before rounding. Δ shows the total change.</p>
      <button type="button" class="ghost" id="ri-back">Back to scenario ↑</button>
    </section></div>
  </div>`;
  let reference=null;
  const available=!unavailable && !!source.date && !!source.projection_sha256;
  const noticeCase=message=>{q('case-alert').textContent=message;};
  const records=[];
  for(const view of ctx.savedViews || []) {
    const h=new URLSearchParams(view.hash.slice(1));
    if(h.get('view')!=='scenarios' || !h.has('runin'))continue;
    try {
      const data=JSON.parse(h.get('runin'));
      if(h.get('date')!==data.date || h.get('pr')!==data.revision || h.get('tab')!==data.competition)continue;
      records.push({title:view.name,data});
    } catch { /* A malformed link cannot supply a case. */ }
  }
  const selectCase=q('case-saved');
  selectCase.hidden=!records.length;
  selectCase.innerHTML=options([['','Use saved view as A'],...records.map((r,i)=>[String(i),r.title])],'');
  if (state?.reference && available) {
    try {
      readCase(block,games,source,state);
      reference=readCase(block,games,source,state.reference);
    } catch(e) {noticeCase('Comparison unavailable. '+e.message);}
  }
  function changeReference(next) {
    reference=next;
    undo=[];
    noticeCase('');
    update(reference?'case-swap':'freeze');
  }
  q('freeze').onclick=()=>changeReference({picks:new Map(picks),adjustments:new Map(adjustments)});
  selectCase.onchange=()=>{
    if(!selectCase.value)return;
    const data=records[+selectCase.value].data;
    selectCase.value='';
    try {changeReference(readCase(block,games,source,data));}
    catch(e) {noticeCase('Cannot compare. '+e.message);}
  };
  q('case-stop').onclick=()=>changeReference(null);
  q('case-swap').onclick=()=>{
    const current={picks,adjustments,finishes};
    ({picks,adjustments,finishes}=reference);
    edit(editClub);
    changeReference(current);
  };
  function drawCases(b) {
    q('case-start').hidden=!available || !!reference;
    q('case-live').hidden=q('case-details').hidden=!reference;
    if(!available && state?.reference)noticeCase('Comparison needs a complete, dated fixture list.');
    q('clear').textContent=reference?'Clear B':'Clear all';
    q('see-table').textContent=reference?'B table ↓':'Table ↓';
    if(!reference)return;
    sampler ||= finishSampler(block,games);
    reference.finishes ||= sampler(reference.picks,reference.adjustments);
    finishes ||= sampler(picks,adjustments);
    const a=calculate(block,games,reference.picks,club,rival,target,reference.adjustments);
    const ranks=caseRanks(block,reference.finishes,finishes), focus=ranks.find(r=>r.team===club);
    const score=(key,title,isPct=true)=>{
      const fmt=isPct?pct:x=>x.toFixed(1), d=(b[key]-a[key])*(isPct?100:1);
      const gain=key==='behind'?-d:d;
      const tone=key==='level'||Math.abs(d)<.05?'sc-flat':gain>0?'sc-good':'sc-bad';
      return `<tr data-case-metric="${key}"><th scope="row">${title}</th><td>${fmt(a[key])}</td><td>${fmt(b[key])}</td><td class="${tone}">${signed(d)}${isPct?' pp':''}</td></tr>`;
    };
    q('impact').innerHTML=`<div id="ri-case-impact">
      <div class="ri-heading">${name(club)} <span class="note">vs</span> ${name(rival)}</div>
      <div class="scroll" role="region" tabindex="0" aria-label="Case outcomes for ${esc(club)}">
        <table><thead><tr><th>Outcome</th><th>A</th><th>B</th><th>Change</th></tr></thead>
        <tbody>${score('expected','Exp. points',false)}${score('reach',target+'+ points')}
          ${score('ahead','Ahead')}${score('level','Level')}${score('behind','Behind')}
          <tr data-case-metric="position"><th scope="row">Mean place</th><td>${focus.a.toFixed(1)}</td>
          <td>${focus.b.toFixed(1)}</td><td>${delta(focus.a-focus.b)}</td></tr>
        </tbody></table>
      </div>
      <p class="note">${esc(club)} against ${esc(rival)} on points. Positive place changes mean a climb. Changes use unrounded values.</p>
    </div>`;
    q('case-ranks').querySelector('tbody').innerHTML=ranks.map(r=>`<tr class="${r.team===club?'ri-home':r.team===rival?'ri-away':''}">
      <td class="team">${name(r.team)}</td><td>${r.a.toFixed(1)}</td><td>${r.b.toFixed(1)}</td>
      <td>${delta(r.a-r.b)}</td><td>${pct(r.higher)}</td></tr>`).join('');
    const rows=[],diff=q('case-diff');
    for(const team of teams){
      const a=reference.adjustments.get(team)||0,b=adjustments.get(team)||0;
      if(a||b)rows.push({changed:a!==b,show:()=>`${name(team)}<span>A ${signedPoints(a)} → B ${signedPoints(b)} pts</span>`});
    }
    const choice=i=>i==null?'Open':choices[i];
    for(const g of games){
      const a=reference.picks.get(g.id),b=picks.get(g.id);
      if(a!=null||b!=null)rows.push({changed:a!==b,show:()=>`${fixtureHtml(g,label(g.competition),{badge})}<span>A ${choice(a)} → B ${choice(b)}</span>`});
    }
    const changes=rows.filter(r=>r.changed).length;
    diff.querySelector('summary').textContent=changes?`Assumptions · ${changes} changed · ${rows.length-changes} shared`:'Same assumptions · '+rows.length+' shared';
    const list=diff.querySelector('.ri-case-list');
    diff.ontoggle=()=>{
      if(diff.open)list.innerHTML=rows.sort((a,b)=>Number(b.changed)-Number(a.changed)).map(r=>
        `<div class="${r.changed?'ri-different':''}">${r.show()}</div>`).join('') || '<p class="note">No picks or adjustments yet.</p>';
    };
    diff.ontoggle();
  }
  const gamesFor = team => games.filter(g => involves(g, team));
  const visible = () => {
    const selected = games.filter(g => filter === 'picked' ? picks.has(g.id) :
      filter === 'both' ? involves(g,club) || involves(g,rival) :
      filter === 'club' ? involves(g,club) : filter === 'rival' ? involves(g,rival) : String(g.round) === filter);
    if (first != null) selected.sort((a,b) => Number(b.id === first) - Number(a.id === first));
    return selected;
  };
  // These are stored conditional forecasts from the original worlds. They only
  // answer one result at a time, so never combine them across picks.
  function singleResult(g) {
    if (adjustments.size || picks.size !== 1 || !picks.has(g.id) || !g.stakes || !g.p[picks.get(g.id)]) return '';
    const index = picks.get(g.id);
    const keys = gw.stakes_of || [];
    const cols = keys.map((key,i) => {
      const values = [0,1].map(side => {
        const x = g.stakes[side]?.[i];
        return Array.isArray(x) ? x[index] : x;
      });
      return {key,values};
    }).filter(c => c.values.every(probability));
    if (!cols.length) return '';
    return `<details class="ri-stakes"><summary>Season chances with this result</summary>
      <div class="scroll" tabindex="0" role="region" aria-label="Stored chances for one result"><table>
      <thead><tr><th class="team">Club</th>${cols.map(c=>`<th>${esc(ctx.stakeName(c.key))}</th>`).join('')}</tr></thead>
      <tbody>${[g.home,g.away].map((team,i)=>`<tr><td class="team">${name(team)}</td>${cols.map(c=>`<td>${pct(c.values[i])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="note">Stored seasons with this result. For multiple picks or points changes, use Finishing chances above.</p></details>`;
  }
  function match(g) {
    const labels = [g.home + ' win', 'Draw', g.away + ' win'];
    return `<article class="ri-game"${first === g.id ? ' data-selected-game="true"' : ''}>
      ${fixtureHtml(g, label(g.competition), {badge,metadata:[g.round ? 'GW '+g.round : '']})}
      <div class="ri-outcomes" role="group" aria-label="${esc(g.home+' v '+g.away)}">${choices.map((text,i) =>
        `<button type="button" id="ri-pick-${g.id}-${i}" data-game="${g.id}" data-result="${i}" aria-pressed="${picks.get(g.id)===i}" aria-label="${esc(labels[i])} ${pct(g.p[i])}">${text}<small>${pct(g.p[i])}</small></button>`).join('')}</div>
      ${singleResult(g)}
    </article>`;
  }
  function drawGames() {
    const list = visible();
    q('info').textContent = notice || (list.length ? 'Tap a result to lock it in. Tap again to remove it.' : filter === 'picked' ? 'No picks yet. Choose a club or gameweek.' : 'No fixtures left for this club.');
    q('games').innerHTML = list.slice(0,limit).map(match).join('');
    q('more').hidden = list.length <= limit;
    q('more').textContent = 'More fixtures · ' + Math.max(0,list.length-limit) + ' left';
  }
  const editor=host.querySelector('#sc-club'), magnitude=host.querySelector('#sc-points'), kind=host.querySelector('#sc-kind');
  const signedPoints=n=>n>0?'+'+n:n<0?'−'+Math.abs(n):'0';
  function edit(team) {
    editor.value=editClub=team;
    const n=adjustments.get(team);
    magnitude.value=n ? Math.abs(n) : '';
    kind.value=n>0?'1':'-1';
    for (const chip of q('editor').querySelectorAll('[data-sc-points]')) {
      chip.setAttribute('aria-pressed',String(n===+chip.dataset.scPoints));
      chip.setAttribute('aria-label',`${+chip.dataset.scPoints<0?'Deduct':'Award'} ${Math.abs(+chip.dataset.scPoints)} points for ${team}`);
    }
  }
  function toggleEditor(open) {
    q('editor').hidden=!open;
    q('adjust').setAttribute('aria-expanded',String(open));
    q('adjust').textContent=open?'Close editor':'Adjust points';
    if(open) edit(editClub);
    else q('warning').textContent=warning;
  }
  function drawAdjustments() {
    q('warning').textContent=warning;
    q('applied').innerHTML=list().map(({team,points})=>`<li>
      <button type="button" class="sc-pick" data-edit="${esc(team)}" aria-label="Edit ${esc(team)}, ${signedPoints(points)} points">${name(team)} <b class="${points>0?'sc-good':'sc-bad'}">${signedPoints(points)}</b></button>
      <button type="button" class="sc-x" data-sc-drop="${esc(team)}" aria-label="Remove points change for ${esc(team)}">×</button></li>`).join('');
    q('clear').disabled=!picks.size&&!adjustments.size;
    q('undo').disabled=!undo.length;
    q('clear-picks').disabled=!picks.size;
  }
  function drawFinishes() {
    q('chances').setAttribute('aria-expanded',String(showFinishes));
    q('chances').textContent=showFinishes?'Hide chances':reference?'B finishing chances':'Finishing chances';
    q('finish').hidden=!showFinishes;
    if (!showFinishes) return;
    if (!finishes) {
      if (unavailable) finishes=adjustmentImpact(block,list());
      else {
        sampler ||= finishSampler(block,games);
        finishes=sampler(picks,adjustments);
      }
    }
    renderFinishes(q('finish'),ctx,finishes,club,sort,
      next=>{sort=next;persist();}, team=>{
        selectClub(team);
        q('finish').querySelector('.sc-focus-h')?.scrollIntoView({block:'start'});
      });
  }
  const countText=()=>[picks.size+' '+(picks.size===1?'pick':'picks'),
    adjustments.size+' '+(adjustments.size===1?'adjustment':'adjustments')].join(' · ');
  function drawImpact() {
    if (unavailable) {
      drawCases();
      q('impact').textContent=unavailable;
      return;
    }
    const base = calculate(block, games, new Map(), club, rival, target);
    const next = picks.size || adjustments.size ? calculate(block, games, picks, club, rival, target, adjustments) : base;
    const metric = (title, key, isPct) => {
      const fmt = isPct ? pct : x => x.toFixed(1);
      return `<div><span>${title}</span><strong data-metric="${key}">${fmt(next[key])}</strong><small>${fmt(base[key])} base</small>${delta((next[key]-base[key])*(isPct?100:1),isPct?' pp':' pts')}</div>`;
    };
    drawCases(next);
    if(!reference)q('impact').innerHTML = `<div class="ri-stats">
      ${metric('Exp. points','expected',false)}${metric(target+'+ points','reach',true)}${metric('Ahead of '+esc(teamCode(rival)), 'ahead', true)}
      </div><div class="ri-race" aria-hidden="true"><i style="width:${next.ahead*100}%"></i><i style="width:${next.level*100}%"></i><i style="width:${next.behind*100}%"></i></div>
      <div class="ri-labels"><span>${name(club)} ${pct(next.ahead)}</span><span>Level ${pct(next.level)}</span><span>${pct(next.behind)} ${name(rival)}</span></div>
      <p class="note">${countText()} · Unpicked games are independent.</p>`;
    const before = new Map(base.table.map(t => [t.team,t.expected]));
    q('table').innerHTML = next.table.map(t => `<tr class="${t.team===club?'ri-home':t.team===rival?'ri-away':''}">
      <td class="team">${name(t.team)}</td><td>${before.get(t.team).toFixed(1)}</td>
      <td>${t.picked?delta(t.expected-t.shift-before.get(t.team)):'—'}</td>
      <td>${t.shift?`<span class="${t.shift>0?'sc-good':'sc-bad'}">${signedPoints(t.shift)}</span>`:'—'}</td>
      <td><b>${t.expected.toFixed(1)}</b></td><td>${delta(t.expected-before.get(t.team))}</td></tr>`).join('');
    q('jump').hidden=!reference&&!picks.size&&!adjustments.size;
    q('jump').textContent=reference?`B · ${teamCode(club)} ${next.expected.toFixed(1)} pts · Compare ↑`:`${teamCode(club)} ${next.expected.toFixed(1)} pts (${signed(next.expected-base.expected)}) · See impact ↑`;
    const count=next.table.filter(t=>t.picked||t.shift).length;
    q('count').textContent=count+(count===1?' club':' clubs')+' affected';
  }
  function controls() {
    q('rival').innerHTML = options(clubOptions(club),rival);
    q('filter').innerHTML = options(filters(),filter);
    const count = Math.min(3,gamesFor(club).length);
    q('wins').disabled = !count;
    q('wins').textContent = count ? teamCode(club)+' win next '+count : 'No games left';
  }
  function update(focus) {
    drawAdjustments();
    drawGames();
    drawImpact();
    drawFinishes();
    persist();
    if (focus) (q(focus) || q('filter')).focus({preventScroll:true});
  }
  const equal=(a,b)=>a.size===b.size && [...a].every(([k,v])=>b.get(k)===v);
  function change(next, focus, changes=adjustments) {
    if (!equal(next,picks) || !equal(changes,adjustments)) {
      undo.push({picks,adjustments});
      picks=next;
      adjustments=changes;
      finishes=null;
    }
    notice=warning='';
    update(focus);
  }
  function apply(entries) {
    const next=new Map(adjustments);
    for (const [team,value] of entries) {
      if (value) next.set(team,value);
      else next.delete(team);
    }
    if (next.size>6) {
      q('warning').textContent='Remove one adjustment before adding a seventh club.';
      return;
    }
    editClub=entries[0][0];
    change(picks,null,next);
    edit(editClub);
  }
  q('adjust').onclick=()=>toggleEditor(q('editor').hidden);
  editor.onchange=()=>{edit(editor.value);persist();};
  q('apply').onclick=()=>{
    if (!magnitude.value || !magnitude.validity.valid) {
      q('warning').textContent='Enter a whole number from 0 to 100.';
      magnitude.focus();return;
    }
    apply([[editClub,+kind.value*magnitude.valueAsNumber]]);
  };
  magnitude.onkeydown=e=>{
    if (e.key==='Enter') { e.preventDefault();q('apply').click(); }
    if (e.key==='Escape') { e.preventDefault();e.stopPropagation();edit(editClub); }
  };
  q('editor').onclick=e=>{
    const chip=e.target.closest('[data-sc-points]');
    if (chip) apply([[editClub,+chip.dataset.scPoints]]);
  };
  q('example').onchange=e=>{
    const key=e.target.value;
    e.target.value='';
    if (key!=='' && examples[key]) apply(examples[key]);
  };
  q('applied').onclick=e=>{
    const btn=e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.edit) {
      editClub=btn.dataset.edit;toggleEditor(true);magnitude.focus();persist();
    } else {
      const next=new Map(adjustments);
      next.delete(btn.dataset.scDrop);
      change(picks,null,next);edit(editClub);
      (q('applied').querySelector('button')||q('adjust')).focus({preventScroll:true});
    }
  };
  q('chances').onclick=()=>{showFinishes=!showFinishes;drawFinishes();persist();};
  q('jump').onclick=q('back').onclick=()=>{q('impact').focus({preventScroll:true});host.scrollIntoView({block:'start'});};
  q('see-picks').hidden=!games.length;
  q('see-picks').onclick=()=>{q('filter').focus({preventScroll:true});q('fixtures').scrollIntoView({block:'start'});};
  q('see-table').onclick=()=>{q('league').focus({preventScroll:true});q('league').scrollIntoView({block:'start'});};
  q('games').onclick = event => {
    const button = event.target.closest('button[data-game]');
    if (!button) return;
    const id = +button.dataset.game, i = +button.dataset.result, next = new Map(picks);
    const y = button.getBoundingClientRect().top;
    if (next.get(id) === i) next.delete(id);
    else next.set(id,i);
    change(next,button.id.slice(3));
    const moved = host.querySelector('#'+button.id);
    if (moved) window.scrollBy(0,moved.getBoundingClientRect().top-y);
  };
  q('club').onchange = e => selectClub(e.target.value);
  function selectClub(team) {
    const old = club;
    q('club').value=club=team;
    edit(club);
    if (club === rival) rival = old;
    q('target').value = target = defaultTarget();
    filter = 'both'; first = null; limit = 6; notice = '';
    controls(); update();
  };
  q('rival').onchange = e => { rival = e.target.value; first = null; filter = 'both'; limit = 6; controls(); update(); };
  q('target').onchange = e => {
    if (e.target.value !== '' && e.target.validity.valid) target = e.target.valueAsNumber;
    e.target.value = target;
    drawImpact(); persist();
  };
  q('filter').onchange = e => { filter=e.target.value; first=null; limit=6; notice=''; update(); };
  q('more').onclick = () => { const next=visible()[limit]; limit+=6; drawGames(); if (next) q('pick-'+next.id+'-0')?.focus(); };
  q('wins').onclick = () => {
    const next = new Map(picks);
    for (const g of gamesFor(club).slice(0,3)) next.set(g.id, g.home === club ? 0 : 2);
    first=null; filter='club'; limit=6; controls(); change(next);
  };
  q('clear-picks').onclick=()=>change(new Map(),'filter');
  q('clear').onclick=()=>{change(new Map(),'undo',new Map());edit(editClub);};
  q('undo').onclick=()=>{
    if(!undo.length)return;
    ({picks,adjustments}=undo.pop());
    finishes=null;warning=notice='';edit(editClub);update(undo.length?'undo':'adjust');
  };
  if (unavailable) {
    q('columns').hidden=q('see-table').hidden=q('chances').hidden=host.querySelector('.ri-method').hidden=true;
    q('target').parentElement.hidden=q('rival').parentElement.hidden=true;
  } else if(!games.length) {
    q('fixtures').hidden=true;
    q('columns').classList.add('ri-complete');
  }
  edit(editClub);
  controls();
  update();
}
