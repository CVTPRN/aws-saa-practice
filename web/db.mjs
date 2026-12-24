// Browser side of the storage: every operation is a request to the server, which keeps the data in PostgreSQL.
async function api(path,body){
  let response;
  try{response=await fetch('/api/'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}
  catch{throw Error('A szerver nem érhető el, a művelet nem lett elmentve. Ellenőrizd a kapcsolatot, majd frissítsd az oldalt.');}
  const value=await response.json().catch(()=>null);
  if(!response.ok||value===null)throw Error(value?.error||'A művelet nem sikerült. Frissítsd az oldalt, és próbáld újra.');
  return value;
}
export const questions=()=>api('questions');
export const attempts=()=>api('attempts');
export const lastExport=async()=>(await api('last-export')).value;
export const markExport=()=>api('last-export',{});
export const start=(mode,topicId=null)=>api('start',{mode,topicId});
export const answer=(id,index,selected)=>api('answer',{id,index,selected});
export const saveQuestion=q=>api('question',q);
export const importQuestions=rows=>api('import',rows);
export const backup=()=>api('backup');
export const restore=data=>api('restore',data);
