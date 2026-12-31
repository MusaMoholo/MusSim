// On-device squad usage. Keep the club grid's rules for starters, substitutes
// and appearances with no starting flag. Rebuild it after limiting the calendar
// so a pre-match selector never borrows a name, ranking or game from later on.
import {esc,fixtureHtml,fixtureInstant} from './workspace.mjs';
import {seasonGrid,XI_SIZE} from './lineups.mjs';
import {restDays} from './head-to-head.mjs';

const ukDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'});
const calendarDay=t=>ukDate.format(new Date(t));
const shift=(day,n)=>new Date(Date.parse(day)+86400000*n).toISOString().slice(0,10);
const validDay=day=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&shift(day,0)===day;
const validId=id=>typeof id==='string'&&id.trim()!==''&&id!=='0';
const validMinutes=n=>Number.isFinite(n)&&n>=0;
const value=n=>n==null?'—':n;

function usageWindow(matches,days,end,asOf,selected){
  const start=shift(end,1-days), games=matches.filter(m=>m.day>=start);
  const appearances=games.filter(m=>m.role);
  const starts=appearances.filter(m=>m.role==='start').length;
  const minutes=appearances.filter(m=>validMinutes(m.minutes));
  const known=minutes.reduce((sum,m)=>sum+m.minutes,0);
  const incomplete=games.filter(m=>!m.complete).length;
  const unknown=appearances.filter(m=>m.role==='unknown').length;
  const partial=asOf<end;
  const covered=Boolean(selected)&&!partial&&!incomplete&&games.length>0;
  const gaps=appearances.slice(1).map(m=>m.gap);
  return {start,end,days,games,partial,incomplete,unknown,covered,
    apps:covered?appearances.length:null,starts:covered&&!unknown?starts:null,
    minutes:covered&&minutes.length===appearances.length?known:null,
    minRest:covered&&gaps.length?Math.min(...gaps):null,
    recordedApps:appearances.length,recordedStarts:starts,knownMinutes:known,minuteCount:minutes.length};
}

export function squadUsage(view,{asOf,player='',before=null,window=28}){
  if(!validDay(asOf))return {error:'A valid snapshot cutoff is needed for usage.'};
  const anchor=before?fixtureInstant(before.kickoff,before.competition):null;
  if(before&&(!Number.isFinite(anchor)||![before.home,before.away].includes(view.team)))
    return {error:'A matching club and kickoff are needed for pre-match usage.'};
  const end=before?shift(calendarDay(anchor),-1):asOf;
  const cutoff=end<asOf?end:asOf;
  if(view.recs.some(r=>!Number.isFinite(r.t)))return {error:'A missing kickoff prevents a dated usage comparison.'};
  const rows=view.recs.filter(r=>calendarDay(r.t)<=cutoff&&(!before||r.t<anchor));
  if(new Set(rows.map(r=>r.fixture.competition+'|'+r.key)).size!==rows.length)
    return {error:'A fixture appears twice. Usage is unavailable.'};
  const grid=seasonGrid(rows), players=grid.rows.filter(p=>validId(p.id));
  const selected=player?players.find(p=>p.id===player):players[0];
  let previous=null;
  const matches=rows.map((r,i)=>{
    const day=calendarDay(r.t), cell=selected?.cells.get(i);
    const ids=r.players.map(p=>p.id);
    const unique=ids.every(validId)&&new Set(ids).size===ids.length;
    const complete=!r.unavailable&&unique&&r.xi?.size===XI_SIZE;
    const role=cell?.role||null;
    const minutes=validMinutes(cell?.minutes)?cell.minutes:null;
    // Never infer a rest gap over a fixture that lost its player list.
    const gap=role&&previous&&complete?restDays(previous,day):null;
    if(!complete)previous=null;
    else if(role)previous=day;
    return {day,record:r,complete,role,minutes,gap};
  });
  const periods=[14,28].map(n=>usageWindow(matches,n,end,asOf,selected));
  const detail=periods.find(p=>p.days===Number(window))||periods[1];
  const last=previous&&end<=asOf?previous:null;
  const rest=last?restDays(last,before?calendarDay(anchor):asOf):null;
  return {team:view.team,players,selected,end,periods,detail,last,rest,first:matches[0]?.day};
}

