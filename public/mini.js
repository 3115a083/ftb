const tg=window.Telegram?.WebApp,root=document.querySelector('main');
let state={},busy=false,timer;
const el=(tag,text,parent=root)=>{const node=document.createElement(tag);node.textContent=text;parent.append(node);return node};
function theme(mode){document.documentElement.className=mode;tg?.setHeaderColor?.(mode==='dark'?'#101012':'#f4f5f8')}
function draw(){
 const y=scrollY;
 root.replaceChildren();
 const [title,...body]=state.text.split('\n'),header=el('header','');
 el('h1',title.replace(/^\[|\]$/g,''),header);
 const toggle=el('button',document.documentElement.className==='dark'?'☀':'☾',header);
 toggle.ariaLabel='Darstellung wechseln';
 toggle.onclick=()=>{theme(document.documentElement.className==='dark'?'light':'dark');draw()};
 el('article',body.join('\n'));
 const rows=state.rows;
 let back;
 if(rows.length>8&&!state.live){
  const search=el('input','');search.placeholder='Einträge auf dieser Seite filtern';
  search.oninput=()=>root.querySelectorAll('section').forEach(r=>r.hidden=!r.textContent.toLowerCase().includes(search.value.toLowerCase()));
 }
 for(const buttons of rows){
  const row=el('section','');
  for(const item of buttons){
   const b=el('button',item.text,row);b.disabled=!!item.disabled;
   if(/abbruch|abbrechen|löschen|verwerfen/i.test(item.text))b.className='danger';
   else if(/weiter|jetzt spielen|speichern|fortsetzen|\+1|^✓/i.test(item.text)||item.kind==='match'&&state.home)b.className='primary';
   if(/zurück$|übersicht öffnen$/i.test(item.text))back=item.id;
   b.onclick=()=>request({action:item.id});
  }
 }
 if(state.form){
  const field=el(/passwort/i.test(state.text)?'input':'textarea','');
  if(field.tagName==='INPUT')field.type='password';
  field.placeholder='Texteingabe, falls angefordert';field.maxLength=4000;
  el('button','Eingabe senden',el('section','')).onclick=()=>field.value&&request({input:field.value});
 }
 tg.BackButton.offClick(goBack);state.back=back;
 if(back){tg.BackButton.onClick(goBack);tg.BackButton.show()}else tg.BackButton.hide();
 scrollTo(0,y);
}
function goBack(){if(state.back)request({action:state.back})}
async function request(payload){
 if(busy)return;busy=true;clearTimeout(timer);
 try{
  const r=await fetch('/app/api',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+(state.token||'')},body:JSON.stringify({...payload,revision:state.revision})});
  if(!r.ok)throw Error(String(r.status));
  const next=await r.json();
  state=next;draw();
  if(payload.action&&payload.action!=='refresh'&&!state.text.includes('⚠'))tg.HapticFeedback?.selectionChanged();
 }catch(e){root.replaceChildren();el('article',e.message==='403'?'Zugang fehlt oder Sitzung abgelaufen. Bitte über Telegram erneut öffnen.':'Verbindung unterbrochen. Bitte vor erneuter Eingabe den Spielstand prüfen.');return}
 finally{busy=false}
 if(state.live&&!document.hidden)timer=setTimeout(()=>request({action:'refresh'}),6000);
}
document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(!document.hidden&&state.live)request({action:'refresh'})});
if(tg?.initData){tg.ready();tg.expand();theme(tg.colorScheme);request({init:tg.initData})}
else root.textContent='Bitte über den Telegram-Bot öffnen.';
