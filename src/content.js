import {z} from 'zod';
import {db} from './db.js';
import {definitions,standard} from './awards.js';
import {transact} from './transactions.js';
import {requireThat} from './rules.js';
import {telegramToHtml} from './page-settings.js';

const revision=z.number().int().positive();
const span=z.strictObject({
 text:z.string().min(1).max(8000),
 marks:z.array(z.enum(['bold','italic','underline','strikethrough','code'])).max(5).optional(),
 url:z.url({protocol:/^https?$/}).max(500).optional()
});
const block=z.strictObject({
 type:z.enum(['heading','subheading','paragraph','bullet','number','quote','pre']),
 spans:z.array(span).min(1).max(100)
});
export function renderBlocks(blocks){
 let list=0;
 const lines=[],html=[];
 for(const b of blocks){
  const tag={heading:'h3',subheading:'h4',paragraph:'p',bullet:'p',number:'p',quote:'blockquote',pre:'pre'}[b.type];
  if(b.type!=='number')list=0;
  const prefix=b.type==='number'?++list+'. ':b.type==='bullet'?'• ':'';
  lines.push(prefix+b.spans.map(s=>s.text).join(''));
  const fragments=b.spans.map(s=>{
   let part=telegramToHtml(s.text);
   for(const mark of new Set(s.marks)){
    const t={bold:'strong',italic:'em',underline:'u',strikethrough:'s',code:'code'}[mark];
    part='<'+t+'>'+part+'</'+t+'>';
   }
   if(s.url){
    const u=new URL(s.url);
    requireThat(['https:','http:'].includes(u.protocol)&&!u.username&&!u.password,'Ungültiger Link.');
    part='<a href="'+telegramToHtml(u.href)+'">'+part+'</a>';
   }
   return part;
  });
  html.push('<'+tag+'>'+prefix+fragments.join('')+'</'+tag+'>');
 }
 const plain=lines.join('\n\n'),markup=html.join('');
 requireThat(plain.trim()&&plain.length<=60000&&markup.length<=120000,'Regelwerk prüfen.');
 return {plain,html:markup};
}
const admin=a=>requireThat(a?.role==='admin','Nur Admin.');
export function registerContent(register,id){
 register('get_content','Regelwerk, Medaillen und Sonderevent mit aktueller Revision lesen.',{},async()=>{
  const r=(await db.query('SELECT c.revision,c.definitions,s.rules,s.rules_html,s.version FROM ftb_content c CROSS JOIN settings s WHERE c.id=1 AND s.id=1')).rows[0];
  return {...r,definitions:r.definitions??standard};
 });
 register('set_awards','Ersetzt die vollständige Liste direkt. Vorher get_content verwenden. Schwellen sind Mindestwerte. solo, first und shutout verwenden 1.',{revision,definitions},args=>transact(id,'content_awards',null,async(c,a)=>{
  admin(a);
  const defs=definitions.parse(args.definitions);
  requireThat(defs.every(d=>!['solo','first','shutout'].includes(d.condition)||d.threshold===1),'Schwelle prüfen.');
  const result=await c.query('UPDATE ftb_content SET definitions=$1,revision=revision+1 WHERE id=1 AND revision=$2 RETURNING revision',[JSON.stringify(defs),args.revision]);
  requireThat(result.rowCount,'Veraltet');
  return {...result.rows[0],audit:{revision:args.revision,count:defs.length}};
 }));
 register('prepare_rules','Erstellt oder ersetzt das vollständige formatierte Regelwerk als Entwurf. version und revision aus get_content. Freigabe über Zugänge & Einstellungen im privaten Bot.',{revision,version:revision,blocks:z.array(block).min(1).max(500)},args=>transact(id,'content_rules',null,async(c,a)=>{
  admin(a);
  const draft=renderBlocks(args.blocks);
  const r=await c.query('UPDATE ftb_content SET draft=$1,author=$2,page_version=$3,revision=revision+1 WHERE id=1 AND revision=$4 AND $3=(SELECT version FROM settings WHERE id=1) RETURNING revision',[JSON.stringify(draft),id,args.version,args.revision]);
  requireThat(r.rowCount,'Veraltet');
  return {...r.rows[0],pending:true};
 }));
}
export async function contentMenu({p,id,send,chat,button,back,key,a}){
 admin(a);
 requireThat(String(id)===String(chat),'Nur privat.');
 const r=(await db.query('SELECT draft,revision FROM ftb_content WHERE id=1 AND author=$1',[id])).rows[0];
 requireThat(r?.draft,'Kein eigener Entwurf verfügbar.');
 if(p[1]==='save'||p[1]==='discard'){
  await transact(id,'rules_'+p[1],key,async(c,actor)=>{
   admin(actor);
   const item=(await c.query('UPDATE ftb_content SET revision=revision+1 WHERE id=1 AND revision=$1 AND author=$2 AND draft IS NOT NULL RETURNING *',[Number(p[2]),id])).rows[0];
   requireThat(item,'Entwurf veraltet.');
   if(p[1]==='save'){
    const saved=await c.query('UPDATE settings SET rules=$1,rules_html=$2,version=version+1 WHERE id=1 AND version=$3',[item.draft.plain,item.draft.html,item.page_version]);
    requireThat(saved.rowCount,'Seite geändert. Entwurf erneuern.');
   }
   await c.query('UPDATE ftb_content SET draft=NULL WHERE id=1');
   return {audit:{revision:item.revision}};
  });
  return send(chat,p[1]==='save'?'Regelwerk veröffentlicht.':'Entwurf verworfen.',[back('manage')]);
 }
 const page=Number(p[2]||0),parts=Array.from(r.draft.html),start=page*1700;
 return send(chat,'Regelwerk · Formatvorschau '+(page+1)+'/'+Math.ceil(parts.length/1700)+'\n'+parts.slice(start,start+1700).join(''),[
  [ ...(page?[button('Vorherige','content:view:'+(page-1))]:[]),...(start+1700<parts.length?[button('Weiter','content:view:'+(page+1))]:[button('Veröffentlichen','content:save:'+r.revision)])],
  [button('Verwerfen','content:discard:'+r.revision)],back('manage')]);
}
