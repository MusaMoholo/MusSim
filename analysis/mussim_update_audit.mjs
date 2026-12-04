// Update-import acceptance without a browser: the real importer (scripts/webapp/pwa-storage.mjs)
// on an in-memory IndexedDB. Optional dependency, never installed in the repo:
//   MUSSIM_FAKE_IDB=/path/to/node_modules/fake-indexeddb/auto/index.js \
//     node analysis/mussim_update_audit.mjs [MusSim.mussim.gz MusSim-update.mussim.gz]
// With two files (a base and the update beside it) it also imports that real pair.
import {openAsBlob} from 'node:fs';
await import(process.env.MUSSIM_FAKE_IDB||'fake-indexeddb/auto');
const m=await import('../scripts/webapp/pwa-storage.mjs');
let checks=0;const assert=(ok,message)=>{checks++;if(!ok)throw Error('FAILED: '+message);};
const refuses=async(promise,words,message)=>{let error=null;try{await promise;}catch(e){error=e;}assert(error&&words.every(w=>error.message.includes(w)),message+' (got: '+(error?.message??'no error')+')');};

const digest=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),v=>v.toString(16).padStart(2,'0')).join('');
const record=async(key,value)=>{const body=JSON.stringify(value);return {key,body,status:200,type:'application/json',sha256:await digest(body)};};
const file=async lines=>new Response(new Blob([lines.map(v=>JSON.stringify(v)).join('\n')+'\n']).stream().pipeThrough(new CompressionStream('gzip'))).blob();
const reset=async()=>{await new Promise((resolve,reject)=>{const r=indexedDB.deleteDatabase(m.DB_NAME);r.onsuccess=resolve;r.onerror=()=>reject(r.error);r.onblocked=resolve;});};

const dates=['2026-10-01','2026-10-02','2026-10-03'];
// Records of a pretend export: global ones plus a snapshot and a matches record for each date.
const rows=async(days,tag='a',extra={})=>{
 const out=[await record('/api/meta',{snapshots:days.map(date=>({date})),tag}),await record('/api/badges',{}),await record('/material/index',days.map(date=>({date})))];
 for(const d of days){out.push(await record('/api/snapshot?date='+d,{d,tag:extra[d]??'a'}),await record('/api/matches?date='+d,{d,m:1}));}
 return out;
};
const full=async(created,days,tag,extra)=>{const body=await rows(days,tag,extra);return {created,body,blob:await file([{format:'mussim',version:3,schema:1,kind:'full',created,latest:days.at(-1),snapshots:days},...body,{end:true,records:body.length,total:body.length}])};};
const update=async({base,created,days,changed,removed=[],total,tag='b',extra={}})=>{
 const all=await rows(days,tag,extra),body=all.filter(r=>changed.includes(r.key));
 return {body,blob:await file([{format:'mussim',version:3,schema:1,kind:'update',base,created,latest:days.at(-1),snapshots:days,removed},...body,{end:true,records:body.length,total:total??all.length}])};
};
const text=async key=>JSON.parse((await m.stored(key)).body);
const active=()=>m.read('meta','active');

// 1. A full base, then an update with a new date: unchanged records are kept, changed ones replaced.
await reset();
const base=await full('2026-10-03T10:00:00+00:00',dates,'a');
const first=await m.importBundle(base.blob);
assert(first.count===base.body.length&&first.added===base.body.length,'base imports completely');
const days4=[...dates,'2026-10-04'];
const u1=await update({base:base.created,created:'2026-10-04T10:00:00+00:00',days:days4,
 changed:['/api/meta','/material/index','/api/snapshot?date=2026-10-03','/api/snapshot?date=2026-10-04','/api/matches?date=2026-10-04'],extra:{'2026-10-03':'b'}});
const progress=[];
const r1=await m.importBundle(u1.blob,p=>progress.push(p));
assert(r1.kind==='update'&&r1.latest==='2026-10-04'&&r1.base===base.created,'update result names its base and latest date');
assert(r1.count===base.body.length+2,'update total = base + the two new records');
assert((await text('/api/snapshot?date=2026-10-03')).tag==='b','a changed record is replaced');
assert((await text('/api/snapshot?date=2026-10-01')).tag==='a'&&(await text('/api/matches?date=2026-10-02')).m===1,'unchanged records are carried over exactly');
assert((await text('/api/snapshot?date=2026-10-04')).d==='2026-10-04','a new date is present');
assert((await text('/api/meta')).snapshots.length===4,'the catalogue lists the new date');
const keeping=progress.filter(p=>p.phase==='keeping');
assert(keeping.length>0&&keeping.at(-1).done===keeping.at(-1).all&&keeping.at(-1).all===base.body.length-3,'carry-over reports progress to completion');

// 2. Re-importing the same update changes nothing; a newer cumulative update (a superset) applies.
const again=await m.importBundle(u1.blob);
assert(again.count===r1.count&&again.added===0&&again.savedBytes===0,'the same update again adds nothing');
const u2=await update({base:base.created,created:'2026-10-05T10:00:00+00:00',days:[...days4,'2026-10-05'],tag:'c',
 changed:['/api/meta','/material/index','/api/snapshot?date=2026-10-03','/api/snapshot?date=2026-10-04','/api/matches?date=2026-10-04','/api/snapshot?date=2026-10-05','/api/matches?date=2026-10-05'],extra:{'2026-10-03':'b'}});
