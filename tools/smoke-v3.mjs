import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { database } from '../test/harness.js';
import { setup, createTurbo, getMatch, matchAction, metricAction } from '../src/operations.js';
import { app } from '../src/index.js';
const require=createRequire(import.meta.url);
const { chromium }=require(process.env.PLAYWRIGHT_MODULE||'playwright');
// The browser fixture must be independent of other integration tests.
const {db,stop}=await database();
await db.query('TRUNCATE staff,people,teams,fields,event_control,turbo_sessions,match_ops,operation_requests,site_accounts,site_sessions RESTART IDENTITY CASCADE');
await db.query("INSERT INTO event_control(id) VALUES(1)");
await db.query("INSERT INTO staff(telegram_id,display_name,role) VALUES(1,'Browser-Test','admin')");
await db.query("UPDATE event_control SET mode='turbo',turbo_min_games=1 WHERE id=1");process.env.ALLOW_HTTP_TEST='1';
const person=await setup(1,'person_add',{name:'Alex <Beispiel>'},'smoke-person-a'),other=await setup(1,'person_add',{name:'Robin & Co'},'smoke-person-b');
const session=await setup(1,'session_add',{name:'Turbo-Vereinsabend',minGames:1},'smoke-session');
const field=await setup(1,'field_add',{name:'QA Nord'},'smoke-field');
const game=await createTurbo(1,{sessionId:session.id,sideA:[{personId:person.id},{guestName:'Gast dieser Runde'}],sideB:[{personId:other.id}]},'smoke-game');
await matchAction(1,game.id,'assign',{fieldId:field.id,helperId:'1'},'smoke-assign');await matchAction(1,game.id,'start',{},'smoke-start');
const roster=(await getMatch(game.id)).roster;await metricAction(1,game.id,roster.find(r=>r.guest_name).id,'hits','add','smoke-hit');
await matchAction(1,game.id,'report',{side:'A'},'smoke-report');await matchAction(1,game.id,'approve',{},'smoke-approve');
const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
const demo=createServer(async(req,res)=>{const file=req.url==='/'?'index.html':req.url==='/operations-demo.js'?'operations-demo.js':null;if(!file){res.writeHead(404);return res.end();}res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':'text/html');res.end(await readFile(new URL('../demo/'+file,import.meta.url)));});demo.listen(0,'127.0.0.1');await new Promise(resolve=>demo.once('listening',resolve));
let browser;
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BINARY||undefined,args:[...(process.env.CHROME_ARGS?JSON.parse(process.env.CHROME_ARGS):['--no-sandbox']),'--host-resolver-rules=MAP ftb-lan.test 127.0.0.1']});
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const base=`http://ftb-lan.test:${server.address().port}`;
 // A non-loopback hostname catches CSP upgrades missed by localhost-only tests.
 const logo='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
 await db.query('UPDATE settings SET logo=$1 WHERE id=1',[logo]);
 const response=await page.goto(base+'/');assert.ok(!response.headers()['content-security-policy'].includes('upgrade-insecure-requests'));
 assert.equal(await page.locator('.brand').evaluate(el=>getComputedStyle(el).display),'flex','Stylesheet must load over LAN HTTP');
 const logoBox=await page.locator('.logo img').boundingBox();assert.ok(logoBox.width<=64&&logoBox.height<=64);
 assert.equal(await page.locator('.logo').evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');assert.ok(await page.locator('.logo img').evaluate(el=>el.complete&&el.naturalWidth===1));
 const verifyPalette=async theme=>{
  const colors=await page.evaluate(()=>{const root=getComputedStyle(document.documentElement);return Object.fromEntries(['--bg','--surface','--soft','--ink','--muted','--line'].map(k=>[k,root.getPropertyValue(k).trim()]));});
  for(const [name,value] of Object.entries(colors)){assert.match(value,/^#[0-9a-f]{6}$/i);assert.equal(value.slice(1,3),value.slice(3,5),name+' neutral '+theme);assert.equal(value.slice(3,5),value.slice(5,7),name+' neutral '+theme);}
  assert.equal(colors['--bg'],theme==='dark'?'#101010':'#f5f5f5');
  const {contrast}=await import('../src/colors.js');for(const fg of ['--ink','--muted'])for(const bg of ['--bg','--surface','--soft'])assert.ok(contrast(colors[fg],colors[bg])>=4.5,fg+' contrast '+bg);
 };
 await page.emulateMedia({colorScheme:'dark'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');await verifyPalette('dark');
 await page.emulateMedia({colorScheme:'light'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');await verifyPalette('light');
 await page.getByRole('link',{name:'Statistik',exact:true}).click();
 await page.goto(base+'/statistik?s='+session.id);await page.getByRole('heading',{name:'Gäste gemeinsam'}).waitFor();
 assert.equal(await page.locator('tbody tr').count(),2);assert.ok(await page.getByText('Alex <Beispiel>',{exact:true}).count());
 await page.getByLabel('Statistik herunterladen',{exact:true}).click();const download=page.waitForEvent('download');await page.getByRole('link',{name:'CSV herunterladen'}).click();const csv=await download;assert.match(await readFile(await csv.path(),'utf8'),/Gäste gemeinsam/);
 if(!await page.locator('.download-menu').evaluate(el=>el.open))await page.getByLabel('Statistik herunterladen',{exact:true}).click();const pdfDownload=page.waitForEvent('download');await page.getByRole('link',{name:'PDF herunterladen'}).click();const pdf=await pdfDownload;assert.equal((await readFile(await pdf.path())).subarray(0,4).toString(),'%PDF');await page.keyboard.press('Escape');assert.equal(await page.locator('.download-menu').evaluate(el=>el.open),false);await page.getByLabel('Wertung erklären',{exact:true}).click();assert.ok(await page.getByText('Mindestspielzahl:',{exact:false}).isVisible());await page.getByLabel('Wertung erklären',{exact:true}).click();await page.getByText('Diagramme anzeigen',{exact:true}).click();assert.ok(await page.getByRole('img',{name:'Siegquote im Vergleich',exact:true}).isVisible());await page.getByText('Diagramme anzeigen',{exact:true}).click();
 await mkdir(new URL('../test-artifacts/',import.meta.url),{recursive:true});await page.screenshot({path:new URL('../test-artifacts/statistics-desktop.png',import.meta.url).pathname,fullPage:true});
 await page.setViewportSize({width:390,height:844});const toggleBox=await page.locator('#theme-toggle').boundingBox();assert.ok(toggleBox.x>280&&toggleBox.y<100);assert.equal(await page.locator('header .eyebrow').count(),0);const menuBox=await page.getByLabel('Statistik herunterladen',{exact:true}).boundingBox(),headingBox=await page.getByRole('heading',{name:'Statistik',exact:true}).boundingBox();assert.ok(menuBox.y<headingBox.y+headingBox.height&&menuBox.x>300,'Download menu shares the heading row');await page.getByText('Diagramme anzeigen',{exact:true}).click();await page.screenshot({path:new URL('../test-artifacts/charts-mobile.png',import.meta.url).pathname,fullPage:true});await page.getByText('Diagramme anzeigen',{exact:true}).click();await page.screenshot({path:new URL('../test-artifacts/statistics-mobile.png',import.meta.url).pathname,fullPage:true});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Mobile page must not overflow horizontally');
 await page.goto(base+'/personen');
 for(const width of [320,1440,390]){
  await page.setViewportSize({width,height:844});
  const positions=await page.locator('.directory .player-entry').evaluateAll(cards=>cards.map(card=>{
   const box=q=>card.querySelector(q).getBoundingClientRect();
   const photo=box('.portrait'),name=box('h3'),link=box(':scope > a'),star=box('.favorite');
   return photo.width===photo.height && photo.right<=Math.min(name.left,link.left)
    && name.bottom<=link.top+1 && name.right<=star.left+1 && card.scrollWidth<=card.clientWidth+1;
  }));
  assert.ok(positions.length&&positions.every(Boolean),'Player directory at '+width);
 }
 await page.getByRole('button',{name:'Alex <Beispiel> als Favorit merken',exact:true}).click();await page.goto(base+'/');await page.locator('#my-games').waitFor({state:'visible'});
 await page.getByRole('button',{name:'Darstellung: Automatisch',exact:true}).click();await page.getByRole('button',{name:'Darstellung: Hell',exact:true}).click();assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');await page.reload();assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
 const liveGame=await createTurbo(1,{sessionId:session.id,sideA:[{personId:other.id}],sideB:[{personId:person.id},{guestName:'Gast aktuell'}]},'smoke-new');await matchAction(1,liveGame.id,'assign',{fieldId:field.id,helperId:'1'},'smoke-new-assign');await matchAction(1,liveGame.id,'start',{},'smoke-new-start');const liveRoster=(await getMatch(liveGame.id)).roster;await metricAction(1,liveGame.id,liveRoster[0].id,'hits','add','smoke-new-hit');
 await page.reload();await page.getByText('Werte vorläufig',{exact:false}).first().waitFor();assert.ok(await page.locator('#favorite-matches .match:not([hidden])').count());await page.screenshot({path:new URL('../test-artifacts/live-mobile-dark.png',import.meta.url).pathname,fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await page.goto(base+'/personen/'+person.id);assert.ok(!/\/personen\/\d+$/.test(new URL(page.url()).pathname));await page.getByRole('heading',{name:'Spielhistorie'}).waitFor();await page.screenshot({path:new URL('../test-artifacts/person-mobile-dark.png',import.meta.url).pathname,fullPage:true});
 await page.goto(base+'/statistik?year=2025');assert.match(await page.locator('tbody').innerText(),/Noch keine freigegebenen/);await page.goto(base+'/statistik');assert.equal(await page.locator('tbody tr').count(),2);assert.match(await page.locator('main h3').first().innerText(),/^Jahresrangliste/);await page.getByText('Spieltag oder Zeitraum wählen').click();
 const todayLink=page.locator('.date-shortcuts').getByText('Heute',{exact:true});
 await todayLink.click();
 assert.match(new URL(page.url()).searchParams.get('day')||'',/^\d{4}-\d{2}-\d{2}$/);
 await page.goto(base+'/statistik');
 await page.getByText('Spieltag oder Zeitraum wählen').click();assert.equal(await page.locator('select[name=s] option[value=gesamt]').innerText(),'Alle Spiele');
 await page.setViewportSize({width:360,height:800});
 for(const theme of ['light','dark']){
  await page.evaluate(t=>window.ftbTheme.set(t),theme);
  for(const view of ['overview','ranking','people','pairs','records']){
   await page.goto(base+'/statistik?view='+view);
   await page.locator('.stat-nav [aria-current=page]').waitFor();
   assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),view+' overflow');
   if(view==='ranking'){
    assert.ok(await page.locator('.stat-table thead').evaluate(el=>el.offsetHeight<100),'Readable column labels');
    const search=page.getByRole('searchbox',{name:'Person suchen'});
    await search.fill('Robin');await search.press('Enter');
    await page.waitForURL(/q=Robin/);
    assert.equal(await page.locator('tbody tr').count(),1);
    await page.locator('thead a').nth(1).click();
    await page.waitForURL(/sort=name/);
    assert.equal(await page.locator('tbody tr td').first().innerText(),'2');
   }
   if(view==='pairs')assert.equal(await page.getByRole('region',{name:'Gegner'}).count(),1);
  }
 }
 await page.setViewportSize({width:390,height:844});
 await page.goto(base+'/?display=1');await page.locator('body.stadium #live-fields').waitFor({state:'attached'});assert.equal(await page.locator('nav').isVisible(),false);await page.getByRole('link',{name:'Zurück',exact:true}).first().click();await page.locator('nav').waitFor({state:'attached'});
 const {configureSite}=await import('../src/site-control.js');await configureSite(1,{password:'Browser test password!',methods:['password']},'smoke-site');await page.goto(base+'/statistik');await page.waitForURL(url=>url.pathname==='/login');await page.getByLabel('Seitenpasswort',{exact:true}).fill('Browser test password!');await page.getByLabel('30 Tage angemeldet bleiben').check();const [loginResponse]=await Promise.all([page.waitForResponse(r=>r.url()===base+'/login'&&r.request().method()==='POST'),page.getByRole('button',{name:'Anmelden',exact:true}).click()]);if(loginResponse.status()!==303){const request=loginResponse.request(),fields=new URLSearchParams(request.postData()),headers=await request.allHeaders(),token=fields.get('csrf');console.log('Login guard diagnostics:',{origin:headers.origin,expected:base,tokenPresent:Boolean(token),tokenInSentCookie:(headers.cookie||'').includes('ftb-csrf='+token),contentType:headers['content-type']});assert.fail('Login response '+loginResponse.status()+': '+(await loginResponse.text()).slice(0,400));}await page.waitForURL(base+'/statistik');const sessionCookie=(await page.context().cookies()).find(c=>c.name==='ftb-session');assert.ok(sessionCookie?.httpOnly);await configureSite(1,{minGames:2},'smoke-ranking-update');await page.reload();await page.getByRole('heading',{name:'Gäste gemeinsam'}).waitFor();
 for(const width of [320,390,768,1440]){
   await page.setViewportSize({width,height:844});
   const toggle=await page.locator('#theme-toggle').boundingBox(),logout=await page.locator('header form[action="/logout"] button').boundingBox();
   assert.ok(logout&&toggle&&logout.x>=toggle.x+toggle.width&&Math.abs(logout.y-toggle.y)<3&&logout.x+logout.width<=width,'Header actions must stay adjacent at '+width);
   assert.equal(await page.locator('footer form[action="/logout"]').count(),0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal overflow at '+width);
 }
 await page.setViewportSize({width:390,height:844});
 await verifyPalette('dark');await page.screenshot({path:new URL('../test-artifacts/authenticated-mobile-dark.png',import.meta.url).pathname,fullPage:true});
 await page.getByRole('button',{name:'Darstellung: Dunkel',exact:true}).click();await verifyPalette('light');await page.screenshot({path:new URL('../test-artifacts/authenticated-mobile-light.png',import.meta.url).pathname,fullPage:true});
 // A revoked live session must stop polling until the visitor signs in again.
 await page.goto(base+'/');await page.clock.install();let liveChecks=0;
 await page.route('**/api/live',route=>{liveChecks++;return route.fulfill({status:401,body:'Unauthorized'});});
 await page.clock.fastForward(20001);await page.getByText('Sitzung abgelaufen.',{exact:false}).waitFor();await page.clock.fastForward(180000);assert.equal(liveChecks,1);await page.unroute('**/api/live');
 await page.getByRole('button',{name:'Abmelden',exact:true}).click();await page.waitForURL('**/login');await configureSite(1,{methods:['telegram']},'smoke-telegram-only');process.env.TELEGRAM_BOT_USERNAME='FtbTestBot';await page.reload();
 let checks=0;await page.route('**/login/telegram/check',route=>{checks++;return route.fulfill({status:410,contentType:'application/json',body:JSON.stringify({ready:false,expired:true})});});
 await page.getByRole('button',{name:'Mit Telegram anmelden',exact:true}).click();await page.getByText('Anmeldung abgelaufen. Bitte neu starten.',{exact:true}).waitFor();await page.clock.fastForward(120000);assert.equal(checks,1);await page.getByRole('link',{name:'Anmeldung neu starten'}).click();await page.getByRole('button',{name:'Mit Telegram anmelden',exact:true}).waitFor();await page.unroute('**/login/telegram/check');delete process.env.TELEGRAM_BOT_USERNAME;
 await configureSite(1,{methods:[]},'smoke-public-again');
 await page.setViewportSize({width:1440,height:1000});await page.goto(`http://127.0.0.1:${demo.address().port}/`);
 await page.getByRole('button',{name:'Meine Spiele',exact:true}).click();
 await page.locator('.msg').last().getByRole('button',{name:'Treffer +1',exact:true}).click();
 await page.locator('.msg').last().getByRole('button',{name:'Treffer +1',exact:true}).click();
 assert.match(await page.locator('.msg').last().innerText(),/Treffer: 2/);
 await page.locator('.msg').last().getByRole('button',{name:'Person auswählen'}).click();await page.locator('.msg').last().getByRole('button',{name:'Gast 1',exact:true}).click();
 await page.locator('.msg').last().getByRole('button',{name:'Treffer +1',exact:true}).click();
 await page.locator('.msg').last().getByRole('button',{name:'Gewinner melden'}).click();await page.locator('.msg').last().getByRole('button',{name:'Alex + Gast 1',exact:true}).click();
 await page.locator('.msg').last().getByRole('button',{name:'Meldung absenden'}).click();assert.match(await page.locator('#turboStatsBody').innerText(),/0 Gast-Einsätze/);
 await page.locator('.msg').last().getByRole('button',{name:'Ergebnis prüfen'}).click();await page.locator('.msg').last().getByRole('button',{name:'Ergebnis freigeben'}).click();
 assert.match(await page.locator('#turboStatsBody').innerText(),/1 Gast-Einsätze/);await page.locator('#statsNav').click();
 await page.screenshot({path:new URL('../test-artifacts/demo-desktop.png',import.meta.url).pathname,fullPage:true});
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:new URL('../test-artifacts/demo-mobile.png',import.meta.url).pathname,fullPage:true});
 assert.deepEqual(errors,[]);console.log('OK: desktop/mobile, escaping, PDF/CSV downloads, live counters, guest aggregation and approval workflow');
}catch(e){if(browser){const p=browser.contexts()[0]?.pages()[0];if(p){console.log('Browser failure URL:',p.url());console.log('Browser failure page:',(await p.locator('body').innerText()).slice(0,1200));console.log('Cookie metadata:',(await p.context().cookies()).map(({name,domain,path,httpOnly,secure,sameSite,expires})=>({name,domain,path,httpOnly,secure,sameSite,expires})));await p.screenshot({path:new URL('../test-artifacts/browser-failure.png',import.meta.url).pathname,fullPage:true});}}throw e;}finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));await new Promise(resolve=>demo.close(resolve));await stop();}
await import('./mini-smoke.mjs');
await import('./oauth-smoke.mjs');
