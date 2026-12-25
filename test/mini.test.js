import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createHmac} from 'node:crypto';
import {verifyTelegram} from '../src/telegram-auth.js';
import {database} from './harness.js';
import {installMini} from '../src/mini.js';
import {appButton,liveCard} from '../src/live.js';
import {topics} from '../src/topics.js';
test('Mini App checks signatures, age and ambiguous fields',()=>{
 const token='test',fields=new URLSearchParams({auth_date:'1000',user:'{"id":1}'});
 const secret=createHmac('sha256','WebAppData').update(token).digest();
 fields.set('hash',createHmac('sha256',secret).update('auth_date=1000\nuser={"id":1}').digest('hex'));
 assert.equal(verifyTelegram(String(fields),token,1000000).id,1);
 for(const raw of [fields+'&user=1',fields+'&start_param=game_1',''])assert.equal(verifyTelegram(raw,token,1000000),null);
 assert.equal(verifyTelegram(String(fields),token,2000000),null);
});
test('App sessions and topics enforce actor, scope, revision and revocation',async()=>{
 delete process.env.DATABASE_URL; // Isolate from the PostgreSQL suite in the other test process.
 const {db,stop}=await database();
 process.env.SITE_URL='https://test.example';process.env.FTB_TOPICS='1';process.env.MINI_APP_NAME='turnier';
 const app=express();app.use(express.json());
 let clock=Date.now();
 installMini(app,()=>({bot:{verifyMini:async raw=>({id:Number(raw)})},username:'TestBot'}),()=>clock);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
 const post=(body,token='',origin=process.env.SITE_URL)=>fetch('http://127.0.0.1:'+server.address().port+'/app/api',{method:'POST',headers:{origin,authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await post({init:'2'})).status,403);
 assert.equal((await post({init:'1'},'','https://other.example')).status,403);
 const home=await (await post({init:'1'})).json();
 assert.ok(home.rows.length);
 assert.equal((await post({init:'1'})).status,403);
 const {revision,token}=home;
 assert.equal((await post({revision,action:'approve:1:1'},token)).status,400);
 const action=home.rows.flat().find(x=>x.kind==='list').id;
 assert.equal((await post({revision,action},token)).status,200);
 assert.equal((await post({revision,action},token)).status,409);
 assert.equal((await post({revision,action:'refresh',input:'unsafe'},token)).status,409);
 assert.equal((await post({revision,action:'refresh'},token)).status,200);
 clock+=55*60000;
 assert.equal((await post({action:'refresh'},token)).status,200);
 clock+=30*60000;
 assert.equal((await post({action:'refresh'},token)).status,200);
 const t=await topics(db,{createForumTopic:async()=>({message_thread_id:33}),setMyCommands:async()=>{}},[]);
 await t.ensure(1,'turnier','Pokal',true);
 assert.equal(await t.target(1,33),'turnier');assert.equal(await t.target(2,33),undefined);
 assert.equal(appButton('TestBot',2)[0][0].url,'https://t.me/TestBot/turnier?startapp=game_2');
 await liveCard({sendMessage:async(c,t,o)=>assert.ok(o.reply_markup)},'TestBot',-1,true);
 await db.query("UPDATE staff SET role='revoked' WHERE telegram_id=1");
 assert.equal((await post({revision,action},token)).status,403);
 }finally{server.close();await stop()}
});
test('Widget uses fixed HTML with a plain message fallback',async()=>{
 const {pinCard}=await import('../src/extras.js');
 const prev=process.env.FTB_MODERN;process.env.FTB_MODERN='1';
 try{
 const bot={_form:async(method,args)=>{assert.equal(method,'sendWidget');assert.ok(!args.html.includes('fake-player'));assert.equal(args.chat_data,'fake-player');return {message_id:7}},sendMessage:async()=>({message_id:8})};
 assert.equal((await pinCard(bot,1,'fake-player',{})).liveWidget,true);
 bot._form=async()=>{throw Error()};
 assert.equal((await pinCard(bot,1,'plain',{})).message_id,8);
 }finally{if(prev===undefined)delete process.env.FTB_MODERN;else process.env.FTB_MODERN=prev}
});
