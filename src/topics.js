export async function topics(pool,bot,instances){
 await pool.query(`CREATE TABLE IF NOT EXISTS ftb_topics(chat bigint,instance text,thread bigint,title text,PRIMARY KEY(chat,instance),UNIQUE(chat,thread))`);
 const pending=new Map();
 const find=async(chat,id)=>(await pool.query('SELECT * FROM ftb_topics WHERE chat=$1 AND instance=$2',[chat,id])).rows[0];
 async function ensure(chat,id,title,lead){
  if(process.env.FTB_TOPICS!=='1'||!(Number(chat)>0))return;
  const k=chat+':'+id;
  if(pending.has(k))return pending.get(k);
  const job=(async()=>{
   let row=await find(chat,id);
   if(!row){
    const t=await bot.createForumTopic(chat,title);
    await pool.query('INSERT INTO ftb_topics VALUES($1,$2,$3,$4)',[chat,id,t.message_thread_id,title]);
   }else if(row.title!==title){
    await bot.editForumTopic(chat,Number(row.thread),{name:title});
    await pool.query('UPDATE ftb_topics SET title=$3 WHERE chat=$1 AND instance=$2',[chat,id,title]);
   }
   if(id.startsWith('auth:'))return;
   const commands=['start','instanzen','live','statistik','spiele','abbrechen',...(lead?['verwaltung']:[])];
   await bot.setMyCommands(commands.map(command=>({command,description:({start:'Übersicht',instanzen:'Instanzen',live:'Laufende Spiele',statistik:'Freigegebene Ergebnisse',spiele:'Meine Spiele',abbrechen:'Dialog verwerfen',verwaltung:'Verwaltung'})[command]})),{scope:JSON.stringify({type:'chat',chat_id:chat})});
  })();
  pending.set(k,job);try{await job}finally{pending.delete(k)}
 }
 async function target(chat,thread){
  if(!thread)return;
  return (await pool.query('SELECT instance FROM ftb_topics WHERE chat=$1 AND thread=$2',[chat,thread])).rows[0]?.instance;
 }
 async function route(chat,id,opts){
  if(Number(chat)>0&&process.env.FTB_TOPICS!=='1')return opts;
  const row=await find(chat,id);
  return row?{...opts,message_thread_id:Number(row.thread)}:opts;
 }
 return {target,route,ensure,find};
}
