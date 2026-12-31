// Offline league scenarios. Keep the same fixture population in both arms.
// Picks fix one shared outcome for the two participants, including head-to-head games.
import {fixtureInstant, fixtureHtml, teamCode} from './workspace.mjs';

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
function distribution(games, picks, club, rival, start) {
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
  }
  return mass;
}

export function calculate(block, games, picks, club, rival, target) {
  const rows = new Map(block.teams.map(t => [t.team, {team:t.team, now:t.now.pts, expected:t.now.pts, picked:0}]));
  if (!rows.has(club) || !rows.has(rival) || rival === club || !Number.isInteger(target)) error('Select two different clubs and a points target.');
  for (const [id,i] of picks) if (!points[i] || !Number.isInteger(i) || !games.some(g => g.id === id))
    error('A saved pick is unavailable for this snapshot.');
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
  for (const [pts,p] of distribution(games, picks, club, null, own.now)) if (pts >= target) reach += p;
  for (const [gap,p] of distribution(games, picks, club, rival, own.now - other.now)) {
    if (gap > 0) ahead += p;
    else if (gap === 0) level += p;
    else behind += p;
  }
  const table = [...rows.values()].sort((a,b) => b.expected - a.expected || a.team.localeCompare(b.team));
  return {table, expected:own.expected, reach, ahead, level, behind};
}

const pct = value => (100 * value).toFixed(1) + '%';
const signed = value => Math.abs(value) < 0.05 ? '0.0' : (value > 0 ? '+' : '−') + Math.abs(value).toFixed(1);
const delta = (value, unit = '') => `<span class="${Math.abs(value)<0.05?'sc-flat':value>0?'sc-good':'sc-bad'}">${signed(value)}${unit}</span>`;
const choices = ['Home', 'Draw', 'Away'];

