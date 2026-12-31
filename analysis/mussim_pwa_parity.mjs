// The PWA path must say what the laptop server says. Compares /api/match-centre from an imported bundle in the static PWA
// (served through the page's own request layer) with the same request on a review server reading the same data.
// Agent-owned ports/profile only; reads no production data. Usage:
//   node analysis/mussim_pwa_parity.mjs [--require-profile]
// MUSSIM_PWA (default http://127.0.0.1:8792) serves a shell built with `export_mussim.py --shell DIR --base-path /`,
// already holding the imported bundle; MUSSIM_SERVER (default http://127.0.0.1:8791) is `serve.py --port 8791`;
// MUSSIM_CDP (default http://127.0.0.1:9291) is Chrome with --remote-debugging-port. Prints one line per fixture.
const pwa = process.env.MUSSIM_PWA || 'http://127.0.0.1:8792', server = process.env.MUSSIM_SERVER || 'http://127.0.0.1:8791', cdp = process.env.MUSSIM_CDP || 'http://127.0.0.1:9291';
const target = await (await fetch(cdp + '/json/new?' + encodeURIComponent(pwa + '/?parity=' + Date.now()), {method: 'PUT'})).json();
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let seq = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } };
const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, {resolve, reject}); ws.send(JSON.stringify({id, method, params})); });
const ev = async expression => { const r = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
const diffs = (a, b, path = '', out = []) => {
  if (typeof a === 'number' && typeof b === 'number') { if (Math.abs(a - b) > 1e-9) out.push(path + ': ' + a + ' v ' + b); return out; }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') { if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path + ': ' + JSON.stringify(a)?.slice(0, 40) + ' v ' + JSON.stringify(b)?.slice(0, 40)); return out; }
  if (Array.isArray(a) !== Array.isArray(b)) { out.push(path + ': array/object'); return out; }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { if (!(k in a)) out.push(path + '.' + k + ': only on server'); else if (!(k in b)) out.push(path + '.' + k + ': only in PWA'); else diffs(a[k], b[k], path + '.' + k, out); }
  return out;
};
let failures = 0;
try {
  await call('Runtime.enable');
  for (let i = 0; i < 100; i++) { if (await ev(`typeof RESULT!=='undefined'&&!!RESULT`)) break; await new Promise(r => setTimeout(r, 200)); }
  const source = await ev(`({date:RESULT.source?.date||'',pr:RESULT.source?.projection_sha256||''})`);
  const agenda = await (await fetch(`${server}/api/agenda?date=${source.date}`)).json();
  const played = agenda.fixtures.filter(f => f.result && f.match_id), upcoming = agenda.fixtures.filter(f => !f.result && f.ladder);
  const pick = [upcoming[0], ...played.slice(-2), played.find(f => f.competition === 'English Premier League'), played.find(f => f.competition === 'UEFA Champions League'), played.find(f => /Cup|Pokal|Coupe|Coppa|Copa/.test(f.competition))].filter(Boolean);
  // Head to head and venue form (pre_match.h2h, context[team].venue_form): upcoming UEFA and cup ties, the Coupe de France
  // namesake that must stay apart from Arsenal FC, and a played cup tie between clubs with no earlier meeting.
  const isCup = f => /Cup|Pokal|Coupe|Coppa|Copa/.test(f.competition), query = f => new URLSearchParams({date: source.date, pr: source.pr, competition: f.competition, home: f.home, away: f.away, day: f.kickoff.slice(0, 10)});
  let noHistory = null;
  for (const f of played.filter(isCup).slice(0, 80)) { if ((await (await fetch(`${server}/api/match-centre?${query(f)}`)).json()).pre_match?.h2h?.meetings === 0) { noHistory = f; break; } }
  pick.push(...[upcoming.find(f => /^UEFA/.test(f.competition)), upcoming.find(isCup), played.find(f => /^UEFA/.test(f.competition) && f !== played.find(g => g.competition === 'UEFA Champions League')), agenda.fixtures.find(f => f.result && [f.home, f.away].includes('Arsenal (Coupe de France)')), noHistory].filter(Boolean));
  const unique = [...new Map(pick.map(f => [f.competition + f.home + f.away + f.kickoff, f])).values()];
  for (const f of unique) {
    const q = new URLSearchParams({date: source.date, pr: source.pr, competition: f.competition, home: f.home, away: f.away, day: f.kickoff.slice(0, 10)});
    const live = await (await fetch(`${server}/api/match-centre?${q}`)).json();
    const stored = await ev(`fetch('/api/match-centre?${q}').then(r=>r.json())`);
    const found = diffs(stored, live).filter(d => !/^\.(source|evidence)\b/.test(d));
    const profile = Boolean(stored.pre_match?.profile) === Boolean(live.pre_match?.profile);
    if (found.length || !profile) failures++;
    console.log(`${found.length || !profile ? 'FAIL' : 'ok  '} ${f.competition} | ${f.home} v ${f.away} ${f.kickoff.slice(0, 10)} · ${stored.mode} · profile ${stored.pre_match?.profile ? 'yes' : 'no'}/${live.pre_match?.profile ? 'yes' : 'no'} · team_stats ${stored.facts?.team_stats?.length ?? '-'}/${live.facts?.team_stats?.length ?? '-'} · h2h ${stored.pre_match?.h2h?.meetings ?? '-'}/${live.pre_match?.h2h?.meetings ?? '-'} venue ${stored.pre_match?.context ? Object.values(stored.pre_match.context).map(c => c.venue_form?.length ?? '-').join('+') : '-'}${found.length ? ' · ' + found.slice(0, 4).join(' | ') + (found.length > 4 ? ` … +${found.length - 4}` : '') : ''}`);
  }
} finally { await call('Page.close').catch(() => {}); ws.close(); }
console.log(failures ? failures + ' fixture(s) differ' : 'PWA and server agree'); process.exit(failures ? 1 : 0);
