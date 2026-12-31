// Reads what the PWA shows on a player's profile (Shot map and Form & match log data- attributes) over Chrome DevTools, for
// analysis/player_shots_audit.py. Agent-owned ports only. Usage:
//   node analysis/player_shots_driver.mjs spec.json [--fault=drop-shot|move-coordinate|change-rating]
// spec.json: [{"id":"737066","competition":"all"}, ...]. Prints one JSON document on stdout.
// --fault corrupts the page's cached payloads for the FIRST player before the panels are drawn again, to prove the audit notices
// (a shot dropped, a shot's x moved 8 m, a rating raised 0.7). Without it nothing is changed. MUSSIM_PWA (default
// http://127.0.0.1:8792) is the static shell holding the imported bundle; MUSSIM_CDP (default http://127.0.0.1:9291) is Chrome.
import {readFileSync} from 'node:fs';
const pwa = process.env.MUSSIM_PWA || 'http://127.0.0.1:8792', cdp = process.env.MUSSIM_CDP || 'http://127.0.0.1:9291';
const spec = JSON.parse(readFileSync(process.argv[2], 'utf8')), fault = (process.argv.find(a => a.startsWith('--fault=')) || '').slice(8);
const {SITUATION_MAP} = await import(new URL('../scripts/webapp/player-form.mjs', import.meta.url));
const target = await (await fetch(cdp + '/json/new?' + encodeURIComponent(pwa + '/?shots-audit=' + Date.now()), {method: 'PUT'})).json();
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let seq = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } };
const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, {resolve, reject}); ws.send(JSON.stringify({id, method, params})); });
const ev = async expression => { const r = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
const until = async (expression, what, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expression)) return; await new Promise(r => setTimeout(r, 150)); } throw Error('timed out waiting for ' + what); };
const FAULTS = {
  'drop-shot': pid => `(()=>{const uid=document.querySelector('[data-player-shots="${pid}"] [data-player-shot]').dataset.playerShot,i=uid.lastIndexOf('|'),fid=uid.slice(0,i),sid=uid.slice(i+1);let n=0;for(const d of ATLAS_CACHE.values())for(const m of d.matches)if(m.fixture.id===fid){const k=m.shots.findIndex(s=>s.id===sid);if(k>=0){m.shots.splice(k,1);n++;}}return n;})()`,
  'move-coordinate': pid => `(()=>{const uid=document.querySelector('[data-player-shots="${pid}"] [data-player-shot]').dataset.playerShot,i=uid.lastIndexOf('|'),fid=uid.slice(0,i),sid=uid.slice(i+1);let n=0;for(const d of ATLAS_CACHE.values())for(const m of d.matches)if(m.fixture.id===fid)for(const s of m.shots)if(s.id===sid){s.x=Math.max(0,s.x-8);n++;}return n;})()`,
  'change-rating': pid => `(()=>{let n=0;for(const d of LINEUPS_CACHE.values()){for(const m of d.matches){const p=m.players.find(p=>p.id==='${pid}'&&p.rating!=null);if(p){p.rating=Math.min(10,p.rating+0.7);n++;break;}}if(n)break;}return n;})()`};
const out = {mapping: Object.keys(SITUATION_MAP), fault: fault || null, players: []};
try {
  await call('Runtime.enable');
  for (let i = 0; i < 150; i++) { if (await ev(`typeof RESULT!=='undefined'&&!!RESULT&&typeof PF!=='undefined'&&!!PF`)) break; await new Promise(r => setTimeout(r, 200)); }
  out.source = await ev(`({date:RESULT.source?.date,as_of:RESULT.as_of,pr:RESULT.source?.projection_sha256})`);
  for (const [index, p] of spec.entries()) {
    const route = `section=players&pview=profile&profile=${encodeURIComponent('player:fotmob:' + p.id)}${p.competition && p.competition !== 'all' ? '&pscope=' + encodeURIComponent(p.competition) : ''}${p.club ? '&pclub=' + encodeURIComponent(p.club) : ''}`;
    await ev(`location.hash=${JSON.stringify(route)}`);
    const ready = `!!document.querySelector('[data-player-shots="${p.id}"]')&&!!document.querySelector('[data-player-form="${p.id}"]')&&document.querySelector('[data-player-evidence-root]')?.dataset.evidenceReady==='1'&&PLAYER_SCOPE===${JSON.stringify(p.competition || 'all')}`;
    await until(ready, 'profile ' + p.id);
    let injected = null;
    if (fault && index === 0) { injected = await ev(FAULTS[fault](p.id)); await ev(`drawWorkspacePlayers()`); await until(ready, 'redraw ' + p.id); }
    out.players.push(await ev(`(()=>{const s=document.querySelector('[data-player-shots="${p.id}"]'),f=document.querySelector('[data-player-form="${p.id}"]');
      return {id:'${p.id}',scope:{competition:PLAYER_SCOPE,club:PLAYER_EVIDENCE_TEAM},name:document.getElementById('player-profile-heading')?.firstChild?.textContent,shots:{...s.dataset},form:{...f.dataset},
        rows:[...f.querySelectorAll('tr[data-form-row]')].map(r=>({match:r.dataset.formMatch,comp:r.dataset.formComp,minutes:r.dataset.minutes,goals:r.dataset.goals,xg:r.dataset.xg,assists:r.dataset.assists,xa:r.dataset.xa,shots:r.dataset.shots,rating:r.dataset.rating,starter:r.dataset.starter})),
        drawn:s.querySelectorAll('[data-player-shot]').length,injected:${JSON.stringify(injected)}};})()`));
  }
} finally { await call('Page.close').catch(() => {}); ws.close(); }
console.log(JSON.stringify(out));
