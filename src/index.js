import {installMini} from './mini.js';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { migrate,db } from './db.js';
import { syncGames } from './operations.js';
import { startBot } from './bot.js';
import { installBotTransport } from './bot-transport.js';
import { installSiteAuth } from './site-auth.js';
import { installWebsite } from './web.js';
export const app=express();let runningBot=null;
app.disable('x-powered-by');app.set('trust proxy',process.env.TRUST_PROXY==='1'?1:false);
const secureHeaders=helmet({referrerPolicy:{policy:'strict-origin-when-cross-origin'}});
// LAN HTTP tests have no TLS endpoint. Keep the production CSP, but do not
// upgrade their same-origin assets to HTTPS or persist HSTS for the test host.
const testHeaders=helmet({referrerPolicy:{policy:'strict-origin-when-cross-origin'},strictTransportSecurity:false,contentSecurityPolicy:{directives:{upgradeInsecureRequests:null}}});
app.use((req,res,next)=>(process.env.ALLOW_HTTP_TEST==='1'?testHeaders:secureHeaders)(req,res,next));
app.get('/favicon.ico',async(req,res)=>{
 const logo=(await db.query('SELECT logo FROM settings WHERE id=1')).rows[0]?.logo;
 const image=/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(logo||'');
 if(!image)return res.status(204).end();
 res.set('Cache-Control','no-cache').type(image[1]).send(Buffer.from(image[2],'base64'));
});
app.get('/readyz',async(req,res)=>{try{await db.query('SELECT id FROM event_control WHERE id=1');res.send('ok');}catch{res.sendStatus(503);}});
app.get('/healthz',(req,res)=>res.send('ok'));
app.use('/assets',express.static(fileURLToPath(new URL('../public/',import.meta.url)),{maxAge:'1h',etag:true}));
if(process.env.MINI_APP_NAME)app.post('/app/api',rateLimit({windowMs:60000,limit:300}),express.json({limit:'2700kb'}));
app.use(express.urlencoded({extended:false,limit:'4kb'}));app.use(express.json({limit:'256kb'}));
// Authenticated service-to-service transport is not gated by a visitor's website login.
app.use('/internal',(req,res,next)=>runningBot?next():res.sendStatus(503));
installBotTransport(app,{onMessage:m=>runningBot?.controller.onMessage(m),onCallback:q=>runningBot?.controller.onCallback(q)});
app.use('/internal',(req,res)=>res.sendStatus(404));
app.use(rateLimit({windowMs:60000,limit:180,standardHeaders:'draft-7',legacyHeaders:false}));
if(process.env.MINI_APP_NAME)installMini(app,()=>runningBot);
installSiteAuth(app,async()=>runningBot?.username||process.env.TELEGRAM_BOT_USERNAME);
installWebsite(app);
app.use((req,res)=>res.status(404).send('Seite nicht gefunden.'));
app.use((err,req,res,next)=>{console.error('HTTP-Anfrage fehlgeschlagen:',err.code||err.name);if(res.headersSent)return;const message=String(err.message||'');const known=/Ungültig|passt nicht|nicht gefunden|inzwischen geändert/.test(message);res.status(message==='Turbo-Sitzung nicht gefunden.'?404:known?400:500).send(known?message:'Anfrage fehlgeschlagen. Bitte erneut versuchen.');});
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.env.ALLOW_HTTP_TEST!=='1'&&(!process.env.SITE_URL||new URL(process.env.SITE_URL).protocol!=='https:'))throw Error('SITE_URL mit HTTPS setzen. Für lokale Tests ALLOW_HTTP_TEST=1.');
 await migrate();await syncGames();
 const server=app.listen(Number(process.env.PORT||3000),'0.0.0.0');
 let stopping=false,retry;
 async function connect(delay=2000){
  try{runningBot=await startBot();}
  catch{console.error('Bot nicht erreichbar. Erneuter Verbindungsversuch.');if(!stopping)retry=setTimeout(()=>connect(Math.min(60000,delay*2)),delay);}
 }
 void connect();
 process.on('SIGTERM',async()=>{
  stopping=true;clearTimeout(retry);
  await runningBot?.bot.stopPolling?.({cancel:true});
  server.close(async()=>{await db.end();process.exit(0);});
 });
}
