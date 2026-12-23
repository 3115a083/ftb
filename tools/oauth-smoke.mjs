import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:https';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {database} from '../test/harness.js';
import {createMcpApp} from '../src/mcp.js';
import {mcpConsent} from '../src/mcp-consent.js';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
delete process.env.DATABASE_URL;
const {db,stop}=await database();
const dir=mkdtempSync(tmpdir()+'/ftb-oauth-');
let server,browser;
try{
 await db.query("UPDATE event_control SET mode='turbo'");
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-keyout',dir+'/key','-out',dir+'/cert'],{stdio:'ignore'});
 server=createServer({key:readFileSync(dir+'/key'),cert:readFileSync(dir+'/cert')});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='https://127.0.0.1:'+server.address().port;
 const app=createMcpApp({MCP_ORIGIN:origin,MCP_ADMIN_ID:'1'},undefined,{getBotName:async()=> 'SyntheticBot'});
 server.on('request',app);
 browser=await chromium.launch({executablePath:process.env.CHROME_BINARY,args:['--no-sandbox']});
 const page=await browser.newPage({ignoreHTTPSErrors:true});
 page.setDefaultTimeout(8000);
 const redirect='https://chatgpt.com/connector_platform_oauth_redirect';
 await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
 const reg=await page.request.post(origin+'/register',{data:{redirect_uris:[redirect],token_endpoint_auth_method:'none'}});
 assert.equal(reg.status(),201);
 const query=new URLSearchParams({client_id:(await reg.json()).client_id,redirect_uri:redirect,response_type:'code',code_challenge:'a'.repeat(43),code_challenge_method:'S256',resource:origin+'/mcp',scope:'stats:read',state:'synthetic'});
 await page.goto(origin+'/authorize?'+query);
 const token=await page.locator('input[name=token]').inputValue();
 async function submit(label,expected){
  const response=page.waitForResponse(r=>r.url()===origin+'/oauth/complete');
  await page.getByRole('button',{name:label}).click({noWaitAfter:true});
  const result=await response;
  console.log(label,result.status(),result.request().headers().origin);
  assert.equal(result.status(),expected);
  assert.equal(result.request().headers().origin,origin);
  assert.equal(result.request().headers().referer,origin+'/');
  return result;
 }
 await submit('Weiter zu ChatGPT',200);
 await mcpConsent(token,1,true);
 const done=await submit('Erneut prüfen',303);
 const url=new URL(done.headers().location);
 assert.equal(url.origin+url.pathname,redirect);
 assert.ok(url.searchParams.get('code'));
 assert.equal(url.searchParams.get('state'),'synthetic');
}finally{
 await browser?.close();
 server?.close();
 rmSync(dir,{recursive:true,force:true});
 await stop();
}
