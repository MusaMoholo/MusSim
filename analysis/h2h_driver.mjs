// Reads what the PWA shows in the Match Centre "Head to head & venue form" panel (data- attributes) over Chrome DevTools, for
// analysis/h2h_audit.py. Agent-owned ports only. Usage:
//   node analysis/h2h_driver.mjs spec.json [--fault=later-meeting|drop-meeting]
// spec.json: [{"competition":..,"home":..,"away":..,"day":"YYYY-MM-DD"}, ...]. Prints one JSON document on stdout.
// Each fixture is requested through the page's own /api/match-centre path (the stored-data adapter) and drawn with the page's own
// centrePreviewHtml, then the panel is read from that markup. --fault corrupts the FIRST fixture's payload before drawing (a meeting
// dated after kickoff is added, or the newest meeting is dropped) to prove the audit notices; without it nothing is changed.
// MUSSIM_PWA (default http://127.0.0.1:8792) is the static shell holding the imported bundle; MUSSIM_CDP (default http://127.0.0.1:9291) is Chrome.
import {readFileSync} from 'node:fs';
const pwa = process.env.MUSSIM_PWA || 'http://127.0.0.1:8792', cdp = process.env.MUSSIM_CDP || 'http://127.0.0.1:9291';
const spec = JSON.parse(readFileSync(process.argv[2], 'utf8')), fault = (process.argv.find(a => a.startsWith('--fault=')) || '').slice(8);
const target = await (await fetch(cdp + '/json/new?' + encodeURIComponent(pwa + '/?h2h-audit=' + Date.now()), {method: 'PUT'})).json();
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let seq = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } };
const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, {resolve, reject}); ws.send(JSON.stringify({id, method, params})); });
const ev = async expression => { const r = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
const FAULTS = {
  'later-meeting': `(()=>{const h=data.pre_match.h2h,m={...h.last[0]??{competition:'English Premier League',season:2026,home:data.fixture.home,away:data.fixture.away,home_goals:1,away_goals:0,home_xg:null,away_xg:null,outcome:'fulltime'}};m.kickoff='2027-06-01 15:00:00';h.last.unshift(m);h.meetings++;h.home_wins++;return 'added '+m.kickoff;})()`,
  'drop-meeting': `(()=>{const h=data.pre_match.h2h,m=h.last.shift();if(!m)return 'nothing to drop';h.meetings--;if(m.home_goals===m.away_goals)h.draws--;else if((m.home===data.fixture.home)===(m.home_goals>m.away_goals))h.home_wins--;else h.away_wins--;return 'dropped '+m.kickoff;})()`};
const out = {fault: fault || null, fixtures: []};
try {
  await call('Runtime.enable');
  for (let i = 0; i < 150; i++) { if (await ev(`typeof RESULT!=='undefined'&&!!RESULT&&typeof centrePreviewHtml==='function'&&!!MC`)) break; await new Promise(r => setTimeout(r, 200)); }
  const source = await ev(`({date:RESULT.source?.date,pr:RESULT.source?.projection_sha256})`);
  for (const [index, f] of spec.entries()) {
    const q = new URLSearchParams({date: source.date, pr: source.pr, competition: f.competition, home: f.home, away: f.away, day: f.day});
    out.fixtures.push(await ev(`(async()=>{
      const data=await fetch('/api/match-centre?${q}').then(r=>r.json());let injected=null;
      if(${JSON.stringify(Boolean(fault) && index === 0)}&&data.pre_match?.h2h)injected=${fault ? FAULTS[fault] : 'null'};
      if(!data.pre_match?.fixture)return {competition:${JSON.stringify(f.competition)},home:${JSON.stringify(f.home)},away:${JSON.stringify(f.away)},day:${JSON.stringify(f.day)},mode:data.mode,panel:null,injected};
      const box=document.createElement('div');box.innerHTML=centrePreviewHtml(data);
      const p=box.querySelector('[data-centre-h2h]');
      return {competition:${JSON.stringify(f.competition)},home:${JSON.stringify(f.home)},away:${JSON.stringify(f.away)},day:${JSON.stringify(f.day)},mode:data.mode,injected,
        panel:p&&{...p.dataset,open:p.hasAttribute('open')},
        rows:[...box.querySelectorAll('[data-h2h-row]')].map(r=>({kickoff:r.dataset.h2hRow,home:r.dataset.h2hHome,away:r.dataset.h2hAway,score:r.dataset.h2hScore,xg:r.dataset.h2hXg})),
        chips:[...box.querySelectorAll('[data-vf-team]')].map(s=>({team:s.dataset.vfTeam,venue:s.dataset.vfVenue,summary:{...(s.querySelector('[data-vf-summary]')?.dataset||{})},
          chips:[...s.querySelectorAll('.vf-chip')].map(c=>({kickoff:c.dataset.vfKickoff,opponent:c.dataset.vfOpponent,result:c.dataset.vfResult,score:c.dataset.vfScore}))})),
        rest:[...box.querySelectorAll('[data-rest-team]')].map(b=>({team:b.dataset.restTeam,days:b.dataset.restDays}))};})()`));
  }
} finally { await call('Page.close').catch(() => {}); ws.close(); }
console.log(JSON.stringify(out));
