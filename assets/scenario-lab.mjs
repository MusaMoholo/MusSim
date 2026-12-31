// Scenario Lab. Memory-only: nothing here replaces or publishes the dashboard's stored forecast.
const metrics=[['points','Points'],['position','Position'],['title','Title'],['ucl','UCL'],['uel','UEL'],['uecl','UECL'],['relegation','Relegation']];
const MAX_ADJUSTMENTS=6,MAX_POINTS=100,SIMS=20000;
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const fixed=(v,d)=>Number(v.toFixed(d)).toFixed(d);
const signed=(v,d,unit='')=>{const x=Number(v.toFixed(d));return(x>0?'+':x<0?'−':'')+fixed(Math.abs(x),d)+unit;};
const pct=v=>fixed(v*100,1)+'%',pp=v=>signed(v*100,1,' pp');
const ordinal=n=>{const t=n%100,s=['th','st','nd','rd'];return n+(s[(t-20)%10]||s[t]||s[0]);};
// +1 good, −1 bad, 0 unchanged at the displayed precision; lowerIsBetter for position and relegation.
const tone=(delta,lowerIsBetter,digits)=>{const x=Number(delta.toFixed(digits));return x===0?0:(x>0)!==lowerIsBetter?1:-1;};
const toneClass=t=>t>0?'sc-good':t<0?'sc-bad':'sc-flat';
const arrow=(delta,digits)=>{const x=Number(delta.toFixed(digits));return x>0?'▲ ':x<0?'▼ ':'';};
const mulberry=seed=>{let s=seed>>>0;return()=>{s=(s+0x6D2B79F5)>>>0;let t=s;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return((t^t>>>14)>>>0)/4294967296;};};

// Rake a clipped club-by-position matrix back to the stored margins: every club fills one position and every
// position holds one club, so row and column sums must match the stored forecast's.
function rake(matrix,stored){
 const n=stored.length,rows=stored.map(r=>r.reduce((a,b)=>a+b,0)),cols=stored[0].map((_,c)=>stored.reduce((a,r)=>a+r[c],0));
 for(let pass=0;pass<500;pass++){let worst=0;
  matrix.forEach((row,i)=>{const sum=row.reduce((a,b)=>a+b,0);if(sum>0){const f=rows[i]/sum;worst=Math.max(worst,Math.abs(f-1));for(let c=0;c<n;c++)row[c]*=f;}});
  for(let c=0;c<n;c++){const sum=matrix.reduce((a,row)=>a+row[c],0);if(sum>0){const f=cols[c]/sum;worst=Math.max(worst,Math.abs(f-1));for(const row of matrix)row[c]*=f;}}
  if(worst<1e-12)return;}
 // Sparse tails can make scaling converge very slowly. Columns already balance.
 // Transfer any remaining row surplus within those same columns.
 const pool=new Float64Array(n),missing=new Float64Array(n);
 let need=0;
 matrix.forEach((row,i)=>{
  const sum=row.reduce((a,b)=>a+b,0);
  if(sum>rows[i]){
   const fraction=(sum-rows[i])/sum;
   row.forEach((v,c)=>{pool[c]+=v*fraction;row[c]-=v*fraction;});
  }else{missing[i]=rows[i]-sum;need+=missing[i];}
 });
 if(need>0)matrix.forEach((row,i)=>pool.forEach((v,c)=>{row[c]+=v*missing[i]/need;}));
}

// With one adjustment, every paired draw moves that club in the same direction.
// Raking can reverse a small change in a tail. Bound its cumulative chances at
// each rank, exchanging the necessary mass with peers in those same columns.
function keepDirection(rows,club){
 const {baseline,scenario}=club.dist,peers=rows.filter(r=>r!==club).map(r=>r.dist.scenario);
 let before=0,after=0,last=0;
 const target=scenario.map((p,c)=>{
  before+=baseline[c];after+=p;
  const total=c===scenario.length-1?after:club.adjustment>0?Math.max(before,after):Math.min(before,after);
  const mass=Math.max(0,total-last);last=total;return mass;
 });
 const give=scenario.map((p,c)=>Math.max(0,p-target[c])),sum=give.reduce((a,b)=>a+b,0);
 if(sum<1e-12)return;
 for(let c=0;c<target.length;c++){
  const need=target[c]-scenario[c];if(need<=0)continue;
  const available=peers.reduce((a,row)=>a+row[c],0);
  if(!available)continue;
  // Each peer contributes in proportion to its probability at this rank.
  for(const row of peers){
   const take=row[c]*Math.min(1,need/available);row[c]-=take;
   give.forEach((mass,j)=>{row[j]+=take*mass/sum;});
  }
 }
 club.dist.scenario=target;
}

