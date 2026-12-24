import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createApp,run} from './http.mjs';
import {createStore} from './store.mjs';
const root=fileURLToPath(new URL('../dist/',import.meta.url));
// Connection: PGHOST, PGUSER, PGDATABASE, PGPASSWORD.
const pool=new pg.Pool({max:5,connectionTimeoutMillis:5000}),store=createStore(pool);
export const routes=store=>({
  'GET /api/questions':()=>store.questions(),
  'GET /api/attempts':()=>store.attempts(),
  'GET /api/last-export':async()=>({value:(await store.lastExport())?.value??null}),
  'POST /api/last-export':async()=>{await store.markExport();},
  'POST /api/start':({body})=>store.start(body?.mode,body?.topicId??null),
  'POST /api/answer':({body})=>store.answer(body?.id,body?.index,body?.selected),
  'POST /api/question':async({body})=>{await store.saveQuestion(body);},
  'POST /api/import':({body})=>store.importQuestions(body),
  'GET /api/backup':()=>store.backup(),
  'POST /api/restore':async({body})=>{await store.restore(body);}
});
const seed=JSON.parse(await readFile(root+'questions.json','utf8')).questions;
await run({pool,init:()=>store.init(seed),app:createApp({root,routes:routes(store),ping:store.ping,maxBody:64*1024*1024})});
