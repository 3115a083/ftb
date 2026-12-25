// Isolated helper. Only the preconfigured Compose service can be started or stopped.
import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {pathToFileURL} from 'node:url';
export function engine(path,method='GET'){
 return new Promise((resolve,reject)=>{
  const req=http.request({socketPath:'/var/run/docker.sock',path,method,timeout:35000},res=>{
   let text='';
   res.on('data',chunk=>{text+=chunk;if(text.length>524288)req.destroy(Error('limit'))});
   res.on('end',()=>{
    try{
     if(![200,204,304].includes(res.statusCode))throw Error('engine');
     resolve(text?JSON.parse(text):null);
    }catch(e){reject(e)}
   });
   res.on('error',reject);
  });
  req.on('timeout',()=>req.destroy(Error('timeout')));req.on('error',reject);req.end();
 });
}
export async function control(project,action,call=engine){
 if(!/^[a-z0-9][a-z0-9_-]*$/.test(project)||!['status','start','stop'].includes(action))throw Error();
 const labels=['com.docker.compose.project='+project,'com.docker.compose.service=turnier','eu.beifang.ftb.control=turnier'];
 const matches=await call('/containers/json?all=1&filters='+encodeURIComponent(JSON.stringify({label:labels})));
 const target=matches[0];
 if(matches.length!==1||!/^[a-f0-9]{64}$/.test(target.Id)||!labels.every(l=>{const [key,value]=l.split('=');return target.Labels[key]===value}))throw Error();
 if(action==='status')return target.State;
 if(action==='start'&&target.State!=='running'||action==='stop'&&target.State==='running')
  await call('/containers/'+target.Id+'/'+action+(action==='stop'?'?t=25':''),'POST');
 return action==='start'?'started':'stopped';
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const {CONTROL_SECRET,CONTROL_PROJECT}=process.env;
 if(!CONTROL_PROJECT||!CONTROL_SECRET||CONTROL_SECRET.length<32)throw Error('Control configuration missing');
 const expected=Buffer.from('Bearer '+CONTROL_SECRET);
 let busy=false;
 http.createServer({maxHeaderSize:2048},async(req,res)=>{
  const auth=Buffer.from(req.headers.authorization||'');
  if(req.method!=='POST'||!/^\/(status|start|stop)$/.test(req.url)||expected.length!==auth.length||!timingSafeEqual(auth,expected))return res.writeHead(403).end();
  if(busy)return res.writeHead(409).end();
  busy=true;
  try{res.end(await control(CONTROL_PROJECT,req.url.slice(1)))}
  catch{res.writeHead(503).end()}
  finally{busy=false}
 }).listen(8080);
}
