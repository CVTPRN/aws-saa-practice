// Needs a disposable PostgreSQL: TEST_DATABASE_URL=postgresql://postgres:x@127.0.0.1:55432/postgres npm test
import {test,before,after,beforeEach} from 'node:test';import assert from 'node:assert/strict';import {once} from 'node:events';
import pg from 'pg';import {createStore} from '../server/store.mjs';import {createApp} from '../server/http.mjs';import {score,questionIssue} from '../web/core.mjs';
const url=process.env.TEST_DATABASE_URL,opts={skip:!url&&'TEST_DATABASE_URL is not set'};
const fixture=()=>Array.from({length:40},(_,i)=>({id:'q'+i,question:`Question ${i} (Choose two.)`,options:['Alpha','Beta','Gamma'],correct:[0,2],issue:'',active:true,explanation:'',rawKey:'',sourceLine:null}));
let admin,pool,store;const name='saa_test_'+process.pid;
before(async()=>{if(!url)return;admin=new pg.Pool({connectionString:url});await admin.query(`CREATE DATABASE ${name}`);const u=new URL(url);u.pathname='/'+name;pool=new pg.Pool({connectionString:u.href});store=createStore(pool);});
after(async()=>{if(!url)return;await pool.end();await admin.query(`DROP DATABASE ${name}`);await admin.end();});
beforeEach(async()=>{if(!url)return;await pool.query('DROP TABLE IF EXISTS questions,attempts,meta');await store.init(fixture());});
const find=async id=>(await store.attempts()).find(a=>a.id===id);
test('concurrent devices receive the same daily attempt; next day gets another',opts,async()=>{
 const now=new Date('2026-11-10T10:00:00Z');const [a,b,c]=await Promise.all([1,2,3].map(()=>store.start('daily',null,now)));assert.equal(a.id,b.id);assert.equal(b.id,c.id);
 assert.notEqual((await store.start('daily',null,new Date('2026-11-11T10:00:00Z'))).id,a.id);assert.equal((await store.attempts()).length,2);
});
test('concurrent identical submissions consume only one answer',opts,async()=>{
 const a=await store.start('free');await Promise.all([store.answer(a.id,0,[0,2]),store.answer(a.id,0,[0,2])]);assert.equal((await find(a.id)).answers.length,1);
});
test('restart keeps progress and edited questions; seed never overwrites',opts,async()=>{
 const a=await store.start('daily');await store.answer(a.id,0,[0,2]);await store.saveQuestion({...fixture()[0],question:'My edited question (Choose two.)',active:false});
 await store.init(fixture());const q=(await store.questions()).find(q=>q.id==='q0');assert.equal(q.question,'My edited question (Choose two.)');assert.equal(q.active,false);assert.equal((await find(a.id)).answers.length,1);
});
test('daily survives a bank with too few active questions; duplicate text is refused',opts,async()=>{
 const a=await store.start('daily');await assert.rejects(async()=>store.saveQuestion({...fixture()[0],question:fixture()[1].question}));
 for(const q of fixture())await store.saveQuestion({...q,active:false});assert.equal((await store.start('daily')).id,a.id);await assert.rejects(()=>store.start('free'));
});
test('backup round-trips and an invalid restore leaves the records intact',opts,async()=>{
 for(const q of fixture())await store.saveQuestion({...q,question:'Amazon EC2 '+q.question});
 let a=await store.start('topic','compute');for(let i=0;i<30;i++)a=await store.answer(a.id,i,[0,2]);const old=await store.backup();
 await store.start('free');await store.restore(JSON.parse(JSON.stringify(old)));const now=await store.backup();assert.deepEqual(now.attempts,old.attempts);assert.deepEqual(now.questions,old.questions);assert.equal(score(now.attempts[0]),30);assert.equal(now.attempts[0].topicId,'compute');
 const bad=structuredClone(old);bad.attempts[0].answers[0]=[77,88];assert.throws(()=>store.restore(bad));assert.deepEqual((await store.backup()).attempts,old.attempts);
});
test('imports skip duplicates and keep invalid new questions inactive',opts,async()=>{
 const q={...fixture()[0],id:'new',question:'A new question (Choose three.)'};q.issue=questionIssue(q);
 assert.deepEqual(await store.importQuestions([fixture()[0],q]),{added:1,skipped:1,review:1});assert.equal((await store.questions()).find(q=>q.id==='new').active,false);
});
test('HTTP: static files, caching, validation errors and cross-site protection',async()=>{
 const app=createApp({root:'web',ping:async()=>{throw Object.assign(Error('secret host'),{code:'ECONNREFUSED'});},maxBody:100,routes:{'GET /api/x':()=>['x'.repeat(2000)],'POST /api/x':()=>{throw Error('Hibás adat');}}});
 app.listen(0);await once(app,'listening');const base=`http://127.0.0.1:${app.address().port}`,json={'Content-Type':'application/json'};
 try{
  const first=await fetch(base+'/api/x');assert.equal(first.headers.get('content-encoding'),'gzip');assert.equal((await first.json())[0].length,2000);
  assert.equal((await fetch(base+'/api/x',{headers:{'If-None-Match':first.headers.get('etag')}})).status,304);
  assert.match((await fetch(base+'/core.mjs')).headers.get('content-type'),/javascript/);assert.equal((await fetch(base+'/%2e%2e%2fpackage.json')).status,403);assert.equal((await fetch(base+'/nope')).status,404);
  const bad=await fetch(base+'/api/x',{method:'POST',headers:json,body:'{}'});assert.equal(bad.status,400);assert.equal((await bad.json()).error,'Hibás adat');
  assert.equal((await fetch(base+'/api/x',{method:'POST',body:'{}'})).status,415);assert.equal((await fetch(base+'/api/x',{method:'POST',headers:{...json,'Sec-Fetch-Site':'cross-site'},body:'{}'})).status,403);
  assert.equal((await fetch(base+'/api/x',{method:'POST',headers:json,body:JSON.stringify('x'.repeat(200))})).status,413);
  const down=await fetch(base+'/readyz');assert.equal(down.status,500);assert.doesNotMatch(await down.text(),/secret/);assert.equal((await fetch(base+'/healthz')).status,200);
 }finally{app.closeAllConnections();app.close();}
});
