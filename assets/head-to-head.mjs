// Head to head, venue form and rest days for the Match Centre preview. Pure: no DOM, no imports.
// `meetingContext` mirrors `meeting_context` in scripts/match_centre.py rule for rule (the laptop server and the PWA
// must return the same JSON; analysis/mussim_pwa_parity.mjs compares them). The other functions only turn that JSON
// into display numbers, so a missing value stays missing (unknown xG is never zero).
export const H2H_LIMIT=8,VENUE_LIMIT=5;
export const FORM_FIELDS=['competition','home','away','kickoff','home_goals','away_goals','home_xg','away_xg','outcome'];
const truthy=v=>['1','true','yes'].includes(String(v).toLowerCase());
export const num=v=>{if(v==null||String(v).trim()==='')return null;const n=Number(v);return Number.isFinite(n)?n:null;};
export const whole=v=>{const n=num(v);return n!==null&&n>=0&&Number.isInteger(n)?n:null;};
const newest=(a,b)=>a.kickoff<b.kickoff?1:a.kickoff>b.kickoff?-1:a.competition<b.competition?1:a.competition>b.competition?-1:a.home<b.home?1:a.home>b.home?-1:a.away<b.away?1:a.away>b.away?-1:0;

// master: /material/master rows. A result counts when it is played, not tbd, strictly before the fixture's day and within
// what the pre-match snapshot knew (`known`, the cut the existing `form` uses). A club is its master name, so Coupe de
// France's "Arsenal (Coupe de France)" is never Arsenal FC. Score as played: a shootout is not counted (level = draw).
export function meetingContext(master,fixture,known){
 const matchDay=fixture.kickoff.slice(0,10),{home,away}=fixture;
 const prior=master.filter(r=>truthy(r.played)&&!truthy(r.tbd)&&r.kickoff.slice(0,10)<=known&&r.kickoff.slice(0,10)<matchDay);
 const meetings=[],tally={home:0,draw:0,away:0},seasons=[];
 if(home!==away)for(const r of prior.filter(r=>(r.home===home&&r.away===away)||(r.home===away&&r.away===home)).sort(newest)){
  const goals=[whole(r.home_goals),whole(r.away_goals)];if(goals.includes(null))continue;
  const [ours,theirs]=r.home===home?goals:[goals[1],goals[0]];
  tally[ours>theirs?'home':ours<theirs?'away':'draw']++;
  const season=whole(r.season);if(season!==null)seasons.push(season);
  meetings.push({competition:r.competition??null,season,kickoff:r.kickoff??null,home:r.home,away:r.away,home_goals:goals[0],away_goals:goals[1],home_xg:num(r.home_xg),away_xg:num(r.away_xg),outcome:r.outcome??null});
 }
 const h2h={meetings:meetings.length,home_wins:tally.home,draws:tally.draw,away_wins:tally.away,first_season:seasons.length?Math.min(...seasons):null,last:meetings.slice(0,H2H_LIMIT)};
 const atVenue=(side,team)=>prior.filter(r=>r[side]===team).sort(newest).slice(0,VENUE_LIMIT).map(r=>Object.fromEntries(FORM_FIELDS.map(k=>[k,r[k]??null])));
 return {h2h,venue:{home:atVenue('home',home),away:atVenue('away',away)}};
}

// One side's venue form from that side's point of view. Goals for/against are summed only when every score is known; the
// mean xG only when there are five matches and each of them has both xG values.
export function venueSummary(entries,team){
 const rows=entries.map(entry=>{const own=entry.home===team,gf=whole(own?entry.home_goals:entry.away_goals),ga=whole(own?entry.away_goals:entry.home_goals),xf=num(own?entry.home_xg:entry.away_xg),xa=num(own?entry.away_xg:entry.home_xg);
  return {entry,own,opponent:own?entry.away:entry.home,gf,ga,xf,xa,result:gf===null||ga===null?null:gf>ga?'W':gf<ga?'L':'D'};});
 const scored=rows.every(r=>r.result!==null),sum=k=>rows.reduce((a,r)=>a+r[k],0);
 const xg=rows.length===VENUE_LIMIT&&rows.every(r=>r.xf!==null&&r.xa!==null);
 return {rows,n:rows.length,wins:rows.filter(r=>r.result==='W').length,draws:rows.filter(r=>r.result==='D').length,losses:rows.filter(r=>r.result==='L').length,
  gf:scored?sum('gf'):null,ga:scored?sum('ga'):null,xgf:xg?sum('xf')/rows.length:null,xga:xg?sum('xa')/rows.length:null};
}

// Calendar days between two UK dates (YYYY-MM-DD) as a whole number; null when either is missing or the order is wrong.
export function restDays(previousDay,matchDay){
 const a=Date.parse(previousDay+'T00:00:00Z'),b=Date.parse(matchDay+'T00:00:00Z');
 return Number.isFinite(a)&&Number.isFinite(b)&&b>=a?Math.round((b-a)/864e5):null;
}