function periodHtml(p){
  return `<tr data-usage-window="${p.days}" data-usage-apps="${p.apps??''}" data-usage-starts="${p.starts??''}"
    data-usage-minutes="${p.minutes??''}" data-usage-rest="${p.minRest??''}"><th scope="row">${p.days} days</th><td>${p.games.length}</td>
    <td>${value(p.apps)}</td><td>${value(p.starts)}</td><td>${value(p.minutes)}</td>
    <td>${p.minRest==null?'—':p.minRest+'d'}</td></tr>`;
}
function coverage(p){
  if(!p.games.length)return `<p class="note">${p.days} days · no recorded club games in this window.</p>`;
  if(p.covered&&!p.unknown&&p.minutes!=null)return '';
  const issues=[];
  if(p.incomplete)issues.push(`${p.incomplete} incomplete lineup${p.incomplete===1?'':'s'}`);
  if(p.unknown)issues.push('starting status missing');
  if(p.partial)issues.push('partial calendar');
  if(p.minuteCount<p.recordedApps)issues.push('missing minutes');
  return `<p class="note" data-usage-partial="${p.days}">${p.days} days · ${issues.join(' · ')}.
    Recorded starts ${p.recordedStarts} · ${p.minuteCount?`${p.knownMinutes} known min`:'no known minutes'}
    (${p.minuteCount}/${p.recordedApps} recorded appearances).</p>`;
}
function gameHtml(m,ctx){
  const r=m.record;
  const status={start:'Started',sub:'Came on',unknown:'Played · role unknown'}[m.role]||
    (m.complete?'No recorded appearance':'Lineup incomplete');
  return `<button type="button" class="ghost" data-centre="${esc(r.key)}" data-centre-comp="${esc(r.fixture.competition)}">
    ${fixtureHtml(r.fixture,ctx.label(r.fixture.competition),{badge:ctx.badge})}
    <span class="usage-event"><b>${status}</b>${m.role?` · ${value(m.minutes)} min · rest ${m.gap==null?'—':m.gap+'d'}`:''} →</span></button>`;
}

export function usageHtml(view,ctx){
  const data=squadUsage(view,ctx);
  const {selected,players,periods,detail}=data;
  const section=body=>`<section id="squad-usage" class="panel" data-selected="${esc(selected?.id||'')}">
    <h2>Squad usage</h2>${body}</section>`;
  if(data.error)return section(`<p role="alert">${esc(data.error)}</p>`);
  const choices=players.map(p=>{
    const label=players.some(q=>q!==p&&q.name===p.name)?p.name+' · '+p.id:p.name||p.id;
    return `<option value="${esc(p.id)}"${p===selected?' selected':''}>${esc(label)}</option>`;
  }).join('');
  const title=ctx.before?`Before ${shift(data.end,1)}`:`Through ${data.end}`;
  const top=`<p class="note">${esc(view.team)} · ${title} · selected competitions only</p>
    ${detail.partial?`<p class="note" role="status">Partial calendar. Snapshot ends ${esc(ctx.asOf)}.</p>`:''}
    ${choices?`<div class="usage-controls">
      <div><label for="usage-player">Player</label><select id="usage-player">
        ${selected?'':'<option value="" selected disabled>Choose a player…</option>'}${choices}</select></div>
      ${selected?`<button class="ghost" type="button" data-player="${esc(selected.id)}">Profile</button>`:''}</div>`:''}`;
  if(!selected)return section(`${top}<p class="note" role="status">${ctx.player?'No recorded appearance for this player':'No recorded appearances'} in the selected club history by this date.</p>`);
  return section(`${top}
    <div class="scroll" tabindex="0" role="region" aria-label="Usage for ${esc(selected.name)}"><table>
      <thead><tr><th>Period</th><th>Club</th><th>Apps</th><th>Starts</th><th>Min</th><th>Min rest</th></tr></thead>
      <tbody>${periods.map(periodHtml).join('')}</tbody></table></div>
    ${periods.map(coverage).join('')}
    <p class="note">${data.last?`Last appearance ${data.last} · ${data.rest}d to ${ctx.before?'kickoff':'cutoff'}.`:'Last appearance gap unavailable.'}
      Rest counts UK dates between kickoffs. Min rest uses consecutive appearances inside each window.</p>
    <p class="note">Club counts retained games. Other competitions or missing fixtures may shorten actual rest.${data.first>periods[1].start?` First retained game ${data.first}.`:''}</p>
    <div class="usage-controls"><label for="usage-window">Match log</label>
      <select id="usage-window">${periods.map(p=>`<option value="${p.days}"${p===detail?' selected':''}>${p.days} days</option>`).join('')}</select></div>
    <details id="usage-fixtures"${ctx.expanded?' open':''}>
      <summary>${detail.games.length} club games · ${detail.start} – ${detail.end}</summary>
      ${detail.games.slice().reverse().map(m=>gameHtml(m,ctx)).join('')}</details>`);
}
