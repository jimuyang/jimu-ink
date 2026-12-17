import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSite} from '../server.mjs';
import {setPassword} from '../auth.mjs';
import {database} from './database.mjs';

test('any app instance can serve the next request: sessions, revisions, folder grants and login limits are shared',async t=>{
  const db=await database(t);
  const data=mkdtempSync(join(tmpdir(),'jimu-instances-'));
  t.after(()=>rmSync(data,{recursive:true,force:true}));
  const password=randomBytes(20).toString('hex');
  await setPassword(db,password);
  async function instance() {
    const server=await createSite({db,data});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(async()=>{server.close();await once(server,'close')});
    const origin='http://127.0.0.1:'+server.address().port;
    return async(path,body,cookie='')=>{
      const res=await fetch(origin+path,{method:body===undefined?'GET':'POST',
        headers:{Origin:origin,'X-Jimu':'1','Content-Type':'application/json',Cookie:cookie},
        body:body===undefined?undefined:JSON.stringify(body)});
      return {status:res.status,body:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]};
    };
  }
  const a=await instance(), b=await instance();
  const {cookie}=await a('/api/auth/login',{username:'admin',password});
  assert.equal((await b('/api/admin/session',undefined,cookie)).status,200);
  const draft=(await a('/api/admin/save',{kind:'blog',title:'甲',body:'正文',action:'draft'},cookie)).body;
  assert.equal((await b('/api/admin/save',{...draft,action:'publish'},cookie)).status,200);
  assert.equal((await a('/api/admin/save',{...draft,title:'旧版',action:'draft'},cookie)).status,409);
  assert.equal((await a('/api/entries')).body[0].title,'甲');
  const folder='/api/admin/shares/'+(await a('/api/admin/shares',{name:'资料',pin:'0042'},cookie)).body.id;
  assert.equal((await b(folder+'/files',undefined,cookie)).status,200);
  await b(folder+'/lock',{},cookie);
  assert.equal((await a(folder+'/files',undefined,cookie)).status,403);
  await b('/api/auth/logout',{},cookie);
  assert.equal((await a('/api/admin/session',undefined,cookie)).status,401);
  for(let n=0;n<5;n++)assert.equal((await (n%2?a:b)('/api/auth/login',{username:'admin',password:'wrong'})).status,401);
  assert.equal((await a('/api/auth/login',{username:'admin',password})).status,429);
});
