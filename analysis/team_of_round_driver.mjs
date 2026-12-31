// Reads what the PWA shows on Comps -> competition -> Team of the Round (the data- attributes of the picker, the pitch, the top ten
// table and the notes) over Chrome DevTools, for analysis/team_of_round_audit.py. Agent-owned ports only. Usage:
//   node analysis/team_of_round_driver.mjs spec.json [--fault=swap-pick|minutes59]
// spec.json: [{"competition":"English Premier League","round":17}, {"competition":"Spanish La Liga","round":null}, ...]; round null = the
// page's own default round (the driver clears the page's remembered round first). Prints one JSON document on stdout.
// --fault corrupts the page's cached /api/lineups payload for the FIRST spec before the view is drawn again, to prove the audit notices:
//   swap-pick  the best goalkeeper's line is removed, so the second-best goalkeeper takes his place in the XI
//   minutes59  the line of a player with the most minutes under 60 (59 when there is one; at least 45) is shown as 90 minutes (and, when he
//              would still not rank into the XI, given the lowest pick's rating plus 0.1), so a player who should be left out gets picked
// Without --fault nothing is changed. MUSSIM_PWA (default http://127.0.0.1:8792) is the static shell holding the imported bundle;
// MUSSIM_CDP (default http://127.0.0.1:9291) is Chrome.
import {readFileSync} from 'node:fs';
const pwa = process.env.MUSSIM_PWA || 'http://127.0.0.1:8792', cdp = process.env.MUSSIM_CDP || 'http://127.0.0.1:9291';
const spec = JSON.parse(readFileSync(process.argv[2], 'utf8')), fault = (process.argv.find(a => a.startsWith('--fault=')) || '').slice(8);
const target = await (await fetch(cdp + '/json/new?' + encodeURIComponent(pwa + '/?totr-audit=' + Date.now()), {method: 'PUT'})).json();
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let seq = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } };
const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, {resolve, reject}); ws.send(JSON.stringify({id, method, params})); });
const ev = async expression => { const r = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
const until = async (expression, what, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expression)) return; await new Promise(r => setTimeout(r, 150)); } throw Error('timed out waiting for ' + what); };
const roundKey = (comp, round) => `'|round|'+${JSON.stringify(comp)}+'|'+${JSON.stringify(String(round))}`;
const FAULTS = {
  'swap-pick': (comp, round) => `(()=>{const gk=document.querySelector('[data-totr-pitch] g[data-totr-group="GK"]');if(!gk)return null;const id=gk.dataset.totrPlayer;let removed=0;
    for(const [k,d] of LINEUPS_CACHE)if(k.endsWith(${roundKey(comp, round)}))for(const m of d.matches){const n=m.players.length;m.players=m.players.filter(p=>p.id!==id);removed+=n-m.players.length;}
    return {fault:'swap-pick',removedPlayer:id,removedLines:removed};})()`,
  'minutes59': (comp, round) => `(()=>{const root=document.querySelector('[data-totr]');if(!root)return null;const lookup=WORKSPACE.positionLookup(POSITIONS,root.dataset.totrDay);
    const picks=[...document.querySelectorAll('[data-totr-pitch] g[data-totr-player]')],lowest=g=>Math.min(...picks.filter(p=>p.dataset.totrGroup===g).map(p=>+p.dataset.totrRating));
    let best=null;
    for(const [k,d] of LINEUPS_CACHE)if(k.endsWith(${roundKey(comp, round)}))for(const m of d.matches)for(const p of m.players){
      if(!Number.isFinite(p.rating)||!Number.isFinite(p.minutes)||p.minutes>=60||p.minutes<45)continue;
      const code=WORKSPACE.positionOfPlayerId(lookup,p.id);if(!code)continue;
      if(!best||p.minutes>best.p.minutes||p.minutes===best.p.minutes&&p.rating>best.p.rating)best={p,code};
    }
    if(!best)return null;
    const old={id:best.p.id,minutes:best.p.minutes,rating:best.p.rating};best.p.minutes=90;
    if(best.p.rating<=lowest(best.code))best.p.rating=Math.min(10,lowest(best.code)+0.1);
    return {fault:'minutes59',player:old.id,oldMinutes:old.minutes,oldRating:old.rating,newMinutes:90,newRating:best.p.rating,group:best.code};})()`};