export function mountRunIn(host, ctx) {
  const {block, gw, source, esc, badge, label, fixture, onChange, state} = ctx;
  const games = schedule(block, gw);
  if (!games.length) {
    host.innerHTML = '<div class="panel"><h2>Scenario Lab</h2><p>All league fixtures are complete. Choose an earlier snapshot to try a run-in.</p></div>';
    return;
  }
  const teams = block.teams.map(t => t.team).sort((a,b) => a.localeCompare(b));
  const max = 6 * (teams.length - 1);
  const saved = state?.competition === block.competition && state.date === source.date && state.revision === source.projection_sha256 ? state : null;
  const entry = fixture && games.find(g => g.home === fixture.home && g.away === fixture.away && g.instant === fixtureInstant(fixture.kickoff, block.competition));
  let club = entry?.home || (teams.includes(saved?.club) ? saved.club : block.teams[0].team);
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
  if (saved?.picks) {
    for (const g of games) {
      const code = saved.picks[g.id];
      if (['H','D','A'].includes(code)) picks.set(g.id, 'HDA'.indexOf(code));
    }
    if (typeof saved.picks !== 'string' || saved.picks.replaceAll('-', '').length !== picks.size) {
      notice = 'Some saved results no longer match this fixture list. All picks were cleared.';
      picks.clear();
    }
  }
  const q = id => host.querySelector('#ri-' + id);
  const options = (rows, value) => rows.map(([v,title]) => `<option value="${esc(v)}"${v===value?' selected':''}>${esc(title)}</option>`).join('');
  const clubOptions = skip => teams.filter(t => t !== skip).map(t => [t,t]);
  const name = t => `<span class="sc-club">${badge(t)}<span class="sc-name">${esc(t)}</span><abbr class="sc-code" title="${esc(t)}" aria-label="${esc(t)}">${esc(teamCode(t))}</abbr></span>`;
  const persist = () => {
    const codes = Array(teams.length ** 2).fill('-');
    for (const [id,i] of picks) codes[id] = 'HDA'[i];
    onChange({competition:block.competition, date:source.date, revision:source.projection_sha256,
      club, rival, target, filter, first, picks:codes.join('').replace(/-+$/, '')});
  };

  host.innerHTML = `<section class="panel ri-top">
    <div class="ri-heading"><h2>Scenario Lab</h2><span class="note">Results through ${esc(ctx.cutoff)}</span></div>
    <div class="ri-controls">
      <div><label for="ri-club">Club</label><select id="ri-club">${options(clubOptions(),club)}</select></div>
      <div><label for="ri-rival">Rival</label><select id="ri-rival"></select></div>
      <div><label for="ri-target">Target pts</label><input id="ri-target" type="number" inputmode="numeric" min="0" max="${max}" step="1" value="${target}"></div>
    </div>
    <div id="ri-impact" tabindex="-1" role="status" aria-live="polite"></div>
    <details class="ri-method"><summary>How the estimates work</summary>
      <p>Base shows the league with no picks. Both columns start with points already earned. Each pick awards 3 points for a win or 1 to each club for a draw. Unpicked games use their stored win, draw and loss chances and are treated as independent. A head-to-head counts once.</p>
      <p>Changes are against the same calculation with no picks. These estimates ignore form updates and tie-breaks, so they can differ from Forecast Overview. A tie means level on points. Saved views keep your picks on this date.</p>
    </details>
  </section>
  <div class="ri-columns">
    <section class="panel ri-fixtures">
      <div class="ri-heading"><h2>Pick results</h2><button class="ghost" id="ri-undo">Undo</button><button class="ghost" id="ri-clear">Clear all</button></div>
      <div class="ri-heading"><select id="ri-filter" aria-label="Show fixtures"></select><button class="ghost" id="ri-wins"></button></div>
      <p class="note" id="ri-info"></p>
      <button id="ri-jump" hidden></button>
      <div id="ri-games"></div><button class="ghost" id="ri-more">More fixtures</button>
    </section>
    <div><section class="panel ri-league">
      <div class="ri-heading"><h2>Projected points</h2><span class="note" id="ri-count"></span></div>
      <div class="scroll" tabindex="0" role="region" aria-label="League by expected final points">
        <table><thead><tr><th class="team">Club</th><th>Base</th><th>With picks</th><th>Change</th></tr></thead><tbody id="ri-table"></tbody></table>
      </div><p class="note">Ordered by expected points. Clubs level on points can still finish in either order.</p>
    </section></div>
  </div>`;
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
    if (picks.size !== 1 || !picks.has(g.id) || !g.stakes || !g.p[picks.get(g.id)]) return '';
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
      <p class="note">From the stored seasons with this result. Available for one pick only.</p></details>`;
  }
  function match(g) {
    const labels = [g.home + ' win', 'Draw', g.away + ' win'];
    return `<article class="ri-game">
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
  function drawImpact() {
    const base = calculate(block, games, new Map(), club, rival, target);
    const next = picks.size ? calculate(block, games, picks, club, rival, target) : base;
    const metric = (title, key, isPct) => {
      const fmt = isPct ? pct : x => x.toFixed(1);
      return `<div><span>${title}</span><strong data-metric="${key}">${fmt(next[key])}</strong><small>${fmt(base[key])} base</small>${delta((next[key]-base[key])*(isPct?100:1),isPct?' pp':' pts')}</div>`;
    };
    q('impact').innerHTML = `<div class="ri-stats">
      ${metric('Exp. points','expected',false)}${metric(target+'+ points','reach',true)}${metric('Ahead of '+esc(teamCode(rival)), 'ahead', true)}
      </div><div class="ri-race" aria-hidden="true"><i style="width:${next.ahead*100}%"></i><i style="width:${next.level*100}%"></i><i style="width:${next.behind*100}%"></i></div>
      <div class="ri-labels"><span>${name(club)} ${pct(next.ahead)}</span><span>Level ${pct(next.level)}</span><span>${pct(next.behind)} ${name(rival)}</span></div>
      <p class="note">${picks.size} ${picks.size===1?'pick':'picks'} · Unpicked games are treated as independent.</p>`;
    const before = new Map(base.table.map(t => [t.team,t.expected]));
    q('table').innerHTML = next.table.map(t => `<tr class="${t.team===club?'ri-home':t.team===rival?'ri-away':''}">
      <td class="team">${name(t.team)}</td><td>${before.get(t.team).toFixed(1)}</td><td><b>${t.expected.toFixed(1)}</b></td><td>${delta(t.expected-before.get(t.team))}</td></tr>`).join('');
    q('jump').hidden = !picks.size;
    q('jump').textContent = `${teamCode(club)} ${next.expected.toFixed(1)} pts (${signed(next.expected-base.expected)}) · ${picks.size} ${picks.size===1?'pick':'picks'} · See impact ↑`;
    q('count').textContent = next.table.filter(t => t.picked).length + ' clubs affected';
    q('undo').disabled = !undo.length;
    q('clear').disabled = !picks.size;
  }
  function controls() {
    q('rival').innerHTML = options(clubOptions(club),rival);
    q('filter').innerHTML = options(filters(),filter);
    const count = Math.min(3,gamesFor(club).length);
    q('wins').disabled = !count;
    q('wins').textContent = count ? teamCode(club)+' win next '+count : 'No games left';
  }
  function update(focus) {
    drawGames();
    drawImpact();
    persist();
    if (focus) (q(focus) || q('filter')).focus({preventScroll:true});
  }
  function change(next, focus) {
    if (next.size === picks.size && [...next].every(([k,v]) => picks.get(k) === v)) { update(focus); return; }
    undo.push(picks);
    picks = next;
    notice = '';
    update(focus);
  }
  q('jump').onclick = () => { q('impact').focus({preventScroll:true}); host.scrollIntoView({block:'start'}); };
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
  q('club').onchange = e => {
    const old = club;
    club = e.target.value;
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
  q('clear').onclick = () => change(new Map(),'undo');
  q('undo').onclick = () => { if (undo.length) { picks=undo.pop(); update(undo.length?'undo':'filter'); } };
  controls();
  update();
}
