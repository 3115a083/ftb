const tg=window.Telegram?.WebApp,root=document.querySelector('main');
let state={},busy=false,timer,watcher;
const el=(tag,text,parent=root)=>{const node=document.createElement(tag);node.textContent=text;parent.append(node);return node};
const connection=document.createElement('aside');
connection.setAttribute('role','status');root.before(connection);
function offline(){connection.textContent='Offline. Änderungen erst nach dem Abgleich eingeben.'}
window.addEventListener('offline',offline);
window.addEventListener('online',()=>{if(!busy&&state.token)request({action:'refresh'})});
function theme(mode){document.documentElement.className=mode;tg?.setHeaderColor?.(mode==='dark'?'#101012':'#f4f5f8')}
function draw(){
 const y=scrollY;
 root.replaceChildren();
 const [title,...body]=state.text.split('\n'),header=el('header','');
 el('h1',title.replace(/^\[|\]$/g,''),header);
 const toggle=el('button',document.documentElement.className==='dark'?'☀':'☾',header);
 toggle.ariaLabel='Darstellung wechseln';
 toggle.onclick=()=>{theme(document.documentElement.className==='dark'?'light':'dark');draw()};
 if(tg.isVersionAtLeast?.('8.0')&&state.home&&tg.addToHomeScreen){
  const add=el('button','＋',header);add.ariaLabel='Zum Startbildschirm hinzufügen';add.title=add.ariaLabel;add.onclick=()=>tg.addToHomeScreen();
 }
 el('article',body.join('\n'));
 if(state.notice)el('aside',state.notice);
 const rows=state.rows;
 let back;
 if(rows.length>8&&!state.live&&!rows.flat().some(b=>b.kind==='review'||b.kind==='adjust')){
  const search=el('input','');search.placeholder='Einträge filtern';
  search.oninput=()=>root.querySelectorAll('section').forEach(r=>r.hidden=!r.textContent.toLowerCase().includes(search.value.toLowerCase()));
 }
 for(const buttons of rows){
  const row=el('section','');
  if(buttons.some(b=>b.kind==='alerts')){const more=el('details','');el('summary','Benachrichtigungen',more);more.append(row)}
  if(buttons.some(b=>['subject','review'].includes(b.kind)))row.className='players';
  if(buttons.some(b=>['metric','adjust'].includes(b.kind)))row.className='score';
  for(const item of buttons){
   const b=el('button',item.text,row);b.disabled=!!item.disabled;
   if(item.kind==='subject'&&item.text.includes('✅'))b.className='empty';
   else if(/Spiel beenden|Sieg bestätigen/.test(item.text))b.className='primary finish';
   else if(/abbruch|abbrechen|löschen|verwerfen/i.test(item.text))b.className='danger';
   else if(/weiter|jetzt spielen|speichern|fortsetzen|\+1|^✓/i.test(item.text)||item.kind==='match'&&state.home)b.className='primary';
   if(/zurück$|übersicht öffnen$|^übersicht$/i.test(item.text))back=item.id;
   b.onclick=()=>request({action:item.id});
  }
 }
 if(state.input==='photo'){
  const file=el('input','');file.type='file';file.accept='image/png,image/jpeg';
  file.onchange=()=>{const f=file.files[0];if(!f)return;if(f.size>2000000)return el('aside','Maximal 2 MB.');const reader=new FileReader();reader.onload=()=>request({image:reader.result});reader.readAsDataURL(f)};
 }else if(state.input){
  const field=el(state.input==='password'?'input':'textarea','');
  if(field.tagName==='INPUT')field.type='password';
  field.placeholder='Texteingabe, falls angefordert';field.maxLength=4000;
  el('button','Eingabe senden',el('section','')).onclick=()=>field.value&&request({input:field.value});
 }
 tg.BackButton.offClick(goBack);state.back=back;
 if(back){tg.BackButton.onClick(goBack);tg.BackButton.show()}else tg.BackButton.hide();
 scrollTo(0,y);
}
function goBack(){if(state.back)request({action:state.back})}
async function watch(){
 if(document.hidden||!state.live||busy)return;
 const controller=new AbortController();watcher=controller;
 try{
  const r=await fetch('/app/api',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json',Authorization:'Bearer '+state.token},body:JSON.stringify({action:'watch'})});
  if(!r.ok)throw Error();
  const {changed}=await r.json();
  if(controller.signal.aborted)return;
  if(changed)return request({action:'refresh'});
  timer=setTimeout(watch,250);
 }catch{if(!controller.signal.aborted)timer=setTimeout(()=>request({action:'refresh'}),5000)}
}
async function request(payload){
 if(busy)return;root.setAttribute('aria-busy','true');busy=true;watcher?.abort();clearTimeout(timer);
 try{
  const r=await fetch('/app/api',{method:'POST',signal:AbortSignal.timeout(25000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+(state.token||'')},body:JSON.stringify({...payload,revision:state.revision})});
  if(!r.ok)throw Error(String(r.status));
  const next=await r.json();
  root.inert=false;connection.textContent='';state=next;draw();if(payload.action!=='refresh'&&!state.live)scrollTo(0,0);
  if(!state.notice&&payload.action&&payload.action!=='refresh'&&!state.text.includes('⚠'))tg.HapticFeedback?.selectionChanged();
 }catch(e){
 if(state.live&&e.message!=='403'){
  connection.textContent=payload.action==='refresh'?'Verbindung unterbrochen. Neuer Abgleich folgt …':'Eingabe unbestätigt. Spielstand wird neu geladen …';
  root.inert=true;
  timer=setTimeout(()=>{if(!document.hidden)request({action:'refresh'})},2500);
  return;
 }
 root.replaceChildren();
 if(state.token&&e.message!=='403'){
  connection.textContent='Aktion unbestätigt. Bitte den aktuellen Stand prüfen.';
  el('button','Stand neu laden').onclick=()=>request({action:'refresh'});
 }
 el('article',e.message==='403'?'Zugang fehlt oder Sitzung abgelaufen. Bitte über Telegram erneut öffnen.':'Verbindung unterbrochen. Bitte vor erneuter Eingabe den Spielstand prüfen.');return}
 finally{busy=false;root.removeAttribute('aria-busy')}
 if(state.live&&!document.hidden)timer=setTimeout(watch,500);
}
document.addEventListener('visibilitychange',()=>{watcher?.abort();clearTimeout(timer);if(!document.hidden&&state.live)request({action:'refresh'})});
if(tg?.initData){tg.ready();tg.expand();theme(tg.colorScheme);request({init:tg.initData})}
else root.textContent='Bitte über den Telegram-Bot öffnen.';