// ---- Stored-marginals engine (no server, no model: also runs in the offline PWA) -------------------
// SEAM: a future stored-worlds sidecar would supply its own `sampler(pts,tie)` that fills one joint world;
// everything below (paired arms, ranking, standard errors) would stay the same. Nothing reads one today.
export function marginalSampler(teams,seed){
 const rand=mulberry(seed),cdf=teams.map(t=>{const total=t.pts.dist.reduce((a,b)=>a+b,0);let c=0;return t.pts.dist.map(p=>c+=p/total);});
 return(pts,tie)=>{for(let i=0;i<teams.length;i++){const u=rand(),c=cdf[i];let k=0;while(k<c.length-1&&c[k]<u)k++;pts[i]=k+teams[i].pts.offset;tie[i]=((teams[i].gd?.mean??0)+30*(rand()-.5))/1000;}};
}
// Points adjustments for one or several clubs (negative deducts, positive awards). Every club's final points
// are drawn independently from its stored distribution; both arms share the draws (common random numbers) so
// the paired change is precise, and that change is added to the stored forecast. A rough guide: it ignores
// that one club's results move its rivals'. With no adjustment the stored forecast is returned exactly.
export function adjustmentImpact(block,adjustments,{sims=SIMS,seed=1,sampler}={}){
 const teams=block?.teams||[],n=teams.length;
 if(!n||!teams.every(t=>t.pts?.dist?.length))return null;
 const index=new Map(teams.map((t,i)=>[t.team,i])),shift=new Float64Array(n),net=new Map();
 for(const a of adjustments||[]){const i=index.get(a?.team),p=Number(a?.points);if(i===undefined||!Number.isFinite(p))return null;shift[i]+=p;net.set(a.team,(net.get(a.team)||0)+p);}
 const live=shift.some(v=>v!==0),lo=n-(block.relegated||0),ucl=block.ucl_spots||0,sample=sampler||marginalSampler(teams,seed);
 const arm=()=>({title:new Float64Array(n),top4:new Float64Array(n),ucl:new Float64Array(n),releg:new Float64Array(n),pos:new Float64Array(n),dist:teams.map(()=>new Float64Array(n))});
 const arms=[arm(),live?arm():null],keys=['title','top4','ucl','releg','pos'];
 const diff=Object.fromEntries(keys.map(k=>[k,{sum:new Float64Array(n),sq:new Float64Array(n)}]));
 const pts=new Float64Array(n),tie=new Float64Array(n),key=new Float64Array(n),order=new Array(n),place=[new Int32Array(n),new Int32Array(n)];
 const tally=(d,i,v)=>{d.sum[i]+=v;d.sq[i]+=v*v;};
 for(let w=0;w<sims;w++){
  sample(pts,tie);
  for(let a=0;a<(live?2:1);a++){
   for(let i=0;i<n;i++){key[i]=pts[i]+(a?shift[i]:0)+tie[i];order[i]=i;}
   order.sort((x,y)=>key[y]-key[x]);const A=arms[a];
   for(let r=0;r<n;r++){const i=order[r];place[a][i]=r+1;A.pos[i]+=r+1;A.dist[i][r]++;if(r===0)A.title[i]++;if(r<4)A.top4[i]++;if(r<ucl)A.ucl[i]++;if(r>=lo)A.releg[i]++;}
  }
  if(live)for(let i=0;i<n;i++){const p0=place[0][i],p1=place[1][i];tally(diff.title,i,(p1===1)-(p0===1));tally(diff.top4,i,(p1<=4)-(p0<=4));tally(diff.ucl,i,(p1<=ucl)-(p0<=ucl));tally(diff.releg,i,(p1>lo)-(p0>lo));tally(diff.pos,i,p1-p0);}
 }
 if(!live)arms[1]=arms[0];
 const d=(k,i)=>(arms[1][k][i]-arms[0][k][i])/sims;
 // paired Monte Carlo standard error of each change (zero when nothing moved)
 const se=(k,i)=>{if(!live)return 0;const m=diff[k].sum[i]/sims;return Math.sqrt(Math.max(0,diff[k].sq[i]/sims-m*m)/sims);};
 // Stored value plus the paired change, so a club nothing touches keeps its stored value exactly.
 const p=(base,k,i)=>({baseline:base??0,scenario:clamp((base??0)+d(k,i),0,1),se:se(k,i)});
 const distribution=(t,i)=>{
  const stored=Array.isArray(t.dist)&&t.dist.length===n?t.dist.map(Number):null,base=stored||Array.from(arms[0].dist[i],v=>v/sims);
  let clipped=false;const raw=base.map((v,r)=>{const x=v+(arms[1].dist[i][r]-arms[0].dist[i][r])/sims;if(x<0){clipped=true;return 0;}return x;});
  if(clipped){const mass=base.reduce((a,b)=>a+b,0),sum=raw.reduce((a,b)=>a+b,0);if(sum>0)for(let r=0;r<n;r++)raw[r]=raw[r]/sum*mass;}
  return{baseline:base,scenario:raw};
 };
 const rows=teams.map((t,i)=>{const own=shift[i]!==0;return{team:t.team,adjusted:own,target:own,adjustment:shift[i],
  points:{baseline:t.mean_pts,scenario:t.mean_pts+shift[i],se:0},
  position:{baseline:t.mean_pos,scenario:clamp(t.mean_pos+d('pos',i),1,n),se:se('pos',i)},
  title:p(t.p_win,'title',i),top4:p(t.p_top4,'top4',i),ucl:ucl?p(t.p_ucl,'ucl',i):null,releg:p(t.p_releg,'releg',i),dist:distribution(t,i)};});
 if(live&&teams.every(t=>Array.isArray(t.dist)&&t.dist.length===n)){
  rake(rows.map(r=>r.dist.scenario),teams.map(t=>t.dist.map(Number)));
  const changed=rows.filter(r=>r.adjusted);
  if(changed.length===1)keepDirection(rows,changed[0]);
 }
 // Title, top-four and relegation are partial sums of the adjusted finishing distribution, so a club's
 // headline figures and its chart always agree (the stored values already satisfy this to 1e-16).
 if(live)for(const [r,t] of rows.map((r,i)=>[r,teams[i]]))if(Array.isArray(t.dist)&&t.dist.length===n){const part=(from,to)=>r.dist.scenario.slice(from,to).reduce((a,b)=>a+b,0);
  r.title.scenario=clamp(part(0,1),0,1);r.top4.scenario=clamp(part(0,Math.min(4,n)),0,1);r.releg.scenario=clamp(part(lo,n),0,1);}
 rows.sort((a,b)=>a.position.scenario-b.position.scenario||(a.team<b.team?-1:1));
 return{sims,seed,rows,uclSpots:ucl,relegated:block.relegated||0,adjustments:[...net].map(([team,points])=>({team,points}))};
}
// One club docked `deduct` points (the original single-club tool); kept for existing callers and checks.
export function deductionImpact(block,team,deduct,options){
 const impact=adjustmentImpact(block,[{team,points:-deduct}],options);
 if(impact)for(const r of impact.rows)r.target=r.team===team;
 return impact;
}

// ---- Shared pieces --------------------------------------------------------------------------------
const codeOf=(ctx,team)=>ctx.code?.(team)||String(team).replace(/[^A-Za-z]/g,'').slice(0,3).toUpperCase();
const teamHtml=(ctx,team)=>`<span class="sc-club">${ctx.badge?.(team)||''}<span class="sc-name">${ctx.esc(team)}</span><span class="sc-code" aria-hidden="true">${ctx.esc(codeOf(ctx,team))}</span></span>`;
// Remember which control had focus (by id or data-sc-key) across a re-render, and put it back afterwards.
function keepFocus(root,render){
 const el=root.querySelector(':focus'),sel=el&&(el.id?'#'+el.id:el.dataset?.scKey?`[data-sc-key="${CSS.escape(el.dataset.scKey)}"]`:''),caret=el&&typeof el.selectionStart==='number'?el.selectionStart:null;
 const scroll=[...root.querySelectorAll('.scroll')].map(s=>s.scrollLeft);
 render();
 [...root.querySelectorAll('.scroll')].forEach((s,i)=>{if(scroll[i])s.scrollLeft=scroll[i];});
 const next=sel&&root.querySelector(sel);if(next){next.focus({preventScroll:true});if(caret!=null&&next.type==='search')try{next.setSelectionRange(caret,caret);}catch{}}
}
// Before → after finishing-position chart. Bars are the mark; the readout line below is the tooltip's twin
// (pointer, tap or arrow keys), so every value stays reachable without hovering.
function chartHtml({base,scen,ucl=0,relegated=0,label,esc}){
 const n=base.length,peak=Math.max(...base,...scen,0.0001),top=[.04,.1,.2,.3,.4,.5,.6,.8,1].find(s=>s>=peak)||1,h=v=>(v/top*100).toFixed(2)+'%';
 const slots=base.map((b,i)=>`<div class="sc-slot" data-i="${i}"><i class="sc-b0" style="height:${h(b)}"></i><i class="sc-b1" style="height:${h(scen[i])}"></i></div>`).join('');
 const marks=base.map((_,i)=>`<span>${i===0||(i+1)%5===0||i===n-1?i+1:''}</span>`).join('');
 const zone=(cls,from,count,text)=>count>0?`<span class="sc-zone ${cls}" style="grid-column:${from}/span ${count}" title="${esc(text)}">${cls==='sc-zg'?'UCL':'Rel.'}</span>`:'';
 return`<figure class="sc-chart"><figcaption class="legend sc-legend"><span><i class="sc-key sc-key0"></i>Stored forecast</span><span><i class="sc-key sc-key1"></i>With adjustments</span>${ucl?'<span><i class="sc-key sc-keyg"></i>UCL places</span>':''}${relegated?'<span><i class="sc-key sc-keyr"></i>Relegation</span>':''}</figcaption>
 <div class="sc-plotwrap"><div class="sc-ylab" aria-hidden="true"><span style="bottom:0">0%</span><span style="bottom:50%">${Math.round(top*50)}%</span><span style="bottom:100%">${Math.round(top*100)}%</span></div>
 <div class="sc-plot" tabindex="0" role="group" aria-label="${esc(label)} finishing position, stored forecast and with adjustments. Arrow keys read each position." style="--n:${n}">${ucl?`<i class="sc-band sc-bg" style="width:${ucl/n*100}%"></i>`:''}${relegated?`<i class="sc-band sc-br" style="width:${relegated/n*100}%"></i>`:''}<i class="sc-grid" style="bottom:50%"></i><i class="sc-grid" style="bottom:100%"></i>${slots}</div></div>
 <div class="sc-axes" style="--n:${n}"><div class="sc-xlab" aria-hidden="true">${marks}</div><div class="sc-zrow" aria-hidden="true">${zone('sc-zg',1,ucl,'Champions League places')}${zone('sc-zr',n-relegated+1,relegated,'Relegation places')}</div></div>
 <p class="sc-readout" role="status" aria-live="polite"></p></figure>`;
}
function wireChart(scope,{base,scen}){
 const plot=scope.querySelector('.sc-plot'),out=scope.querySelector('.sc-readout');if(!plot||!out)return;
 const slots=[...plot.querySelectorAll('.sc-slot')],n=slots.length;let at=0;
 for(let i=1;i<n;i++)if(Math.abs(scen[i]-base[i])>Math.abs(scen[at]-base[at]))at=i;
 const moved=Math.abs(scen[at]-base[at])>=5e-4;
 const show=(i,lead='')=>{at=clamp(i,0,n-1);slots.forEach((s,j)=>s.classList.toggle('on',j===at));out.textContent=`${lead}${ordinal(at+1)}: ${pct(base[at])} → ${pct(scen[at])} (${pp(scen[at]-base[at])})`;};
 if(moved)show(at,'Largest change · ');else{out.textContent='No change from the stored forecast. Hover, tap or use arrow keys to read each position.';}
 const hit=e=>{const s=e.target.closest?.('.sc-slot');if(s)show(Number(s.dataset.i));};
 plot.addEventListener('pointermove',hit);plot.addEventListener('click',hit);
 plot.addEventListener('keydown',e=>{const step={ArrowRight:1,ArrowLeft:-1}[e.key];if(step)show(at+step);else if(e.key==='Home')show(0);else if(e.key==='End')show(n-1);else return;e.preventDefault();});
}

