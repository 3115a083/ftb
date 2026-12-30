import test from 'node:test';
import assert from 'node:assert/strict';

import {homepage,tournament} from '../src/static.js';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
test('Homepage, live proxy, shutdown fallback and rejected writes',async t=>{
 const dir=await mkdtemp(tmpdir()+'/ftb-');
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(dir+'/index.html','Homepage');
 await writeFile(dir+'/404.html','Turnierpause');
 const listen=async s=>{await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>s.close());return s.address().port};
 const site=homepage(dir),port=await listen(site);
 const entry='http://127.0.0.1:'+await listen(tournament(dir,'127.0.0.1',port));
 assert.equal(await (await fetch(entry)).text(),'Homepage');
 await new Promise(r=>site.close(r));
 const offline=await fetch(entry);
 assert.equal(offline.status,404);assert.equal(await offline.text(),'Turnierpause');
 assert.equal((await fetch(entry,{method:'POST'})).status,503);
});
