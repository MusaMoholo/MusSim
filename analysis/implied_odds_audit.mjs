// Independent audit of the implied-odds figures (scripts/webapp/implied-odds.mjs and its use in the PWA).
//   node analysis/implied_odds_audit.mjs [--skip-browser] [--inject-fault p] [--skip-persistence]
// Part A (Node only): unit identities of the helper. Part B (Chrome): every [data-odds] node on the Match Centre pre-match panel, the
// Comps Fixtures and Gameweek views and the Forecast Overview of a league, a cup and a UEFA table is recomputed from its own data-p
// and compared with what the page shows; the percentage beside it must be that same probability; each result strip must price to
// 1 + margin; mode off draws nothing and no cell's text changes. Part C: the setting survives a reload and Back, an old stored
// preferences blob (no `odds`) loads with the defaults, and the figures still render offline.
// Env: MUSSIM_CDP (default http://127.0.0.1:9291) is Chrome with the imported bundle, MUSSIM_PWA (default http://127.0.0.1:8792) the shell.
// --inject-fault p corrupts one data-p in the page before it is scanned: the audit must then FAIL.
import {oddsOf, formatOdds, marketClass, readOddsPrefs, oddsView, ODDS_DEFAULTS} from '../scripts/webapp/implied-odds.mjs';
import * as Workspace from '../scripts/webapp/workspace.mjs';