// ---- Points adjustments: runs on this device from the stored forecast ---------------------------------
const SORTS={rank:{best:'asc'},pts:{best:'desc'},pos:{best:'asc'},title:{best:'desc'},top4:{best:'desc'},ucl:{best:'desc'},releg:{best:'asc'}};
function mountAdjustments(root,ctx){
 const {esc,block}=ctx,teams=block?.teams||[];
 if(!teams.length)return;
 if(!teams.every(t=>t.pts?.dist?.length)){root.innerHTML='<div class="panel sc-panel"><h2>Points adjustments</h2><p class="note" role="status">This snapshot predates stored points distributions, so adjustments cannot be estimated. Choose a newer snapshot.</p></div>';return;}
 const names=new Set(teams.map(t=>t.team)),code=t=>codeOf(ctx,t);
 const by=(f,dir)=>[...teams].sort((a,b)=>dir*((f(a)??0)-(f(b)??0))||(a.team<b.team?-1:1)),byTitle=by(t=>t.p_win,-1),byPos=by(t=>t.mean_pos,1),byRel=by(t=>t.p_releg,-1);
 const rankBase=new Map(byPos.map((t,i)=>[t.team,i+1])),leader=byTitle[0].team,fallback=(teams.find(t=>/^Man(chester)? City$/.test(t.team))||byTitle[0]).team;
 const clean=list=>{const seen=new Set(),out=[];for(const a of Array.isArray(list)?list:[]){const v=Math.round(Number(a?.points));if(names.has(a?.team)&&!seen.has(a.team)&&Number.isFinite(v)&&v!==0&&Math.abs(v)<=MAX_POINTS&&out.length<MAX_ADJUSTMENTS){seen.add(a.team);out.push({team:a.team,points:v});}}return out;};
 const example=(label,title,adj)=>({label,title,adj});
 const examples=[example(`${code(leader)} −6`,`${leader} docked 6 points`,[{team:leader,points:-6}])];
 if(byTitle[1])examples.push(example(`${code(leader)} −3 · ${code(byTitle[1].team)} +3`,`${leader} docked 3 points, ${byTitle[1].team} awarded 3`,[{team:leader,points:-3},{team:byTitle[1].team,points:3}]));
 if(byPos[4])examples.push(example(`${code(byPos[3].team)} −3 · ${code(byPos[4].team)} +3`,`Top-four race: ${byPos[3].team} docked 3 points, ${byPos[4].team} awarded 3`,[{team:byPos[3].team,points:-3},{team:byPos[4].team,points:3}]));
 if((byRel[0].p_releg||0)>0)examples.push(example(`${code(byRel[0].team)} +6`,`${byRel[0].team}, the likeliest to go down, awarded 6 points`,[{team:byRel[0].team,points:6}]));
 const saved=ctx.adjust&&ctx.adjust.competition===ctx.competition?ctx.adjust:null,legacy=ctx.deduction&&Number.isInteger(ctx.deduction.points)?[{team:ctx.deduction.team,points:-ctx.deduction.points}]:null;
 let adj=clean(saved?saved.adj:legacy||[{team:fallback,points:-10}]);
 let focus=names.has(saved?.focus)?saved.focus:(adj[0]?.team||fallback);
 const sortSaved=saved?.sort||{};
 let sort={key:SORTS[sortSaved.key]?sortSaved.key:'rank',dir:['asc','desc'].includes(sortSaved.dir)?sortSaved.dir:'asc',mode:sortSaved.mode==='change'?'change':'value'};
 let kind=(adj.find(a=>a.team===focus)?.points??-1)>0?'award':'deduct',notice='',methodOpen=false,tableOpen=false,memoKey='',memo=null;
 const impact=()=>{const key=JSON.stringify(adj);if(key!==memoKey){memo=adjustmentImpact(block,adj,{sims:SIMS});memoKey=key;}return memo;};
 const persist=()=>ctx.onAdjust?.({competition:ctx.competition,adj,focus,sort});
 const find=team=>adj.find(a=>a.team===team);
 const setPoints=(team,v)=>{const i=adj.findIndex(a=>a.team===team);notice='';
  if(!v){if(i>=0)adj.splice(i,1);}
  else if(i>=0)adj[i].points=v;
  else if(adj.length>=MAX_ADJUSTMENTS){notice=`Up to ${MAX_ADJUSTMENTS} clubs can be adjusted at once. Remove one first.`;}
  else adj.push({team,points:v});};
 const sortRows=rows=>{
  const val=r=>{if(sort.key==='rank')return sort.mode==='change'?r.rankBase-r.rank:r.rank;const m=sort.key==='pts'?r.points:sort.key==='pos'?r.position:r[sort.key];return m?(sort.mode==='change'?m.scenario-m.baseline:m.scenario):null;};
  const sign=sort.dir==='asc'?1:-1;
  return[...rows].sort((a,b)=>{const x=val(a),y=val(b);if(x===null||y===null)return(x===null)-(y===null);return(x-y)*sign||(a.rank-b.rank);});
 };
 const chg=(delta,se,lower,digits,unit,scale,text)=>{const t=tone(delta*(unit?100:1),lower,digits),noise=se>0&&Math.abs(delta)<2*se;
  return`<span class="sc-chg ${toneClass(t)}${noise&&t?' sc-noise':''}" style="--r:${scale?Math.min(1,Math.abs(delta)/scale).toFixed(2):0}"${noise&&t?' title="Within Monte Carlo noise (under 2 standard errors)"':''}${t?'':' aria-hidden="true"'}>${text}</span>`;};
 function draw(){
  const result=impact(),view=result.rows.map((r,i)=>({...r,rank:i+1,rankBase:rankBase.get(r.team)})),row=view.find(r=>r.team===focus),own=find(focus);
  const showUcl=Boolean(result.uclSpots)&&result.uclSpots!==4,cap=(k,f)=>Math.max(1e-9,...view.map(r=>r[k]?Math.abs(f(r[k])):0));
  const scale={title:cap('title',m=>m.scenario-m.baseline),top4:cap('top4',m=>m.scenario-m.baseline),ucl:cap('ucl',m=>m.scenario-m.baseline),releg:cap('releg',m=>m.scenario-m.baseline),pos:cap('position',m=>m.scenario-m.baseline)};
  const tile=(k,m,lower,kindOf)=>{const dlt=m.scenario-m.baseline,t=tone(dlt*(kindOf==='pp'?100:1),lower,1),value=kindOf==='pp'?pct(m.scenario):fixed(m.scenario,1);
   return`<div class="sc-tile"><span class="sc-k">${k}</span><b class="sc-v">${value}</b><span class="sc-s ${toneClass(t)}">${arrow(dlt*(kindOf==='pp'?100:1),1)}${kindOf==='pp'?pp(dlt):signed(dlt,1)}</span><span class="sc-w">was ${kindOf==='pp'?pct(m.baseline):fixed(m.baseline,1)}</span></div>`;};
  const tiles=[tile('Title',row.title,false,'pp'),tile('Top 4',row.top4,false,'pp'),...(showUcl?[tile('Champions League',row.ucl,false,'pp')]:[]),tile('Relegation',row.releg,true,'pp'),tile('Mean points',row.points,false,'n'),tile('Mean position',row.position,true,'n')].join('');
  const group=(label,body)=>`<div class="sc-group" role="group" aria-label="${label} presets"><span class="sc-gl">${label}</span>${body}</div>`;
  const chip=(key,text,aria,on,extra='')=>`<button type="button" class="sc-chip" data-sc-key="${key}" ${extra} aria-label="${esc(aria)}" aria-pressed="${on}">${esc(text)}</button>`;
  const presets=`<div class="sc-groups">${group('Deduct',[1,3,6,9,10,12,15].map(v=>chip('d'+v,'−'+v,`Deduct ${v} points from ${focus}`,own?.points===-v,`data-sc-points="${-v}"`)).join(''))}${group('Award',[1,3,6].map(v=>chip('a'+v,'+'+v,`Award ${v} points to ${focus}`,own?.points===v,`data-sc-points="${v}"`)).join(''))}${group('Examples',examples.map((e,i)=>chip('e'+i,e.label,e.title,JSON.stringify(clean(e.adj))===JSON.stringify(adj),`data-sc-example="${i}"`)).join(''))}<div class="sc-group"><button type="button" class="ghost sc-clear" data-sc-key="clear" data-sc-clear${adj.length?'':' disabled'}>Clear all</button></div></div>`;
  const applied=adj.length?`<ul class="sc-applied" aria-label="Applied adjustments">${adj.map(a=>`<li class="${a.team===focus?'on':''}"><button type="button" class="sc-pick" data-sc-key="pick:${esc(a.team)}" data-sc-focus="${esc(a.team)}" aria-pressed="${a.team===focus}" aria-label="${esc(a.team)} ${a.points>0?'awarded':'docked'} ${Math.abs(a.points)} points. Show this club.">${teamHtml(ctx,a.team)}<b class="${a.points>0?'sc-good':'sc-bad'}">${signed(a.points,0)}</b></button><button type="button" class="sc-x" data-sc-key="drop:${esc(a.team)}" data-sc-drop="${esc(a.team)}" aria-label="Remove ${esc(a.team)} adjustment of ${signed(a.points,0)} points">✕</button></li>`).join('')}</ul>`:`<p class="note sc-empty">No adjustments · the figures below are the stored forecast. Pick a club and a preset or enter points.</p>`;
  const swing=[];for(const r of view)if(!r.adjusted)for(const [k,label,lower] of [['title','Title',false],['top4','Top 4',false],['ucl','UCL',false],['releg','Relegation',true]]){const m=r[k];if(!m||(k==='ucl'&&!showUcl))continue;const dlt=m.scenario-m.baseline;if(Math.abs(dlt)>=.005&&tone(dlt*100,lower,1))swing.push({team:r.team,label,dlt,t:tone(dlt*100,lower,1)});}
  swing.sort((a,b)=>Math.abs(b.dlt)-Math.abs(a.dlt)||(a.team<b.team?-1:1));const seen=new Map(),cards=[];for(const s of swing){if((seen.get(s.team)||0)>=1)continue;seen.set(s.team,1);cards.push(s);if(cards.length===4)break;}
  const swings=cards.length?`<h3>Knock-on effects <span class="sc-hint">biggest changes for clubs without an adjustment</span></h3><ul class="sc-swings">${cards.map(s=>`<li><button type="button" class="sc-swing" data-sc-key="swing:${esc(s.team)}" data-sc-focus="${esc(s.team)}" aria-label="${esc(s.team)} ${s.label} ${pp(s.dlt)}. Show this club.">${teamHtml(ctx,s.team)}<span class="sc-sl">${s.label}</span><b class="${toneClass(s.t)}">${arrow(s.dlt*100,1)}${pp(s.dlt)}</b></button></li>`).join('')}</ul>`:'';
  const th=(key,text,cls='')=>{const on=sort.key===key,dir=on?(sort.dir==='asc'?'ascending':'descending'):'none';return`<th class="${cls}" aria-sort="${dir}"><button type="button" class="sc-sort" data-sc-key="sort:${key}" data-sc-sort="${key}" aria-label="Sort by ${text}${sort.mode==='change'&&key!=='rank'?' change':''}">${text}${sort.mode==='change'&&key!=='rank'?' Δ':''}${on?`<span class="arrow">${sort.dir==='asc'?'▲':'▼'}</span>`:''}</button></th>`;};
  const prob=(m,k,lower)=>m?`<td><span class="sc-val">${pct(m.scenario)}</span>${chg(m.scenario-m.baseline,m.se,lower,1,'pp',scale[k],pp(m.scenario-m.baseline))}</td>`:'<td>—</td>';
  const body=sortRows(view).map(r=>{const mv=r.rankBase-r.rank,mt=mv>0?1:mv<0?-1:0;
   return`<tr class="${r.team===focus?'focus':''}${r.adjusted?' sc-adjusted':''}"><td class="team"><span class="sc-rn">${r.rank}</span><button type="button" class="sc-team" data-sc-key="club:${esc(r.team)}" data-sc-focus="${esc(r.team)}" aria-label="${esc(r.team)}${r.adjusted?', adjusted '+signed(r.adjustment,0)+' points':''}. Show this club.">${teamHtml(ctx,r.team)}</button><span class="sc-mv ${toneClass(mt)}">${mt?(mt>0?'▲':'▼')+Math.abs(mv):''}</span></td>
   <td><span class="sc-val">${fixed(r.points.scenario,1)}</span>${r.adjusted?`<span class="sc-chg ${r.adjustment>0?'sc-good':'sc-bad'}" style="--r:1">${signed(r.adjustment,0)} pts</span>`:'<span class="sc-chg sc-flat" style="--r:0" aria-hidden="true">0 pts</span>'}</td>
   <td><span class="sc-val">${fixed(r.position.scenario,1)}</span>${chg(r.position.scenario-r.position.baseline,r.position.se,true,1,'',scale.pos,signed(r.position.scenario-r.position.baseline,1))}</td>${prob(r.title,'title',false)}${prob(r.top4,'top4',false)}${showUcl?prob(r.ucl,'ucl',false):''}${prob(r.releg,'releg',true)}</tr>`;}).join('');
  const dist=row.dist,peak=dist.scenario.map((v,i)=>[v,i]).sort((a,b)=>b[0]-a[0])[0];
  const status=`${focus}${own?` · ${own.points>0?'awarded':'docked'} ${Math.abs(own.points)} points`:' · not adjusted'} · mean points ${fixed(row.points.baseline,1)} → ${fixed(row.points.scenario,1)} · mean position ${fixed(row.position.baseline,1)} → ${fixed(row.position.scenario,1)} · title ${pct(row.title.baseline)} → ${pct(row.title.scenario)} · relegation ${pct(row.releg.baseline)} → ${pct(row.releg.scenario)} · most likely finish ${ordinal(peak[1]+1)}`;
  const tableRows=dist.baseline.map((b,i)=>`<tr><td class="team">${ordinal(i+1)}</td><td>${pct(b)}</td><td>${pct(dist.scenario[i])}</td><td>${pp(dist.scenario[i]-b)}</td></tr>`).join('');
  const kinds=[['deduct','Deduct'],['award','Award']];
  const magnitude=own?String(Math.abs(own.points)):'';
  keepFocus(root,()=>{root.innerHTML=`<div class="panel sc-panel" id="sc-adjust"><h2>Points adjustments</h2><p class="note">Deduct or award league points for one or several clubs and see the rough effect on this season's forecast. <b>Runs on this device</b> from the stored forecast, so it also works offline in MusSim.</p>
  <div class="row sc-builder"><div><label for="sc-club">Club</label><select id="sc-club">${teams.map(t=>`<option value="${esc(t.team)}"${t.team===focus?' selected':''}>${esc(t.team)}${find(t.team)?' ('+signed(find(t.team).points,0)+')':''}</option>`).join('')}</select></div>
  <div class="seg small" role="group" aria-label="Adjustment type">${kinds.map(([k,l])=>`<button type="button" data-sc-key="kind:${k}" data-sc-kind="${k}" aria-pressed="${kind===k}">${l}</button>`).join('')}</div>
  <div><label for="sc-points">Points</label><input id="sc-points" type="number" inputmode="numeric" min="0" max="${MAX_POINTS}" step="1" placeholder="0" value="${magnitude}" aria-describedby="sc-notice"></div></div>
  <p id="sc-notice" class="note sc-notice" role="status">${esc(notice)}</p>${presets}${applied}
  <p class="sc-sr" role="status">${esc(status)}</p>
  <h3 class="sc-focus-h">${teamHtml(ctx,focus)} <span class="sc-hint">${own?`${own.points>0?'awarded':'docked'} ${Math.abs(own.points)} points`:'not adjusted'} · before → after</span></h3>
  <div class="sc-tiles" role="group" aria-label="${esc(focus)} forecast before and after">${tiles}</div>
  ${chartHtml({base:dist.baseline,scen:dist.scenario,ucl:result.uclSpots,relegated:result.relegated,label:focus,esc})}
  <details class="sc-values"${tableOpen?' open':''}><summary>Position values</summary><div class="scroll" tabindex="0" role="region" aria-label="${esc(focus)} finishing position values"><table class="narrow"><thead><tr><th class="team">Finish</th><th>Stored</th><th>Adjusted</th><th>Change</th></tr></thead><tbody>${tableRows}</tbody></table></div></details>
  ${swings}
  <h3>All clubs</h3><div class="row sc-tablectl"><div class="seg small" role="group" aria-label="Sort columns by"><span class="seglab">Sort by</span><button type="button" data-sc-key="mode:value" data-sc-sortmode="value" aria-pressed="${sort.mode==='value'}">New forecast</button><button type="button" data-sc-key="mode:change" data-sc-sortmode="change" aria-pressed="${sort.mode==='change'}">Change</button></div></div>
  <div class="scroll" tabindex="0" role="region" aria-label="Forecast changes for every club"><table class="sc-table"><thead><tr>${th('rank','Club','team')}${th('pts','Pts')}${th('pos','Pos')}${th('title','Title')}${th('top4','Top 4')}${showUcl?th('ucl','UCL'):''}${th('releg','Rel.')}</tr></thead><tbody>${body}</tbody></table></div>
  <p class="note sc-legendline"><b>Value</b> · new forecast · <b>small figure</b> · change from the stored forecast, green better, red worse, grey within Monte Carlo noise · ▲▼ places gained or lost</p>
  <details class="sc-method"${methodOpen?' open':''}><summary>Method</summary><p class="note"><b>Paired simulation</b> · each club's final points are drawn independently from its stored distribution (${result.sims.toLocaleString()} seasons, fixed seed), with and without the adjustments · ties broken by forecast goal difference · <b>Result</b> · stored forecast plus the paired change · <b>Rough guide</b> · clubs are treated as independent, so one club's results do not move its rivals · adjustments apply in full from today · Champions League counts the league's own places only · changes under two Monte Carlo standard errors are greyed · not a published forecast.</p></details></div>`;});
  wire(row);
 }
 function wire(row){
  const q=s=>root.querySelector(s),all=s=>[...root.querySelectorAll(s)];
  wireChart(root,{base:row.dist.baseline,scen:row.dist.scenario});
  const commit=(next)=>{notice=next??notice;persist();draw();};
  q('#sc-club').onchange=e=>{focus=e.target.value;const a=find(focus);if(a)kind=a.points>0?'award':'deduct';notice='';persist();draw();};
  q('#sc-points').onchange=e=>{const v=Math.round(Number(e.target.value));setPoints(focus,Number.isFinite(v)&&v>0?(kind==='award'?1:-1)*Math.min(MAX_POINTS,v):0);commit();};
  q('#sc-points').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();e.target.blur();e.target.dispatchEvent(new Event('change'));}};
  all('[data-sc-kind]').forEach(b=>b.onclick=()=>{kind=b.dataset.scKind;const a=find(focus);if(a)setPoints(focus,(kind==='award'?1:-1)*Math.abs(a.points));commit('');});
  all('[data-sc-points]').forEach(b=>b.onclick=()=>{const v=Number(b.dataset.scPoints);kind=v>0?'award':'deduct';setPoints(focus,find(focus)?.points===v?0:v);commit();});
  all('[data-sc-example]').forEach(b=>b.onclick=()=>{const e=examples[Number(b.dataset.scExample)];adj=clean(e.adj);focus=adj[0].team;kind=adj[0].points>0?'award':'deduct';commit('');});
  q('[data-sc-clear]').onclick=()=>{adj=[];commit('');q('#sc-club')?.focus({preventScroll:true});};
  all('[data-sc-focus]').forEach(b=>b.onclick=()=>{focus=b.dataset.scFocus;const a=find(focus);if(a)kind=a.points>0?'award':'deduct';persist();draw();});
  all('[data-sc-drop]').forEach(b=>b.onclick=()=>{const team=b.dataset.scDrop,i=adj.findIndex(a=>a.team===team);adj.splice(i,1);notice='';persist();draw();(q(`[data-sc-key="pick:${CSS.escape(adj[Math.min(i,adj.length-1)]?.team||'')}"]`)||q('#sc-club')).focus({preventScroll:true});});
  all('[data-sc-sort]').forEach(b=>b.onclick=()=>{const key=b.dataset.scSort;if(sort.key===key)sort.dir=sort.dir==='asc'?'desc':'asc';else{sort.key=key;sort.dir=key==='rank'&&sort.mode==='change'?'desc':SORTS[key].best;}persist();draw();});
  all('[data-sc-sortmode]').forEach(b=>b.onclick=()=>{sort.mode=b.dataset.scSortmode;sort.dir=sort.key==='rank'&&sort.mode==='change'?'desc':SORTS[sort.key].best;persist();draw();});
  q('.sc-method').ontoggle=e=>{methodOpen=e.target.open;};q('.sc-values').ontoggle=e=>{tableOpen=e.target.open;};
 }
 draw();
}