const READ = (comp) => `(()=>{
  const q=(s,r=document)=>[...r.querySelectorAll(s)],ds=e=>e?{...e.dataset}:null,root=document.querySelector('[data-totr]');
  const sel=document.querySelector('#totr-round');
  return {competition:${JSON.stringify(comp)},tab:TAB,view:viewOf(TAB),hash:location.hash,remembered:GWSEL[${JSON.stringify(comp)}]??null,
   root:ds(root),picker:ds(document.querySelector('[data-totr-picker]')),
   options:sel?[...sel.options].map(o=>({value:o.value,text:o.textContent,selected:o.selected})):[],selected:sel?sel.value:null,
   empty:!!document.querySelector('[data-totr-empty]'),
   dots:q('[data-totr-pitch] g[data-totr-player]').map(g=>({...g.dataset,cx:g.querySelector('circle.fp-dot').getAttribute('cx'),cy:g.querySelector('circle.fp-dot').getAttribute('cy'),
     label:g.querySelector('text.fp-name')?.textContent||'',shown:g.querySelector('text.fp-rtg')?.textContent||'',tip:g.getAttribute('data-tip')||''})),
   topPanel:ds(document.querySelector('[data-totr-top-panel]')),
   rows:q('tr[data-totr-row]').map(r=>({...r.dataset,cells:[...r.cells].map(c=>c.textContent.trim())})),
   notes:q('.totr-notes li').map(li=>li.textContent),overflowX:document.documentElement.scrollWidth>innerWidth};
})()`;
const out = {fault: fault || null, source: null, views: []};
try {
  await call('Runtime.enable');
  for (let i = 0; i < 150; i++) { if (await ev(`typeof RESULT!=='undefined'&&!!RESULT&&typeof LU!=='undefined'&&!!LU`)) break; await new Promise(r => setTimeout(r, 200)); }
  out.source = await ev(`({date:RESULT.source?.date,as_of:RESULT.as_of,pr:RESULT.source?.projection_sha256})`);
  for (const [index, s] of spec.entries()) {
    const c = JSON.stringify(s.competition);
    if (s.round == null) await ev(`delete GWSEL[${c}]`);
    await ev(`document.querySelectorAll('[data-totr],[data-totr-picker]').forEach(e=>e.dataset.old='1')`);
    const route = `tab=${encodeURIComponent(s.competition)}&section=races&view=totr${s.round == null ? '' : '&round=' + s.round}`;
    await ev(`location.hash=${JSON.stringify(route)}`);
    const wantRound = s.round == null ? 'true' : `document.querySelector('[data-totr]')?.dataset.totrRound===${JSON.stringify(String(s.round))}`;
    const ready = `TAB===${c}&&viewOf(TAB)==='totr'&&!!document.querySelector('[data-totr]:not([data-old])')&&document.querySelector('[data-totr]').dataset.totrComp===${c}&&${wantRound}&&!!document.querySelector('[data-totr-top-panel]')`;
    await until(ready, 'team of the round ' + s.competition + ' ' + s.round);
    let injected = null;
    if (fault && index === 0) {
      const round = await ev(`document.querySelector('[data-totr]').dataset.totrRound`);
      injected = await ev(FAULTS[fault](s.competition, round));
      await ev(`document.querySelectorAll('[data-totr],[data-totr-picker]').forEach(e=>e.dataset.old='1')`);
      await ev(`render()`);
      await until(`!!document.querySelector('[data-totr]:not([data-old])')&&!!document.querySelector('[data-totr-top-panel]')`, 'redraw ' + s.competition);
    }
    out.views.push({...await ev(READ(s.competition)), injected});
  }
} finally { await call('Page.close').catch(() => {}); ws.close(); }
console.log(JSON.stringify(out));
