// /api/lineups must say the same thing on the PWA path (stored records served by the page's own request layer) and on the laptop
// server. Cases: three clubs (one with domestic cup and UEFA matches), two league rounds, one UEFA matchday, plus the refusals.
// Agent-owned ports only; reads no production data. Usage:  node analysis/mussim_lineups_parity.mjs
// MUSSIM_PWA (default http://127.0.0.1:8792) serves a shell holding the imported bundle; MUSSIM_SERVER (default
// http://127.0.0.1:8791) is `serve.py --port 8791` on the same data; MUSSIM_CDP (default http://127.0.0.1:9291) is Chrome.
const pwa = process.env.MUSSIM_PWA || 'http://127.0.0.1:8792', server = process.env.MUSSIM_SERVER || 'http://127.0.0.1:8791', cdp = process.env.MUSSIM_CDP || 'http://127.0.0.1:9291';
const target = await (await fetch(cdp + '/json/new?' + encodeURIComponent(pwa + '/?lineups-parity=' + Date.now()), {method: 'PUT'})).json();
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let seq = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } };
const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, {resolve, reject}); ws.send(JSON.stringify({id, method, params})); });
const ev = async expression => { const r = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
const diffs = (a, b, path = '', out = []) => {
  if (typeof a === 'number' && typeof b === 'number') { if (Math.abs(a - b) > 1e-9) out.push(path + ': ' + a + ' v ' + b); return out; }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') { if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path + ': ' + JSON.stringify(a)?.slice(0, 40) + ' v ' + JSON.stringify(b)?.slice(0, 40)); return out; }
  if (Array.isArray(a) !== Array.isArray(b)) { out.push(path + ': array/object'); return out; }
  if (Array.isArray(a) && a.length !== b.length) { out.push(path + ': length ' + a.length + ' v ' + b.length); return out; }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { if (!(k in a)) out.push(path + '.' + k + ': only on server'); else if (!(k in b)) out.push(path + '.' + k + ': only in PWA'); else diffs(a[k], b[k], path + '.' + k, out); }
  return out;
};
let failures = 0, checked = 0;
try {
  await call('Runtime.enable');
  for (let i = 0; i < 100; i++) { if (await ev(`typeof RESULT!=='undefined'&&!!RESULT`)) break; await new Promise(r => setTimeout(r, 200)); }
  const source = await ev(`({date:RESULT.source?.date||'',pr:RESULT.source?.projection_sha256||''})`);
  const agenda = await (await fetch(`${server}/api/agenda?date=${source.date}`)).json();
  const played = agenda.fixtures.filter(f => f.result && f.kickoff.slice(0, 10) <= agenda.as_of);
  // Clubs: the one with the most distinct played competitions (cups and UEFA), then the clubs of two other leagues.
  const comps = new Map();
  for (const f of played) for (const t of [f.home, f.away]) { if (!comps.has(t)) comps.set(t, new Set()); comps.get(t).add(f.competition); }
  const uefa = c => /^UEFA /.test(c), cup = c => /Cup|Copa|Coppa|Pokal|Coupe/.test(c);
  const rich = [...comps].filter(([, s]) => [...s].some(uefa) && [...s].some(cup)).sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))[0][0];
  const leagueOf = t => [...comps.get(t)].find(c => !uefa(c) && !cup(c));
  const others = ['Spanish La Liga', 'German Bundesliga', 'Italian Serie A', 'French Ligue 1'].filter(l => l !== leagueOf(rich)).slice(0, 2).map(l => [...comps].filter(([t, s]) => s.has(l)).map(([t]) => t).sort()[0]);
  const clubs = [rich, ...others];
  const rounds = (competition, pick) => { const by = new Map(); for (const f of played.filter(f => f.competition === competition && f.round != null)) by.set(f.round, (by.get(f.round) || 0) + 1); return pick([...by.keys()].sort((a, b) => a - b)); };
  const cases = [...clubs.map(team => ({name: 'club ' + team + ' (' + [...comps.get(team)].map(c => c.replace(/^(UEFA|English|Spanish|Italian|German|French) /, '')).join(', ') + ')', query: {team}})),
    {name: 'round English Premier League latest', query: {competition: 'English Premier League', round: rounds('English Premier League', r => r.at(-1))}},
    {name: 'round Spanish La Liga 1', query: {competition: 'Spanish La Liga', round: rounds('Spanish La Liga', r => r[0])}},
    {name: 'matchday UEFA Champions League 4', query: {competition: 'UEFA Champions League', round: rounds('UEFA Champions League', r => r.includes(4) ? 4 : r.at(-1))}}];
  for (const c of cases) {
    const q = new URLSearchParams({date: source.date, pr: source.pr, ...c.query});
    const live = await (await fetch(`${server}/api/lineups?${q}`)).json();
    const stored = await ev(`fetch('/api/lineups?${q}').then(r=>r.json())`);
    const found = diffs(stored, live).filter(d => !/^\.source\b/.test(d));
    const sameSource = stored.source?.projection_sha256 === live.source?.projection_sha256 && stored.source?.projection_sha256 === source.pr;
    const players = (live.matches || []).reduce((n, m) => n + m.players.length, 0), withPlaces = (live.matches || []).filter(m => m.players.some(p => p.at)).length, withoutFacts = (live.matches || []).filter(m => m.unavailable || !m.coverage).length;
    const bad = found.length || !sameSource || !live.matches?.length;
    checked++; if (bad) failures++;
    console.log(`${bad ? 'FAIL' : 'ok  '} ${c.name} · ${live.matches?.length} matches · ${players} player lines · ${withPlaces} with places · ${withoutFacts} without retained facts${found.length ? ' · ' + found.slice(0, 4).join(' | ') + (found.length > 4 ? ` (+${found.length - 4})` : '') : ''}`);
  }
  // Refusals agree: unknown club, round without a competition, a stale revision pin.
  for (const [name, query, status] of [['unknown club', {team: 'No Such FC'}, 404], ['round without a competition', {round: '3'}, 404], ['competition without a round', {competition: 'English Premier League'}, 404], ['unknown competition', {competition: 'No Such League', round: '1'}, 404], ['stale revision pin', {team: clubs[0], pr: 'stale'}, 409]]) {
    const q = new URLSearchParams({date: source.date, pr: source.pr, ...query});
    const live = await fetch(`${server}/api/lineups?${q}`), stored = await ev(`fetch('/api/lineups?${q}').then(r=>r.status)`);
    const ok = live.status === status && stored === status; checked++; if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} refusal: ${name} -> server ${live.status}, PWA ${stored}, expected ${status}`);
  }
} finally { await call('Page.close').catch(() => {}); ws.close(); }
console.log(failures ? `${failures} of ${checked} checks differ` : `PWA and server agree on ${checked} lineups checks`); process.exit(failures ? 1 : 0);