const args = process.argv.slice(2), flag = name => args.includes(name), option = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
let fails = 0, passes = 0;
const check = (ok, label, detail = '') => { if (ok) passes++; else fails++; console.log((ok ? '  ok    ' : '  FAIL  ') + label + (ok || !detail ? '' : ' | ' + detail)); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ---------------- Part A: the helper on its own ----------------
console.log('A. implied-odds.mjs');
let seed = 20261231;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
{
  let worst = 0;
  for (let i = 0; i < 200; i++) { const p = 0.001 + rnd() * 0.979; worst = Math.max(worst, Math.abs(oddsOf(p, 0) * p - 1)); }
  check(worst <= 1e-12, 'fair odds times p is 1 for 200 random p (p < 1/1.01)', 'worst ' + worst);
  let worstSum = 0, markets = 0;
  for (let i = 0; i < 400; i++) {
    const a = rnd(), b = rnd(), c = rnd(), t = a + b + c, ps = [a / t, b / t, c / t], m = rnd() * 20;
    if (Math.max(...ps) * (1 + m / 100) > 0.98) continue;   // away from the 1.01 floor
    markets++; worstSum = Math.max(worstSum, Math.abs(ps.reduce((s, p) => s + 1 / oddsOf(p, m), 0) - (1 + m / 100)));
  }
  check(markets > 300 && worstSum <= 1e-9, `three-outcome markets price to 1 + margin (${markets} markets, margins 0..20)`, 'worst ' + worstSum);
  let mono = true;
  for (let i = 0; i < 300; i++) {
    const p1 = 0.001 + rnd() * 0.45, p2 = p1 + 0.001 + rnd() * 0.4, m1 = rnd() * 20, m2 = m1 + 0.1 + rnd() * 10;
    if (!(oddsOf(p1, m1) > oddsOf(p2, m1) && oddsOf(p1, m1) > oddsOf(p1, m2))) mono = false;
  }
  check(mono, 'odds fall as the probability rises and as the margin rises (300 random pairs)');
  check(oddsOf(0.999, 0) === 1.01 && oddsOf(1, 0) === 1.01 && oddsOf(1.00000005, 0) === 1.01 && oddsOf(0.99, 15) === 1.01, 'odds are floored at 1.01');
  check([null, undefined, NaN, Infinity, -Infinity, 0, -0.1, 1.1, 1.0000002, '0.5', {}, []].every(v => oddsOf(v, 5) === null), 'invalid probability gives null, never a number');
  check([NaN, -1, Infinity, '5', {}].every(m => oddsOf(0.5, m) === null) && oddsOf(0.5) === 2 && oddsOf(0.5, null) === 2, 'invalid margin gives null; a missing margin is fair');
  check(oddsOf(0.4, 0) === 2.5 && Math.abs(oddsOf(0.4, 25) - 2) < 1e-12, 'p = 0.4 is 2.50 fair and 2.00 with 25% margin');
  const bounds = [[9.994, '9.99'], [9.995, '10.0'], [9.996, '10.0'], [10, '10.0'], [99.94, '99.9'], [99.95, '100'], [99.96, '100'], [100, '100'], [999.49, '999'], [999.5, '1000+'], [1000, '1000+'], [1e9, '1000+'],
    [1.01, '1.01'], [2, '2.00'], [2.1, '2.10'], [null, '—'], [undefined, '—'], [NaN, '—'], [Infinity, '—'], ['2.1', '—']];
  const wrong = bounds.filter(([x, want]) => formatOdds(x) !== want).map(([x, want]) => `${x} -> ${formatOdds(x)} (want ${want})`);
  check(!wrong.length, 'formatOdds boundaries (9.995, 99.95, 999.5, 1000 and unavailable)', wrong.join('; '));
  const kinds = {result: ['result', '1X2', 'h1', 'd', 'a1', 'w', 'L'], twoWay: ['cs', 'clean sheet', 'over25', 'BTTS', 'advance', 'yes_no'], outright: ['title', 'p_win', 'p_ucl', 'p_r16', 'p_releg', 'europe', 'top_half', 'outright']};
  const bad = Object.entries(kinds).flatMap(([cls, list]) => list.filter(k => marketClass(k) !== cls).map(k => `${k} -> ${marketClass(k)}`));
  check(!bad.length && marketClass('nonsense') === null && marketClass(null) === null, 'marketClass sorts result, two-way and outright kinds; unknown gets none', bad.join('; '));
  const garbage = readOddsPrefs({mode: 'zzz', result: 99, twoWay: -4, outright: '15'});
  check(JSON.stringify(readOddsPrefs()) === JSON.stringify(ODDS_DEFAULTS) && JSON.stringify(readOddsPrefs(7)) === JSON.stringify(ODDS_DEFAULTS) && JSON.stringify(readOddsPrefs([1])) === JSON.stringify(ODDS_DEFAULTS), 'missing or non-object preferences give the defaults');
  check(garbage.mode === 'margin' && garbage.result === 50 && garbage.twoWay === 0 && garbage.outright === 15, 'preferences: bad mode falls back, margins clamp to 0..50, a string margin falls back', JSON.stringify(garbage));
  check(JSON.stringify(readOddsPrefs({mode: 'fair', result: 2.5, twoWay: 3, outright: 20})) === '{"mode":"fair","result":2.5,"twoWay":3,"outright":20}', 'valid preferences pass through unchanged');
  const v = oddsView(0.465, 'result', {mode: 'margin', result: 5, twoWay: 5, outright: 15});
  check(v && v.text === '2.05' && v.title === 'Fair odds 2.15 (1 ÷ 46.5%). With a 5% margin: 2.05. The margin is spread in proportion to each outcome.', 'oddsView text and tooltip for 46.5% with a 5% margin', v && v.title);
  const f = oddsView(0.465, 'result', {mode: 'fair'});
  check(f && f.text === '2.15' && f.title === 'Fair odds 2.15 (1 ÷ 46.5%).', 'fair mode shows 1 / p and says nothing about a margin', f && f.title);
  check(oddsView(0.465, 'result', {mode: 'off'}) === null && oddsView(0.465, 'bogus', {}) === null && oddsView(0, 'result', {}) === null && oddsView(1.2, 'outright', {}) === null && oddsView(null, 'result', {}) === null, 'off, unknown class, p = 0, p > 1 and null give no figure');
  check(oddsView(0.2, 'outright', {mode: 'margin'}).text === formatOdds(1 / (0.2 * 1.15)) && oddsView(0.2, 'twoWay', {mode: 'margin', twoWay: 8}).text === formatOdds(1 / (0.2 * 1.08)), 'each class reads its own margin (outright 15%, two-way 8%)');
  const e = Workspace.emptyPreferences(), old = Workspace.preferences({version: 1, following: [], followLabels: {}, savedViews: [], landing: 'races'});
  check(JSON.stringify(e.odds) === JSON.stringify(ODDS_DEFAULTS) && JSON.stringify(old.odds) === JSON.stringify(ODDS_DEFAULTS) && old.landing === 'races', 'workspace preferences: empty and older stored blobs (no odds) load with the defaults');
  const kept = Workspace.importPreferences(JSON.stringify({...e, odds: {mode: 'fair', result: 7.5, twoWay: 2, outright: 30}})), bad2 = Workspace.importPreferences(JSON.stringify({...e, odds: {mode: 9, result: 80}}));
  check(kept.odds.mode === 'fair' && kept.odds.result === 7.5 && kept.odds.outright === 30 && bad2.odds.mode === 'margin' && bad2.odds.result === 50, 'exported and imported preferences keep the odds and sanitise a bad blob');
}

// ---------------- Parts B and C: the PWA in Chrome ----------------
const CDP = process.env.MUSSIM_CDP || 'http://127.0.0.1:9291', PWA = process.env.MUSSIM_PWA || 'http://127.0.0.1:8792';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function session(url) {
  const tab = await (await fetch(CDP + '/json/new?' + encodeURIComponent(url), {method: 'PUT'})).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('DevTools websocket failed')); });
  let seq = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); if (p) m.error ? p.rej(Error(m.error.message)) : p.res(m.result); } };
  const call = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, {res, rej}); ws.send(JSON.stringify({id, method, params})); });
  const ev = async expression => { const r = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true, userGesture: true}); if (r.exceptionDetails) throw Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 300)); return r.result.value; };
  const waitFor = async (expression, ms = 40000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expression).catch(() => false)) return true; await sleep(200); } throw Error('timed out waiting for ' + expression.slice(0, 120)); };
  await call('Runtime.enable'); await call('Page.enable'); await call('Network.enable');
  return {call, ev, waitFor, close: async () => { await call('Page.close').catch(() => {}); ws.close(); }};
}
// Everything a [data-odds] node says, plus the percentage printed beside it and the strip it belongs to.
const SCAN = `(() => {
  const last = text => { const m = /(\\d+(?:\\.\\d+)?)%?\\s*$/.exec(text.trim()); return m ? m[1] : null; };
  return [...document.querySelectorAll('[data-odds]')].map(el => {
    let shown;
    if (el.tagName === 'TD') shown = el.textContent;
    else { const parent = el.parentElement.cloneNode(true); parent.querySelectorAll('[data-odds]').forEach(n => n.remove()); shown = parent.textContent; }
    const group = el.closest('.centre-odds') ? 'centre-odds' : el.closest('.hda-key') ? 'hda-key' : el.closest('tr') ? 'tr:' + [...el.closest('tbody,table').querySelectorAll('tr')].indexOf(el.closest('tr')) : 'other';
    const row = el.closest('.vs-row');
    return {tag: el.tagName, oc: el.dataset.oc, p: el.dataset.p, odds: el.dataset.odds, shown: last(shown), group, metric: row?.dataset.vsMetric || null, column: el.dataset.column || null, hidden: !!el.closest('[hidden]'), title: el.title || el.closest('td')?.title || ''};
  });
})()`;
const prefsNow = `JSON.stringify(WORKSPACE_PREFS.odds)`;
const marginOf = (prefs, oc) => prefs.mode === 'fair' ? 0 : prefs[oc];
function audit(label, records, prefs, {classes, minimum = 1, groups = true, fault = false}) {
  const wrong = [], pct = [], klass = [], direct = [];
  for (const r of records) {
    const p = +r.p, want = formatOdds(oddsOf(p, marginOf(prefs, r.oc)));
    if (want !== r.odds) wrong.push(`${r.group} p=${r.p} shows ${r.odds} want ${want}`);
    if (r.shown == null || (100 * p).toFixed(1) !== r.shown) pct.push(`p=${r.p} -> ${(100 * p).toFixed(1)} but the page shows ${r.shown}`);
    if (!classes.includes(r.oc)) klass.push(`${r.oc} in ${r.group}`);
    // a second route that does not use the module: the shown odds are 1 / (p (1 + margin)) to within half the displayed step
    const exact = 1 / (p * (1 + marginOf(prefs, r.oc) / 100)), shownOdds = parseFloat(r.odds), step = exact < 9.995 ? 0.01 : exact < 99.95 ? 0.1 : 1;
    if (exact > 1.0101 && exact < 999 && !(Math.abs(shownOdds - exact) <= step / 2 + 1e-9)) direct.push(`p=${r.p} shows ${r.odds}, 1/(p(1+m)) = ${exact.toFixed(4)}`);
  }
  check(records.length >= minimum, `${label}: ${records.length} figures found (need >= ${minimum})`);
  check(!wrong.length, `${label}: every figure equals formatOdds(oddsOf(data-p, margin)) (${records.length} checked)`, wrong.slice(0, 3).join('; '));
  check(!direct.length, `${label}: the odds are 1 / (p (1 + margin)) to within half a displayed step, worked directly`, direct.slice(0, 3).join('; '));
  check(!pct.length, `${label}: the percentage shown is round(100 * data-p, 1) (${records.length} checked)`, pct.slice(0, 3).join('; '));
  check(!klass.length, `${label}: market classes are ${classes.join('/')}`, klass.slice(0, 3).join('; '));
  if (groups) {
    const by = new Map();
    for (const r of records) if (r.oc === 'result') { (by.get(r.group) || by.set(r.group, []).get(r.group)).push(r); }
    let strips = 0; const bad = [];
    for (const [k, rs] of by) {
      if (rs.length !== 3 || rs.some(r => /\+/.test(r.odds) || +r.odds <= 1.0101)) continue;   // the 1.01 floor and 1000+ break the identity by design
      strips++;
      const sum = rs.reduce((s, r) => s + 1 / +r.odds, 0), margin = marginOf(prefs, 'result');
      if (!near(sum, 1 + margin / 100, 0.01)) bad.push(`${k}: 1/odds sums to ${sum.toFixed(4)} not ${(1 + margin / 100).toFixed(4)}`);
    }
    check(!bad.length, `${label}: ${strips} result strips (win/draw/loss) price to 1 + margin within 0.01`, bad.slice(0, 3).join('; '));
    return strips;
  }
  return 0;
}
async function browser() {
  if (flag('--skip-browser')) return;
  const probe = await fetch(CDP + '/json/version').catch(() => null);
  if (!probe || !probe.ok) { console.log('B/C. skipped: no Chrome on ' + CDP); return flag('--require-browser') ? check(false, 'browser needed') : null; }
  console.log('B. the PWA at ' + PWA);
  const s = await session(PWA + '/?odds=' + Date.now());
  let previous;
  try {
    await s.waitFor(`typeof RESULT!=='undefined'&&!!RESULT&&typeof ODDS!=='undefined'&&!!ODDS&&!!document.querySelector('#view')?.children.length&&!!WORKSPACE_PREFS`);
    const settle = async () => { await sleep(400); await s.waitFor(`!document.querySelector('#view')?.textContent.includes('loading')`); };
    const prefs = async () => JSON.parse(await s.ev(prefsNow));
    const setMode = async mode => { await s.ev(`(()=>{const el=document.getElementById('odds-mode');el.value=${JSON.stringify(mode)};el.dispatchEvent(new Event('change',{bubbles:true}));})()`); await settle(); };
    const go = async (setup, ready) => { await s.ev(setup); await s.waitFor(ready); await settle(); };
    const scan = async () => {
      if (option('--inject-fault') === 'p') await s.ev(`(()=>{const el=document.querySelector('[data-odds]');if(el)el.dataset.p=String(+el.dataset.p*1.1);})()`);
      return s.ev(SCAN);
    };
    previous = await s.ev(`localStorage.getItem('football.workspace.v1')`);
    await s.ev(`localStorage.removeItem('football.workspace.v1')`);
    await s.call('Page.reload'); await s.waitFor(`typeof RESULT!=='undefined'&&!!RESULT&&typeof ODDS!=='undefined'&&!!ODDS&&!!document.querySelector('#view')?.children.length&&!!WORKSPACE_PREFS`); await settle();
    check((await prefs()).mode === 'margin' && (await prefs()).result === 5 && (await prefs()).twoWay === 5 && (await prefs()).outright === 15, 'fresh profile starts on the defaults (margin 5 / 5 / 15)', await s.ev(prefsNow));
    const P = await prefs();

    // Match Centre: one played and one upcoming Premier League fixture
    const pick = `(async()=>{const q=new URLSearchParams({date:RESULT.source.date,pr:RESULT.source.projection_sha256});const a=await jget('/api/agenda?'+q);
      const lg=a.fixtures.filter(f=>f.competition==='English Premier League');
      const played=lg.find(f=>f.result&&f.kickoff.slice(0,10)==='2026-12-19'),next=lg.filter(f=>!f.result&&f.ladder).sort((x,y)=>x.kickoff.localeCompare(y.kickoff))[0];
      return {played:played&&MC.fixtureKey(played),next:next&&MC.fixtureKey(next)};})()`;
    const keys = await s.ev(pick);
    check(!!keys.played && !!keys.next, 'found a played (2026-12-19) and an upcoming Premier League fixture', JSON.stringify(keys));
    for (const [name, key] of [['played', keys.played], ['upcoming', keys.next]]) {
      await go(`(()=>{WORKSPACE_SECTION='home';openMatchCentre(${JSON.stringify(key)},'English Premier League');})()`, `!!document.querySelector('[data-centre-forecast]')`);
      const rows = await scan();
      const strips = audit(`Match Centre ${name} ${key}`, rows, P, {classes: ['result', 'twoWay'], minimum: 7});
      const centre = rows.filter(r => r.group === 'centre-odds'), markets = rows.filter(r => r.oc === 'twoWay');
      const bar = await s.ev(`document.querySelector('[data-centre-forecast] [data-hda]')?.dataset.hda`);
      check(centre.length === 3 && strips === 1 && centre.map(r => r.p).join('|') === bar,
        `Match Centre ${name}: one priced win/draw/loss row agrees with the bar`);
      check(markets.length >= 2 && markets.every(r => ['cs', 'over25', 'btts'].includes(r.metric)), `Match Centre ${name}: two-way figures sit on clean sheet / over 2.5 / both teams score (${markets.map(r => r.metric).join(',')})`);
    }
    // Home inline preview is the same component
    const homeKey = keys.played;
    await go(`(async()=>{WORKSPACE_SECTION='home';MATCH_PAGE=false;MATCH_FOCUS=null;AGENDA_DATE='2026-12-19';HOME_MATCH=${JSON.stringify(homeKey)};render(true);})()`, `!!document.querySelector('.home-match-list')||!!document.querySelector('[data-centre-forecast]')`);
    const homeRows = await scan();
    check(homeRows.some(r => r.group === 'centre-odds'), `Home inline preview shows the same figures (${homeRows.length} found)`);

    // Competition views
    const view = (tab, kind, key) => `(()=>{MATCH_PAGE=false;MATCH_FOCUS=null;TEAM_PAGE=false;FOCUS=null;WORKSPACE_SECTION='races';TAB=${JSON.stringify(tab)};VIEWSEL.${kind}=${JSON.stringify(key)};render(true);})()`;
    await go(view('English Premier League', 'league', 'fx'), `!!document.querySelector('#cview td[data-odds], #view td[data-odds]')`);
    audit('Premier League Fixtures view', await scan(), P, {classes: ['result'], minimum: 10});
    await go(view('English Premier League', 'league', 'gw'), `!!document.querySelector('#cview td[data-odds], #view td[data-odds]')`);
    const gw = await scan();
    audit('Premier League Gameweek view', gw, P, {classes: ['result', 'twoWay'], minimum: 10});
    check(gw.some(r => r.oc === 'twoWay') && gw.every(r => r.oc !== 'twoWay' || r.tag === 'TD'), 'Gameweek: clean-sheet cells are two-way');
    await go(view('English Premier League', 'league', 'overview'), `!!document.querySelector('#view table[data-overview] td[data-odds]')`);
    const lg = await scan();
    audit('Premier League Forecast Overview', lg, P, {classes: ['outright', 'result', 'twoWay'], minimum: 40});
    const outrightColumns = [...new Set(lg.filter(r => r.oc === 'outright').map(r => r.column))].sort();
    check(['p_win', 'ucl', 'rel'].every(c => outrightColumns.includes(c)) && outrightColumns.every(c => ['p_win', 'ucl', 'uel', 'uecl', 'europe', 'rel', 'top_half'].includes(c)),
      'Premier League Overview: outright figures sit on exactly the probability columns, never on movers, XPTS or goal columns', outrightColumns.join(','));
    // no cell's text changes with the figures on: record every cell, switch off, record again
    const textOf = `JSON.stringify([...document.querySelectorAll('#view td, #view th')].map(c=>c.textContent))`;
    const withOdds = await s.ev(textOf); await setMode('off');
    const off = await scan(), without = await s.ev(textOf);
    check(off.length === 0 && withOdds === without, `mode Off draws no figure (${off.length} nodes) and the text of all ${JSON.parse(without).length} Overview cells is identical`);
    await setMode('fair');
    const fair = await scan(), pf = await prefs();
    check(pf.mode === 'fair' && fair.length === lg.length, `mode Fair redraws the same cells (${fair.length})`);
    audit('Premier League Overview in Fair mode', fair, pf, {classes: ['outright', 'result', 'twoWay'], minimum: 40});
    const fairOff = fair.filter(r => { const exact = 1 / +r.p, step = exact < 9.995 ? 0.01 : exact < 99.95 ? 0.1 : 1; return exact > 1.0101 && exact < 999 && Math.abs(parseFloat(r.odds) - exact) > step / 2 + 1e-9; });
    check(fairOff.length === 0, `Fair mode shows 1 / p to the displayed precision (${fair.length} figures)`, JSON.stringify(fairOff.slice(0, 2)));
    await setMode('margin');

    await go(view('UEFA Champions League', 'uefa', 'overview'), `!!document.querySelector('#view table[data-overview] td[data-odds]')`);
    const ucl = await scan();
    audit('Champions League Forecast Overview', ucl, P, {classes: ['outright', 'result', 'twoWay'], minimum: 40});
    const uclColumns = [...new Set(ucl.filter(r => r.oc === 'outright').map(r => r.column))].sort();
    check(['top8', 'p_win', 'p_r16'].every(c => uclColumns.includes(c)), 'Champions League Overview: league-phase and stage-reach columns carry outright figures', uclColumns.join(','));
    const cupName = await s.ev(`(RESULT.cups||[]).map(c=>c.competition).find(n=>n==='English FA Cup')||(RESULT.cups||[])[0]?.competition`);
    await go(view(cupName, 'cup', 'overview'), `!!document.querySelector('#view td.heat[data-odds]')`);
    const cup = await scan();
    audit(`${cupName} Forecast Overview`, cup, P, {classes: ['outright', 'result', 'twoWay'], minimum: 20});
    check(cup.filter(r => r.oc === 'outright').length >= 20, `${cupName}: round-reach and win cells carry outright figures`);

    // Part C: persistence, Back, an old blob, offline
    if (!flag('--skip-persistence')) {
      console.log('C. preferences, Back and offline');
      await go(view('English Premier League', 'league', 'overview'), `!!document.querySelector('#view table[data-overview] td[data-odds]')`);
      await s.ev(`(()=>{const m=document.getElementById('odds-mode');m.value='margin';m.dispatchEvent(new Event('change',{bubbles:true}));const r=document.getElementById('odds-outright');r.value='20';r.dispatchEvent(new Event('change',{bubbles:true}));})()`); await settle();
      check(JSON.stringify(JSON.parse(await s.ev(`localStorage.getItem('football.workspace.v1')`)).odds) === '{"mode":"margin","result":5,"twoWay":5,"outright":20}', 'a changed margin is written to the stored preferences');
      const redraw = await scan();
      check(redraw.length > 0 && redraw.filter(r => r.oc === 'outright').every(r => r.odds === formatOdds(oddsOf(+r.p, 20))), 'changing a margin redraws the current view with it');
      await s.call('Page.reload'); await s.waitFor(`typeof RESULT!=='undefined'&&!!RESULT&&!!WORKSPACE_PREFS&&!!document.querySelector('#view')?.children.length`); await settle();
      check((await prefs()).outright === 20, 'the margin survives a reload');
      await s.ev(`(()=>{TAB='English Premier League';VIEWSEL.league='overview';render(true);})()`); await settle();
      await s.ev(`(()=>{WORKSPACE_SECTION='clubs';render(true);})()`); await settle();
      await s.ev(`history.back()`); await settle();
      check((await prefs()).outright === 20 && (await s.ev(`!!document.getElementById('odds-outright')&&document.getElementById('odds-outright').value`)) === '20', 'the setting is still there after navigating away and Back');
      await s.ev(`(()=>{localStorage.setItem('football.workspace.v1',JSON.stringify({version:1,following:[],followLabels:{},savedViews:[],landing:'home'}));})()`);
      await s.call('Page.reload'); await s.waitFor(`typeof RESULT!=='undefined'&&!!RESULT&&!!WORKSPACE_PREFS&&!!document.querySelector('#view')?.children.length`); await settle();
      check(JSON.stringify(await prefs()) === JSON.stringify(ODDS_DEFAULTS), 'an older stored preferences blob (no odds) loads with the defaults', await s.ev(prefsNow));
      await go(view('English Premier League', 'league', 'overview'), `!!document.querySelector('#view table[data-overview] td[data-odds]')`);
      await s.call('Network.emulateNetworkConditions', {offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0});
      await s.call('Page.reload'); await s.waitFor(`typeof RESULT!=='undefined'&&!!RESULT&&!!document.querySelector('#view')?.children.length`); await settle();
      await go(view('English Premier League', 'league', 'overview'), `!!document.querySelector('#view table[data-overview] td[data-odds]')`);
      const offline = await scan();
      check(offline.length >= 40 && (await s.ev(`navigator.onLine`)) === false, `offline after a reload: ${offline.length} Overview figures still render`);
      await s.call('Network.emulateNetworkConditions', {offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1});
    }
  } finally {
    try {
      if (typeof previous === 'string') await s.ev(`localStorage.setItem('football.workspace.v1',${JSON.stringify(previous)})`);
      else if (previous === null) await s.ev(`localStorage.removeItem('football.workspace.v1')`);
    } finally { await s.close(); }
  }
}
try { await browser(); } catch (e) { check(false, 'browser audit crashed', e.stack || e.message); }
console.log(`\n${fails ? 'FAIL' : 'OK'}: ${passes} checks passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