// ---- Fixture experiments: server-side complete-world rejection (laptop only) --------------------------
async function mountExperiments(root,ctx){
 const {esc,fixtureHtml,definition={},job:initialJob='',onState}=ctx;
 let disposed=false,timer,cat,job=definition.competition&&definition.competition!==ctx.competition?'':initialJob,running=false,result=null,metric='points',jobLoaded=false,sortBy='order',detailOpen=false,notice='';
 let conditions=Array.isArray(definition.conditions)?definition.conditions.map(c=>({...c})):[],worlds=definition.worlds||5000,seed=definition.seed??1;
 const q=s=>root.querySelector(s),options=(rows,value)=>rows.map(([k,v])=>`<option value="${esc(k)}"${k===value?' selected':''}>${esc(v)}</option>`).join('');
 const request=async(url,body)=>{const response=await fetch(url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw Error(data.error||data.message||'Request failed');return data;};
 const current=()=>({competition:ctx.competition,date:ctx.source?.date,revision:ctx.source?.projection_sha256,worlds:Number(worlds),seed:Number(seed),conditions});
 const persist=()=>onState(current(),job);
 const error=e=>{if(!disposed){q('#scenario-error').textContent=e.message;q('#scenario-error').hidden=false;}};
 const zones=ctx.block&&ctx.block.competition===ctx.competition?{ucl:ctx.block.ucl_spots||0,relegated:ctx.block.relegated||0}:{ucl:0,relegated:0};
 root.innerHTML='<div class="panel sc-panel"><h2>Fixture experiments</h2><p role="status">Loading future fixtures…</p></div>';
 try{cat=await request('/api/scenario/catalog?'+new URLSearchParams({date:ctx.source?.date||'',pr:ctx.source?.projection_sha256||''}));}catch(e){if(!disposed)root.innerHTML=`<div class="panel sc-panel"><h2>Fixture experiments</h2><p role="alert">${esc(e.message)}. If the server was running before this update, restart scripts/serve.py to enable Scenario Lab.</p></div>`;return()=>{disposed=true;};}
 if(disposed||!root.isConnected)return()=>{};
 if(!cat.available){root.innerHTML=`<div class="panel sc-panel sc-laptop"><h2>Fixture experiments</h2><p class="note" role="status"><b>Laptop only</b> · ${esc(cat.reason)} They re-simulate whole seasons for assumed results, which needs the model running through <code>scripts/serve.py</code>. The points adjustments above run on this device.</p></div>`;return()=>{};}
 if(ctx.fixture&&!conditions.length){const f=cat.fixtures.find(f=>f.home===ctx.fixture.home&&f.away===ctx.fixture.away&&f.kickoff===ctx.fixture.kickoff&&f.competition===ctx.fixture.competition);if(f)conditions=[{fixture:f.id,outcome:'home'}];}
 const fixtureMap=new Map(cat.fixtures.map(f=>[f.id,f])),kick=(a,b)=>(a.kickoff<b.kickoff?-1:a.kickoff>b.kickoff?1:0)||(a.id<b.id?-1:1);
 const outcomeText=(c,f)=>!f?'Fixture unavailable':c.outcome==='home'?`${f.home} win`:c.outcome==='away'?`${f.away} win`:c.outcome==='draw'?'Draw':`Exact score ${c.score?.[0]??'?'}–${c.score?.[1]??'?'}`;
 // Add or update assumptions without exceeding the server's limit; reports what was skipped.
 const merge=list=>{let added=0,skipped=0;for(const c of list){const at=conditions.findIndex(x=>x.fixture===c.fixture);if(at>=0){conditions[at]={fixture:c.fixture,outcome:c.outcome};added++;}else if(conditions.length<cat.max_conditions){conditions.push({fixture:c.fixture,outcome:c.outcome});added++;}else skipped++;}
  notice=skipped?`Added ${added} · ${skipped} skipped because ${cat.max_conditions} assumptions is the limit.`:'';return added;};
 const sideOf=(f,club,wins)=>(f.home===club)===wins?'home':'away';
 function render(){
  const focus=q(':focus'),focusKey=focus?.id?'#'+focus.id:focus?.dataset?.scKey?`[data-sc-key="${CSS.escape(focus.dataset.scKey)}"]`:'',selection=focus?.selectionStart;
  root.innerHTML=`<div class="panel sc-panel sc-exp"><h2>Fixture experiments · ${esc(ctx.label(ctx.competition))}</h2><p class="note">What happens if these results occur? Compare a fresh baseline with seasons matching every assumption. <b>Runs on this laptop</b> · results stay in this session.</p><div id="scenario-error" class="err" role="alert" hidden></div>
  <h3>1 · Choose results to assume</h3>
  <div class="row scenario-controls"><div><label for="scenario-league">Fixture competition</label><select id="scenario-league"${running?' disabled':''}>${options(cat.competitions.map(c=>[c,ctx.label(c)]),ctx.competition)}</select></div><div><label for="scenario-search">Find a club or fixture</label><input id="scenario-search" type="search" placeholder="Team name…" autocomplete="off"${running?' disabled':''}></div></div>
  <div id="scenario-quick" class="sc-groups"></div><p id="scenario-quick-note" class="note sc-notice" role="status"></p>
  <ul id="scenario-candidates" class="sc-cands" aria-label="Upcoming fixtures"></ul>
  <details class="sc-menu"><summary>Pick from the full fixture list</summary><div class="row scenario-controls"><div class="scenario-fixture-picker"><label for="scenario-fixture">Future fixture</label><select id="scenario-fixture"${running?' disabled':''}></select></div><button id="scenario-add" class="ghost"${running||conditions.length>=cat.max_conditions?' disabled':''}>Add assumption</button></div></details>
  <p id="scenario-fixture-count" class="note"></p>
  <h3>2 · Assumptions <span class="sc-hint">${conditions.length} / ${cat.max_conditions}</span></h3>
  <div id="scenario-assumptions">${conditions.map((c,i)=>{const f=fixtureMap.get(c.fixture);return `<div class="scenario-assumption">${f?fixtureHtml(f):`<p class="err">Fixture unavailable: ${esc(c.fixture)}</p>`}<div class="row"><div><label for="scenario-outcome-${i}">Assumed result</label><select id="scenario-outcome-${i}"${running?' disabled':''}>${options([['home','Home win'],['draw','Draw'],['away','Away win'],['score','Exact score']],c.outcome)}</select></div>${c.outcome==='score'?`<div><label for="scenario-h-${i}">Home goals</label><input id="scenario-h-${i}" type="number" min="0" max="10" value="${esc(c.score?.[0]??'')}"${running?' disabled':''}></div><div><label for="scenario-a-${i}">Away goals</label><input id="scenario-a-${i}" type="number" min="0" max="10" value="${esc(c.score?.[1]??'')}"${running?' disabled':''}></div>`:''}<span class="sc-pill" title="Assumed result">${esc(outcomeText(c,f))}</span><button id="scenario-remove-${i}" class="ghost sc-remove" aria-label="Remove assumption ${i+1}"${running?' disabled':''}>✕ Remove</button></div></div>`;}).join('')||'<p class="note">No assumptions · an unchanged baseline is a useful reference check.</p>'}</div>
  <h3>3 · Run</h3>
  <div class="row scenario-controls"><div><label for="scenario-worlds">World budget</label><select id="scenario-worlds"${running?' disabled':''}>${options([...new Set([2000,5000,10000,Number(worlds)])].sort((a,b)=>a-b).map(n=>[String(n),n.toLocaleString()]),String(worlds))}</select></div><button id="scenario-run"${running?' disabled':''}>Run experiment</button><button id="scenario-cancel" class="ghost"${running?'':' hidden'}${!job?' disabled':''}>Cancel experiment</button></div><details><summary>Experiment options & method</summary><div class="row"><div><label for="scenario-seed">Random seed</label><input id="scenario-seed" type="number" min="0" max="2147483647" value="${esc(seed)}"${running?' disabled':''}></div></div><p class="note"><b>Complete seasons</b> · retain only seasons matching all assumptions · future fixed league fixtures only · cups and European qualification continue normally · no forecast is published. Baseline uses all proposal worlds; scenario uses matching worlds. At least ${cat.minimum_accepted||100} matches are required. Rare combinations may need fewer assumptions or a larger budget.</p><p class="note"><b>Sampling uncertainty</b> · paired Monte Carlo SE measures simulation noise in the change, not uncertainty in the football model. Small accepted samples give coarse estimates; a displayed zero does not rule out a rare event.</p><p class="note">Snapshot ${esc(cat.source.date)} · results through ${esc(cat.as_of)} · current retained inputs · saved views retain definitions; completed jobs expire on server restart.</p></details><div id="scenario-progress" role="status" aria-live="polite"></div></div><div id="scenario-results"></div>`;
  function fixtures(){
   const comp=q('#scenario-league').value,term=ctx.normaliseSearch(q('#scenario-search').value),free=cat.fixtures.filter(f=>f.competition===comp&&!conditions.some(c=>c.fixture===f.id)).sort(kick),all=free.filter(f=>ctx.normaliseSearch(f.home+' '+f.away).includes(term)),rows=all.slice(0,80),full=conditions.length>=cat.max_conditions;
   q('#scenario-fixture').innerHTML=options(rows.map(f=>[f.id,ctx.fixtureLabel(f)]),'');q('#scenario-add').disabled=running||full||!rows.length;
   q('#scenario-fixture-count').textContent=`${all.length} available fixtures${all.length>80?' · showing first 80; search to narrow':''} · ${conditions.length} / ${cat.max_conditions} assumptions`;
   q('#scenario-candidates').innerHTML=all.slice(0,6).map(f=>`<li class="sc-cand">${fixtureHtml(f)}<span class="sc-res" role="group" aria-label="Assume a result for ${esc(f.home)} v ${esc(f.away)}">${[['home','Home win'],['draw','Draw'],['away','Away win']].map(([o,t])=>`<button type="button" class="sc-chip" data-sc-key="cand:${f.id}:${o}" data-sc-fixture="${f.id}" data-sc-outcome="${o}" aria-label="Assume ${t}: ${esc(f.home)} v ${esc(f.away)}"${running||full?' disabled':''}>${t}</button>`).join('')}</span></li>`).join('')||`<li class="note">No matching fixtures.</li>`;
   // quick fills: the next round, a single club's next matches, the clash of the top two
   const upcoming=cat.fixtures.filter(f=>f.competition===comp).sort(kick),groups=[];
   if(upcoming.length){const round=upcoming[0].round,list=round==null?upcoming.slice(0,cat.max_conditions):upcoming.filter(f=>f.round===round),use=list.slice(0,cat.max_conditions);
    groups.push(['Next round'+(round!=null?` (round ${round}${list.length>use.length?`, first ${use.length} of ${list.length}`:`, ${list.length} fixtures`})`:''),[['home','All home wins'],['draw','All draws'],['away','All away wins']].map(([o,t])=>`<button type="button" class="sc-chip" data-sc-key="qf:round:${o}" data-sc-quick="round:${o}"${running?' disabled':''}>${t}</button>`).join('')]);}
   const clubs=term?[...new Set(upcoming.flatMap(f=>[f.home,f.away]).filter(t=>ctx.normaliseSearch(t).includes(term)))]:[];
   if(clubs.length===1){const club=clubs[0],n=upcoming.filter(f=>f.home===club||f.away===club).length;groups.push([club,[['win1','Win next'],['win3','Win next 3'],['draw1','Draw next'],['lose1','Lose next']].filter(([k])=>k!=='win3'||n>1).map(([k,t])=>`<button type="button" class="sc-chip" data-sc-key="qf:club:${k}" data-sc-quick="club:${k}" data-sc-club="${esc(club)}"${running?' disabled':''}>${t}</button>`).join('')]);}
   const block=ctx.block&&ctx.block.competition===comp?ctx.block:null;
   if(block){const top=[...block.teams].sort((a,b)=>a.mean_pos-b.mean_pos).slice(0,2).map(t=>t.team),clash=upcoming.find(f=>top.includes(f.home)&&top.includes(f.away)&&f.home!==f.away);
    if(clash)groups.push([`Top clash · ${clash.home} v ${clash.away}`,[['home',`${clash.home} win`],['draw','Draw'],['away',`${clash.away} win`]].map(([o,t])=>`<button type="button" class="sc-chip" data-sc-key="qf:clash:${o}" data-sc-quick="clash:${o}" data-sc-fixture="${clash.id}"${running?' disabled':''}>${esc(t)}</button>`).join('')]);}
   q('#scenario-quick').innerHTML=groups.map(([label,body])=>`<div class="sc-group" role="group" aria-label="${esc(label)} quick fill"><span class="sc-gl">${esc(label)}</span>${body}</div>`).join('')+(conditions.length?`<div class="sc-group"><button type="button" class="ghost sc-clear" data-sc-key="qf:clear" data-sc-quick="clear"${running?' disabled':''}>Clear assumptions</button></div>`:'');
   q('#scenario-quick-note').textContent=notice;
   const apply=list=>{if(running)return;merge(list);change();};
   q('#scenario-candidates').onclick=e=>{const b=e.target.closest('[data-sc-fixture]');if(b)apply([{fixture:b.dataset.scFixture,outcome:b.dataset.scOutcome}]);};
   q('#scenario-quick').onclick=e=>{const b=e.target.closest('[data-sc-quick]');if(!b)return;const [kind,arg]=b.dataset.scQuick.split(':');
    if(kind==='clear'){conditions=[];notice='';return change();}
    if(kind==='clash')return apply([{fixture:b.dataset.scFixture,outcome:arg}]);
    if(kind==='round'){const round=upcoming[0].round,list=round==null?upcoming:upcoming.filter(f=>f.round===round);return apply(list.slice(0,cat.max_conditions).map(f=>({fixture:f.id,outcome:arg})));}
    if(kind==='club'){const club=b.dataset.scClub,mine=upcoming.filter(f=>f.home===club||f.away===club),pick=arg==='win3'?mine.slice(0,3):mine.slice(0,1),wins=arg.startsWith('win');
     return apply(pick.map(f=>({fixture:f.id,outcome:arg.startsWith('draw')?'draw':sideOf(f,club,wins)})));}};
  }
  q('#scenario-league').onchange=fixtures;q('#scenario-search').oninput=fixtures;fixtures();
  const change=()=>{result=null;job='';persist();render();};
  q('#scenario-add').onclick=()=>{const id=q('#scenario-fixture').value;if(id&&!conditions.some(c=>c.fixture===id)){conditions.push({fixture:id,outcome:'home'});notice='';change();q('#scenario-outcome-'+(conditions.length-1))?.focus({preventScroll:true});}};
  conditions.forEach((c,i)=>{q('#scenario-outcome-'+i).onchange=e=>{c.outcome=e.target.value;if(c.outcome==='score')c.score=[1,0];else delete c.score;change();q('#scenario-outcome-'+i)?.focus({preventScroll:true});};q('#scenario-remove-'+i).onclick=()=>{conditions.splice(i,1);notice='';change();q(conditions.length?'#scenario-outcome-'+Math.min(i,conditions.length-1):'#scenario-add')?.focus({preventScroll:true});};if(c.outcome==='score')for(const [prefix,j]of[['h',0],['a',1]])q(`#scenario-${prefix}-${i}`).onchange=e=>{c.score[j]=e.target.value===''?null:Number(e.target.value);job='';result=null;persist();q('#scenario-results').innerHTML='';};});
  q('#scenario-worlds').onchange=e=>{worlds=Number(e.target.value);change();q('#scenario-worlds').focus({preventScroll:true});};q('#scenario-seed').onchange=e=>{seed=Number(e.target.value);job='';result=null;persist();q('#scenario-results').innerHTML='';};
  q('#scenario-run').onclick=async()=>{try{running=true;result=null;job='';jobLoaded=false;render();const data=await request('/api/scenario/run',{...current(),date:cat.source.date,revision:cat.source.projection_sha256,input_revision:cat.input_revision});job=data.job;persist();render();poll();}catch(e){running=false;render();error(e);}};
  q('#scenario-cancel').onclick=async()=>{try{await request('/api/scenario/cancel',{job});q('#scenario-cancel').disabled=true;}catch(e){error(e);}};
  results();const next=focusKey&&q(focusKey);if(next){next.focus({preventScroll:true});if(selection!=null&&next.type==='search')next.setSelectionRange(selection,selection);}
 }
 const fmt=(value,key,delta=false)=>{if(value==null)return'—';const probability=!['points','position'].includes(key),v=value*(probability?100:1);if(!delta)return fixed(v,probability?1:2)+(probability?'%':'');return signed(v,probability?1:2,probability?' pp':'');};
 const lowerBetter=key=>['position','relegation'].includes(key);
 // Change cell: heat by size relative to the largest change in the column; grey when inside sampling noise.
 const change=(delta,se,key,scale)=>{const digits=['points','position'].includes(key)?2:1,t=tone(delta*(digits===1?100:1),lowerBetter(key),digits),noise=se>0&&Math.abs(delta)<2*se;
  return`<td><span class="sc-chg ${toneClass(t)}${noise&&t?' sc-noise':''}" style="--r:${scale?Math.min(1,Math.abs(delta)/scale).toFixed(2):0}"${noise&&t?' title="Within Monte Carlo noise (under 2 standard errors)"':''}>${arrow(delta*(digits===1?100:1),digits)}${fmt(delta,key,true)}</span></td>`;};
 const mini=(v,key)=>['points','position'].includes(key)?'':`<span class="sc-mini" aria-hidden="true"><i style="width:${clamp(v,0,1)*100}%"></i></span>`;
 function results(){const el=q('#scenario-results');if(!el||!result)return;const r=result,probability=!['points','position'].includes(metric);
  const tiles=`<div class="sc-tiles" role="group" aria-label="Experiment sample"><div class="sc-tile"><span class="sc-k">Matching seasons</span><b class="sc-v">${r.accepted.toLocaleString()}</b><span class="sc-s">of ${r.proposals.toLocaleString()} proposed</span></div><div class="sc-tile"><span class="sc-k">Combination chance</span><b class="sc-v">${(r.acceptance*100).toFixed(1)}%</b><span class="sc-s">± ${(r.acceptance_se*100).toFixed(1)} pp MC SE</span></div><div class="sc-tile"><span class="sc-k">Effective sample</span><b class="sc-v">${r.effective_sample_size.toLocaleString()}</b><span class="sc-s">${r.effective_sample_size===r.accepted?'matching seasons weigh equally':'after weighting'}</span></div>`;
  let body='';
  if(r.usable){
   const rows=[...r.teams],d=t=>t.delta[metric],by={order:null,up:(a,b)=>d(b)-d(a),down:(a,b)=>d(a)-d(b),abs:(a,b)=>Math.abs(d(b))-Math.abs(d(a)),scenario:(a,b)=>lowerBetter(metric)?a.scenario[metric]-b.scenario[metric]:b.scenario[metric]-a.scenario[metric]}[sortBy];
   if(by)rows.sort((a,b)=>by(a,b)||(a.team<b.team?-1:1));
   const scale=Math.max(1e-9,...r.teams.map(t=>Math.abs(d(t)))),big=r.teams.reduce((m,t)=>Math.abs(d(t))>Math.abs(d(m))?t:m,r.teams[0]);
   const bigTone=tone(d(big)*(probability?100:1),lowerBetter(metric),probability?1:2);
   body=`${tiles}<div class="sc-tile"><span class="sc-k">Largest ${esc(metrics.find(m=>m[0]===metric)[1].toLowerCase())} change</span><b class="sc-v sc-vclub">${teamHtml(ctx,big.team)}</b><span class="sc-s ${toneClass(bigTone)}">${arrow(d(big)*(probability?100:1),probability?1:2)}${fmt(d(big),metric,true)}</span></div></div>
   ${r.accepted<400?`<p class="note sc-warn" role="note"><b>Small sample</b> · only ${r.accepted.toLocaleString()} matching seasons, so estimates are coarse and a displayed zero does not rule out a rare event. A larger budget or fewer assumptions steadies them.</p>`:''}
   <div class="row table-controls"><div><label for="scenario-metric">Compare</label><select id="scenario-metric">${options(metrics,metric)}</select></div><div><label for="scenario-sort">Order by</label><select id="scenario-sort">${options([['order','Forecast order'],['abs','Largest change'],['up','Biggest increase'],['down','Biggest decrease'],['scenario','Best scenario value']],sortBy)}</select></div></div><div class="scroll" tabindex="0" role="region" aria-label="Scenario comparison table"><table class="sc-table"><thead><tr><th class="team">Team</th><th>Baseline</th><th>Scenario</th><th>Change</th><th title="Paired Monte Carlo standard error of the change">MC SE</th></tr></thead><tbody>${rows.map(t=>`<tr><td class="team">${teamHtml(ctx,t.team)}</td><td>${mini(t.baseline[metric],metric)}${fmt(t.baseline[metric],metric)}</td><td>${mini(t.scenario[metric],metric)}${fmt(t.scenario[metric],metric)}</td>${change(d(t),t.paired_se[metric],metric,scale)}<td>${fmt(t.paired_se[metric],metric).replace('%',' pp')}</td></tr>`).join('')}</tbody></table></div><p class="note"><b>Change</b> · scenario minus baseline · green better, red worse, grey within sampling noise · lower position is better · MC SE uses paired worlds</p><details class="sc-detail"${detailOpen?' open':''}><summary>Finish distributions & rivals</summary><div><label for="scenario-club">Club</label><select id="scenario-club">${options(r.teams.map(t=>[t.team,t.team]),detailClub||r.teams[0].team)}</select></div><div id="scenario-club-detail"></div></details>`;
  }else body=`${tiles}</div><p role="status" class="zbad">${esc(r.refusal)}</p>`;
  el.innerHTML=`<div class="panel sc-panel"><h2>Experiment comparison</h2><p class="note">Fresh paired baseline · results through ${esc(cat.as_of)} · ${esc(ctx.label(ctx.competition))} · probabilities use their own population</p>${body}</div>`;
  if(!r.usable)return;
  q('#scenario-metric').onchange=e=>{metric=e.target.value;results();q('#scenario-metric').focus({preventScroll:true});};
  q('#scenario-sort').onchange=e=>{sortBy=e.target.value;results();q('#scenario-sort').focus({preventScroll:true});};
  q('.sc-detail').ontoggle=e=>{detailOpen=e.target.open;};
  function detail(){const t=r.teams.find(t=>t.team===q('#scenario-club').value),quant=(counts,p)=>{const total=counts.reduce((a,b)=>a+b,0);let n=0;return counts.findIndex(v=>(n+=v)>=p*total);},ranges=key=>['baseline','scenario'].map(pop=>{const counts=t[key][pop];return[.1,.5,.9].map(p=>quant(counts,p)+(key==='position'?1:0)).join(' / ');});detailClub=t.team;
   const rivals=r.rivals,i=rivals.teams.indexOf(t.team),prob=counts=>{const total=counts.reduce((a,b)=>a+b,0)||1;return counts.map(v=>v/total);},base=prob(t.position.baseline),scen=prob(t.position.scenario),span=Math.max(1e-9,...rivals.teams.map((_,j)=>j===i?0:Math.abs(rivals.scenario[i][j]-rivals.baseline[i][j])));
   q('#scenario-club-detail').innerHTML=`${chartHtml({base,scen,ucl:zones.ucl,relegated:zones.relegated,label:t.team,esc})}<p class="note"><b>10th / median / 90th percentile</b> · points ${ranges('points').join(' → ')} · position ${ranges('position').join(' → ')} · baseline → scenario</p><div class="scroll" tabindex="0" role="region" aria-label="Rival comparison"><table class="sc-table"><thead><tr><th>Finish above</th><th>Baseline</th><th>Scenario</th><th>Change</th><th>MC SE</th></tr></thead><tbody>${rivals.teams.map((team,j)=>i===j?'':`<tr><td>${esc(team)}</td><td>${fmt(rivals.baseline[i][j],'title')}</td><td>${fmt(rivals.scenario[i][j],'title')}</td>${change(rivals.scenario[i][j]-rivals.baseline[i][j],rivals.paired_se[i][j],'title',span)}<td>${fmt(rivals.paired_se[i][j],'title').replace('%',' pp')}</td></tr>`).join('')}</tbody></table></div>`;wireChart(q('#scenario-club-detail'),{base,scen});}
  q('#scenario-club').onchange=detail;detail();
 }
 let detailClub='';
 async function poll(){if(disposed||!root.isConnected)return;try{const state=await request('/api/scenario/job?'+new URLSearchParams({id:job}));if(disposed||!root.isConnected)return;
  if(state.definition.competition!==ctx.competition||state.definition.date!==ctx.source.date||state.definition.revision!==ctx.source.projection_sha256){job='';persist();throw Error('This experiment belongs to a different competition or snapshot. Run a new experiment for this view.');}
  if(state.definition.input_revision!==cat.input_revision){job='';persist();throw Error('Retained inputs changed since this experiment. Run a new experiment.');}
  if(!jobLoaded){conditions=state.definition.conditions.map(c=>({...c, ...(c.score?{score:[...c.score]}:{})}));worlds=state.definition.worlds;seed=state.definition.seed;jobLoaded=true;persist();render();}
  const was=running;running=state.status==='running';if(was!==running)render();
  const percent=Math.floor(100*state.done/state.total);q('#scenario-progress').innerHTML=`<p>${esc(state.stage)} · ${percent}% · ${state.done.toLocaleString()} / ${state.total.toLocaleString()} worlds · ${state.accepted.toLocaleString()} matching · ${state.elapsed}s</p><progress aria-label="Experiment progress" value="${state.done}" max="${state.total}"></progress>`;
  if(running)timer=setTimeout(poll,750);else if(state.status==='done'){result=state.result;results();}else if(state.status==='error')error(Error(state.error));else if(state.status==='cancelled')q('#scenario-progress').textContent='Experiment cancelled. No result published.';
 }catch(e){running=false;render();error(e);}}
 render();persist();if(job){running=true;render();poll();}
 return()=>{disposed=true;clearTimeout(timer);};
}

export async function mount(host,ctx){
 host.innerHTML='<div class="sc-lab"><div id="deduction-host"></div><div id="sim-host"></div></div>';
 mountAdjustments(host.querySelector('#deduction-host'),ctx);
 if(!ctx.offline)return mountExperiments(host.querySelector('#sim-host'),ctx);
}
