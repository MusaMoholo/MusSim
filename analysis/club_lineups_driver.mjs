// Reads what the PWA shows on a club's Lineups view (the data- attributes of the usual XI, formations, season grid and rotation
// panels) over Chrome DevTools, for analysis/club_lineups_audit.py. Agent-owned ports only. Usage:
//   node analysis/club_lineups_driver.mjs spec.json [--fault=drop-match|change-result]
// spec.json: [{"club":"Arsenal","scope":"all"}, ...]. Prints one JSON document on stdout.
// --fault corrupts the page's cached /api/lineups payload for the FIRST spec before the view is drawn again, to prove the audit
// notices (a played match dropped; one recorded result reversed so a win becomes a defeat). Without it nothing is changed.
// MUSSIM_PWA (default http://127.0.0.1:8792) is the static shell holding the imported bundle; MUSSIM_CDP (default http://127.0.0.1:9291) is Chrome.
import {readFileSync} from 'node:fs';
const pwa = process.env.MUSSIM_PWA || 'http://127.0.0.1:8792', cdp = process.env.MUSSIM_CDP || 'http://127.0.0.1:9291';
const spec = JSON.parse(readFileSync(process.argv[2], 'utf8')), fault = (process.argv.find(a => a.startsWith('--fault=')) || '').slice(8);
const target = await (await fetch(cdp + '/json/new?' + encodeURIComponent(pwa + '/?lineups-audit=' + Date.now()), {method: 'PUT'})).json();
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let seq = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } };
const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, {resolve, reject}); ws.send(JSON.stringify({id, method, params})); });
const ev = async expression => { const r = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
const until = async (expression, what, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expression)) return; await new Promise(r => setTimeout(r, 150)); } throw Error('timed out waiting for ' + what); };
const FAULTS = {
  // the first played match of the club's side that has player lines disappears from the cached payload (grid column, formation row count, rotation pairs)
  'drop-match': club => `(()=>{let n=0;for(const [k,d] of LINEUPS_CACHE)if(k.endsWith('|'+${JSON.stringify(club)})){const i=d.matches.findIndex(m=>m.players?.length);if(i>=0){d.matches.splice(i,1);n++;}}return n;})()`,
  // the first decided match has its recorded score reversed: one win becomes a defeat (or the reverse), in the table and the totals
  'change-result': club => `(()=>{let n=0;for(const [k,d] of LINEUPS_CACHE)if(k.endsWith('|'+${JSON.stringify(club)})){const m=d.matches.find(m=>m.fixture.result&&m.fixture.result[0]!==m.fixture.result[1]);if(m){m.fixture.result=[m.fixture.result[1],m.fixture.result[0]];n++;}}return n;})()`};
const READ = club => `(()=>{
  const q=(s,r=document)=>[...r.querySelectorAll(s)],ds=e=>e?{...e.dataset}:null;
  const root=document.querySelector('[data-club-lineups]');
  const heads=q('table.lu-grid thead th[data-grid-match]').map(th=>th.dataset.gridMatch);
  return {club:${JSON.stringify(club)},scope:CLUB_SCOPE,section:CLUB_SECTION,focus:FOCUS,hash:location.hash,
   coverage:ds(root),coverageText:root?.querySelector('[data-lu-coverage]')?.textContent||'',
   usual:ds(document.querySelector('[data-lu-usual]')),noPitch:!!document.querySelector('[data-lu-no-pitch]'),
   dots:q('[data-lu-pitch] [data-xi-player]').map(g=>({...g.dataset,cx:g.querySelector('circle.fp-dot').getAttribute('cx'),cy:g.querySelector('circle.fp-dot').getAttribute('cy')})),
   xiRows:q('tr[data-xi-row]').map(r=>({...r.dataset})),
   formationPanel:ds(document.querySelector('[data-lu-formations]')),
   formationRows:q('tr[data-fm-row]').map(r=>({formation:r.dataset.fmRow,...r.dataset})),
   unrecorded:ds(document.querySelector('tr[data-fm-unrecorded]')),total:ds(document.querySelector('tr[data-fm-total]')),
   grid:ds(document.querySelector('[data-lu-grid]')),columns:heads,
   gridRows:q('tr[data-grid-row]').map(r=>({...r.dataset,cells:q('td.lu-c',r).map((td,i)=>{const b=td.querySelector('[data-cell]');return b?{match:heads[i],cell:b.dataset.cell,minutes:b.dataset.minutes,rating:b.dataset.rating}:null;}).filter(Boolean)})),
   rotation:ds(document.querySelector('[data-lu-rotation]')),overflowX:document.documentElement.scrollWidth>innerWidth};
})()`;
const out = {fault: fault || null, source: null, views: []};
try {
  await call('Runtime.enable');
  for (let i = 0; i < 150; i++) { if (await ev(`typeof RESULT!=='undefined'&&!!RESULT&&typeof LU!=='undefined'&&!!LU`)) break; await new Promise(r => setTimeout(r, 200)); }
  out.source = await ev(`({date:RESULT.source?.date,as_of:RESULT.as_of,pr:RESULT.source?.projection_sha256})`);
  for (const [index, s] of spec.entries()) {
    const route = `section=clubs&team=${encodeURIComponent(s.club)}&page=1&clubsection=lineups${s.scope && s.scope !== 'all' ? '&clubcomp=' + encodeURIComponent(s.scope) : ''}`;
    await ev(`location.hash=${JSON.stringify(route)}`);
    const ready = `TEAM_PAGE&&FOCUS===${JSON.stringify(s.club)}&&CLUB_SECTION==='lineups'&&CLUB_SCOPE===${JSON.stringify(s.scope || 'all')}&&document.querySelector('[data-club-lineups-root]')?.dataset.lineupsReady==='1'&&!!document.querySelector('[data-club-lineups]')`;
    await until(ready, 'lineups ' + s.club + ' ' + s.scope);
    let injected = null;
    if (fault && index === 0) {
      await ev(`document.querySelector('[data-club-lineups-root]').dataset.old='1'`);
      injected = await ev(FAULTS[fault](s.club)); await ev(`drawClubCentre(FOCUS)`);
      await until(`!!document.querySelector('[data-club-lineups-root]:not([data-old])')&&document.querySelector('[data-club-lineups-root]').dataset.lineupsReady==='1'`, 'redraw ' + s.club);
    }
    out.views.push({...await ev(READ(s.club)), injected});
  }
} finally { await call('Page.close').catch(() => {}); ws.close(); }
console.log(JSON.stringify(out));