const r2=await m.importBundle(u2.blob);
assert(r2.latest==='2026-10-05'&&r2.count===base.body.length+4&&(await text('/api/snapshot?date=2026-10-05')).d==='2026-10-05','a cumulative update applies over the previous update');
assert((await text('/api/meta')).tag==='c','the newest catalogue wins');

// 3. Refusals leave the saved data exactly as it was.
const saved=await active();
await refuses(m.importBundle(u1.blob),['older'],'an older update is refused');
assert(await active()===saved,'a refused older update leaves the active data alone');
const foreign=await update({base:'2026-01-01T00:00:00+00:00',created:'2026-10-06T10:00:00+00:00',days:days4,changed:['/api/meta']});
await refuses(m.importBundle(foreign.blob),['different data file','MusSim.mussim.gz'],'an update for another base is refused');
const short=await update({base:base.created,created:'2026-10-06T10:00:00+00:00',days:days4,changed:['/api/meta'],total:base.body.length+99});
await refuses(m.importBundle(short.blob),['does not match'],'a wrong total is refused');
assert(await active()===saved&&(await text('/api/meta')).tag==='c','refusals roll back completely');
await reset();
await refuses(m.importBundle(u1.blob),['different data file'],'an update on an empty device is refused');
assert(await active()===undefined,'nothing was saved by the refused update');

// 4. Dropped dates: an update's `removed` list drops their records and the catalogue shrinks.
await m.importBundle(base.blob);
const pruned=await update({base:base.created,created:'2026-10-04T10:00:00+00:00',days:dates.slice(1),
 changed:['/api/meta','/material/index'],removed:['/api/snapshot?date=2026-10-01','/api/matches?date=2026-10-01'],total:base.body.length-2});
const r4=await m.importBundle(pruned.blob);
assert(r4.count===base.body.length-2&&r4.snapshots.join()===dates.slice(1).join(),'a pruned date leaves the catalogue');
assert(await m.read('records',(await active())+'|/api/snapshot?date=2026-10-01')===undefined,'removed records are gone');
assert((await text('/api/snapshot?date=2026-10-02')).d==='2026-10-02','records of kept dates remain');

// 5. A new full base replaces everything; an update for the earlier base then no longer applies.
const fresh=await full('2026-10-07T10:00:00+00:00',dates,'z');
const r5=await m.importBundle(fresh.blob);
assert(r5.base===fresh.created&&(await text('/api/meta')).tag==='z','a full import replaces the data');
await refuses(m.importBundle(u1.blob),['different data file'],'an update for the replaced base is refused');
const u3=await update({base:fresh.created,created:'2026-10-08T10:00:00+00:00',days:dates,changed:['/api/snapshot?date=2026-10-03'],extra:{'2026-10-03':'q'},total:fresh.body.length,tag:'z'});
assert((await m.importBundle(u3.blob)).count===fresh.body.length&&(await text('/api/snapshot?date=2026-10-03')).tag==='q','an update for the new base applies');

// 6. A bundle written before updates existed (version 2, no kind) is a valid base: its `created` names it.
await reset();
const old=await rows(dates,'old');
const oldHeader={format:'mussim',version:2,created:'2026-09-30T10:00:00+00:00',latest:dates.at(-1),snapshots:dates};
await m.importBundle(await file([oldHeader,...old,{end:true,records:old.length}]));
const u4=await update({base:oldHeader.created,created:'2026-10-04T10:00:00+00:00',days:days4,changed:['/api/meta','/material/index','/api/snapshot?date=2026-10-04','/api/matches?date=2026-10-04']});
const r6=await m.importBundle(u4.blob);
assert(r6.latest==='2026-10-04'&&(await text('/api/snapshot?date=2026-10-01')).tag==='a','an update applies over a version 2 base');

// 7. The real exporter's files, when given.
const [realBase,realUpdate]=process.argv.slice(2);
if(realBase&&realUpdate){
 await reset();
 const b=await m.importBundle(await openAsBlob(realBase)),u=await m.importBundle(await openAsBlob(realUpdate));
 assert(u.kind==='update'&&u.base===b.created&&u.latest>=b.latest,'the real update names the real base');
 const catalogue=JSON.parse((await m.stored('/api/meta')).body);
 assert(catalogue.snapshots.at(-1).date===u.latest,'the catalogue reaches the update\'s latest date');
 for(const day of u.snapshots.slice(-3))assert((await m.stored('/api/snapshot?date='+day)).status===200,'real snapshot readable: '+day);
 console.log(`real pair: base ${b.count.toLocaleString()} records, update ${u.count.toLocaleString()} total (${u.added} new content), latest ${u.latest}`);
}
console.log(`mussim update audit: ${checks} checks passed`);
process.exit(0);
