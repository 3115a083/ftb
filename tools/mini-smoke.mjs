import {createRequire} from 'node:module';
import {database} from '../test/harness.js';
import {installMini} from '../src/mini.js';
import express from 'express';
import {today,saveGame,addPlayers} from '../src/matchday.js';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
delete process.env.DATABASE_URL;
const {db,stop}=await database();
await db.query("UPDATE event_control SET mode='turbo'");
await addPlayers(1,'Anna, Bruno, Clara, Deniz','names');
const {id}=await saveGame(1,{a:[1,2],b:[3,4],profile:'standard',date:await today()},'game');
const app=express();app.use(express.json());app.use('/assets',express.static('public'));installMini(app,()=>({bot:{verifyMini:async raw=>({id:1,start:raw==='home'?'':'game_'+id})},username:'TestBot'}));
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const url=process.env.SITE_URL='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.CHROME_BINARY||'/usr/bin/chromium',args:['--no-sandbox']});
try{
for(const theme of ['light','dark']){
 const p=await browser.newPage({viewport:{width:360,height:800}});p.setDefaultTimeout(10000);
 p.on('pageerror',err=>console.error(err.message));
 await p.route('https://telegram.org/**',r=>r.fulfill({contentType:'text/javascript',body:'window.Telegram={WebApp:{initData:"'+theme+'",ready(){},expand(){},colorScheme:"'+theme+'",BackButton:{offClick(){},onClick(){},show(){},hide(){}}}}'}));
 await p.goto(url+'/app');await p.getByRole('button',{name:/Anna/}).first().click();await p.getByText(/Treffer \+1/).first().click();await p.locator('article').filter({hasText:'Treffer: '+(theme==='light'?1:2)}).waitFor();
 if(await p.getByText(/Fehlwürfe|Wurfquote/).count())throw Error('Retired metrics visible');
 console.log(theme,await p.locator('article').innerText(),await p.evaluate(()=>document.documentElement.scrollWidth));
 if(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('Horizontal overflow');await p.screenshot({path:'test-artifacts/mini-'+theme+'.png',fullPage:true});await p.close();
}
}finally{await browser.close();server.close();await stop()}
