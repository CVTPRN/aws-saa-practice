// PostgreSQL storage: the same operations the browser-only version had in IndexedDB.
import {makeAttempt,answerAttempt,validateBackup,normalizeQuestion,FORMAT,VERSION,questionIssue,dayKey} from '../web/core.mjs';
const SCHEMA=`
CREATE TABLE IF NOT EXISTS questions(id text PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS attempts(id text PRIMARY KEY, daily_key text UNIQUE, started_at timestamptz NOT NULL, completed_at timestamptz, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS meta(key text PRIMARY KEY, value jsonb NOT NULL);`;
export function createStore(pool){
  // One user, few writes: a single lock serializes them, so two tabs or devices can never race.
  async function tx(fn){
    const client=await pool.connect();let broken;
    try{
      await client.query('BEGIN');await client.query('SELECT pg_advisory_xact_lock(7001)');
      const result=await fn(client);await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK').catch(e=>{broken=e;});throw error;}finally{client.release(broken);}
  }
  const rows=async(c,table)=>(await c.query(`SELECT data FROM ${table} ORDER BY id COLLATE "C"`)).rows.map(r=>r.data);
  const setMeta=(c,key,value)=>c.query('INSERT INTO meta VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value',[key,JSON.stringify(value)]);
  const addQuestions=(c,list)=>c.query(`INSERT INTO questions SELECT q->>'id',q FROM jsonb_array_elements($1::jsonb) q`,[JSON.stringify(list)]);
  const addAttempts=(c,list)=>c.query(`INSERT INTO attempts SELECT a->>'id',a->>'dailyKey',(a->>'startedAt')::timestamptz,(a->>'completedAt')::timestamptz,a FROM jsonb_array_elements($1::jsonb) a`,[JSON.stringify(list)]);
  return {
    ping:()=>pool.query('SELECT 1'),
    // Seeds once; later deployments never overwrite edits.
    init:questions=>tx(async c=>{
      await c.query(SCHEMA);
      if((await c.query(`SELECT 1 FROM meta WHERE key='seeded'`)).rowCount)return;
      await addQuestions(c,questions);await setMeta(c,'seeded',true);
    }),
    questions:()=>rows(pool,'questions'),
    attempts:()=>rows(pool,'attempts'),
    async lastExport(){const r=await pool.query(`SELECT value FROM meta WHERE key='lastExport'`);return r.rowCount?{key:'lastExport',value:r.rows[0].value}:null;},
    markExport:(now=new Date())=>setMeta(pool,'lastExport',now.toISOString()),
    start:(mode,topicId=null,now=new Date())=>tx(async c=>{
      if(mode==='daily'){const r=await c.query('SELECT data FROM attempts WHERE daily_key=$1',[dayKey(now)]);if(r.rowCount)return r.rows[0].data;}
      const attempt=makeAttempt(await rows(c,'questions'),mode,now,topicId);await addAttempts(c,[attempt]);return attempt;
    }),
    answer:(id,index,selected,now=new Date())=>tx(async c=>{
      const r=await c.query('SELECT data FROM attempts WHERE id=$1',[String(id)]);if(!r.rowCount)throw Error('Ez a gyakorlás nem található.');
      const next=answerAttempt(r.rows[0].data,index,selected,now);
      await c.query('UPDATE attempts SET data=$2,completed_at=$3 WHERE id=$1',[next.id,JSON.stringify(next),next.completedAt]);return next;
    }),
    saveQuestion:q=>{
      const clean=normalizeQuestion(q),issue=questionIssue(clean);if(issue)throw Error(issue);
      return tx(async c=>{
        if((await c.query(`SELECT 1 FROM questions WHERE id<>$1 AND data->>'question'=$2`,[clean.id,clean.question])).rowCount)throw Error('Ez a kérdés már szerepel a kérdésbankban.');
        await c.query('INSERT INTO questions VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET data=excluded.data',[clean.id,JSON.stringify(clean)]);
      });
    },
    importQuestions:list=>{
      if(!Array.isArray(list)||list.length>10000)throw Error('Egyszerre legfeljebb 10 000 sor importálható.');
      const clean=list.map(q=>{const n=normalizeQuestion(q);if(n.issue&&typeof q.issue==='string'&&q.issue)n.issue=q.issue.slice(0,2000);return n;});
      return tx(async c=>{
        const existing=await rows(c,'questions'),texts=new Set(existing.map(q=>q.question)),ids=new Set(existing.map(q=>q.id)),fresh=[];let skipped=0;
        for(const q of clean){if(texts.has(q.question)||ids.has(q.id)){skipped++;continue;}fresh.push(q);texts.add(q.question);ids.add(q.id);}
        await addQuestions(c,fresh);return {added:fresh.length,skipped,review:fresh.filter(q=>q.issue).length};
      });
    },
    backup:()=>tx(async c=>({format:FORMAT,version:VERSION,exportedAt:new Date().toISOString(),questions:await rows(c,'questions'),attempts:await rows(c,'attempts')})),
    restore:input=>{
      const clean=validateBackup(input); // Validate the entire document before touching storage.
      return tx(async c=>{await c.query('DELETE FROM questions');await c.query('DELETE FROM attempts');await addQuestions(c,clean.questions);await addAttempts(c,clean.attempts);await setMeta(c,'lastRestore',new Date().toISOString());});
    }
  };
}
