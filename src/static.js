import http from 'node:http';
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {pathToFileURL} from 'node:url';
const types={html:'text/html; charset=utf-8',css:'text/css',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',ico:'image/x-icon',woff2:'font/woff2'};
const headers={'cache-control':'no-store','content-security-policy':"sandbox; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'",'x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
async function file(res,dir,name,status){
 const type=types[name.split('.').pop()];
 try{
  const handle=await open(dir+'/'+name,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let body;
  try{
   const stat=await handle.stat();
   if(!stat.isFile()||stat.size>8*1024*1024)throw Error('invalid asset');
   body=await handle.readFile();
  }finally{await handle.close()}
  res.writeHead(status,{...headers,'content-type':type}).end(body);
 }catch{
  if(name!=='404.html'&&name!=='index.html')return file(res,dir,'404.html',404);
  const title=name==='404.html'?'Aktuell findet kein Turnier statt':'Willkommen';
  res.writeHead(status,{...headers,'content-type':types.html}).end('<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>'+title+'</title><style>body{display:grid;place-items:center;min-height:90vh;font:1rem system-ui;text-align:center;color-scheme:light dark}</style><h1>'+title+'</h1></html>');
 }
}
export function homepage(dir){
 return http.createServer((req,res)=>{
  const path=req.url.split('?')[0];
  const name=path==='/'?'index.html':path.slice(1);
  if(!['GET','HEAD'].includes(req.method)||!/^\w[\w.-]{0,120}$/.test(name)||!Object.hasOwn(types,name.split('.').pop()))return file(res,dir,'404.html',404);
  return file(res,dir,name,name==='404.html'?404:200);
 });
}
function clean(headers){
 const out={...headers};
 for(const k of ['connection','keep-alive','upgrade','proxy-authorization','proxy-authenticate','transfer-encoding','trailer','te',...(headers.connection||'').toLowerCase().split(',').map(s=>s.trim())])delete out[k];
 return out;
}
export function tournament(dir,hostname='turnier',port=3000){
 return http.createServer((req,res)=>{
  if(!req.url.startsWith('/')||req.url.startsWith('//'))return res.writeHead(400).end();
  const fallback=()=>{
   if(res.headersSent||res.destroyed)return res.destroy();
   if(['GET','HEAD'].includes(req.method))return file(res,dir,'404.html',404);
   res.writeHead(503,headers).end();
  };
  const proxy=http.request({hostname,port,path:req.url,headers:clean(req.headers),method:req.method,timeout:45000,agent:false},response=>{
   if([502,503,504].includes(response.statusCode)){response.resume();return fallback()}
   res.writeHead(response.statusCode,clean(response.headers));
   response.on('error',()=>res.destroy());response.pipe(res);
  });
  proxy.on('timeout',()=>proxy.destroy());
  proxy.on('error',fallback);
  res.on('close',()=>proxy.destroy());req.pipe(proxy);
 });
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 homepage('/pages').listen(8080);
 tournament('/pages').listen(8081);
}
