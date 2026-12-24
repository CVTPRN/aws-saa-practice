// Small HTTP layer: static files + JSON API routes. No framework.
import {createServer} from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {gzip} from 'node:zlib';
import {promisify} from 'node:util';
const zip=promisify(gzip);
const TYPES={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml'};
const HEADERS={'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Cache-Control':'no-cache'};
export class HttpError extends Error{constructor(status,message,body){super(message);this.status=status;this.body=body;}}
async function send(req,res,status,type,data){
  let body=Buffer.from(data);const etag='"'+createHash('sha256').update(body).digest('base64url').slice(0,27)+'"';
  const headers={...HEADERS,'Content-Type':type,Vary:'Accept-Encoding'};
  if(status===200&&(req.method==='GET'||req.method==='HEAD')){
    headers.ETag=`W/${etag}`;
    if((req.headers['if-none-match']||'').includes(etag)){res.writeHead(304,headers);res.end();return;}
  }
  if(body.length>1024&&/\bgzip\b/.test(req.headers['accept-encoding']||'')){body=await zip(body);headers['Content-Encoding']='gzip';}
  headers['Content-Length']=body.length;res.writeHead(status,headers);res.end(req.method==='HEAD'?undefined:body);
}
const sendJSON=(req,res,status,value)=>send(req,res,status,TYPES['.json'],JSON.stringify(value));
async function readJSON(req,limit){
  // The app has no login of its own: a JSON content type forces a CORS preflight, so other websites cannot write here.
  if(!/^application\/json\b/i.test(req.headers['content-type']||''))throw new HttpError(415,'JSON required.');
  const site=req.headers['sec-fetch-site'];if(site&&site!=='same-origin'&&site!=='none')throw new HttpError(403,'Cross-site request refused.');
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>limit)throw new HttpError(413,'Request too large.');chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new HttpError(400,'Invalid JSON.');}
}
// routes: {'GET /api/x': async({body,url})=>value}. ping: checks the database for /readyz.
export function createApp({root,routes,ping,maxBody=1<<20}){
  root=resolve(root);
  return createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://local'),path=url.pathname;
      if(path==='/healthz')return await sendJSON(req,res,200,{ok:true});
      if(path==='/readyz'){await ping();return await sendJSON(req,res,200,{ok:true});}
      if(path.startsWith('/api/')){
        const handler=routes[`${req.method} ${path}`];if(!handler)throw new HttpError(404,'Not found.');
        const body=req.method==='GET'?undefined:await readJSON(req,maxBody);
        return await sendJSON(req,res,200,await handler({body,url})??{ok:true});
      }
      if(req.method!=='GET'&&req.method!=='HEAD')throw new HttpError(405,'Method not allowed.');
      let file;try{file=resolve(root,'.'+decodeURIComponent(path));}catch{throw new HttpError(400,'Bad path.');}
      if(file!==root&&!file.startsWith(root+sep))throw new HttpError(403,'Forbidden.');
      let data;try{if((await stat(file)).isDirectory())file=resolve(file,'index.html');data=await readFile(file);}catch{throw new HttpError(404,'Not found.');}
      await send(req,res,200,TYPES[extname(file)]||'application/octet-stream',data);
    }catch(error){
      // Plain Errors are validation messages meant for the user; anything with a code or a subclass is internal.
      const known=error instanceof HttpError,validation=!known&&error.constructor===Error&&!error.code;
      const status=known?error.status:validation?400:500;
      if(status===500)console.error(JSON.stringify({level:'error',method:req.method,path:req.url,code:error.code,error:error.message}));
      if(res.headersSent){res.destroy();return;}
      if(status===413)res.setHeader('Connection','close');
      await sendJSON(req,res,status,(known&&error.body)||{error:status===500?'Az adatbázis most nem érhető el. / The database is unavailable.':error.message});
    }
  });
}
export async function run({pool,init,app,port=Number(process.env.PORT||8080)}){
  pool.on('error',error=>console.error(JSON.stringify({level:'error',error:`idle connection: ${error.message}`})));
  for(let n=1;;n++){
    try{await init();break;}
    catch(error){console.error(JSON.stringify({level:'warn',error:`database not ready (${n}): ${error.message}`}));if(n>=30)process.exit(1);await new Promise(r=>setTimeout(r,2000));}
  }
  app.listen(port,()=>console.log(JSON.stringify({level:'info',msg:`listening on ${port}`})));
  process.on('SIGTERM',()=>{app.close(async()=>{await pool.end();process.exit(0);});app.closeIdleConnections();});
}
