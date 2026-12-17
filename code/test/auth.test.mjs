import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:http';
import {spawnSync} from 'node:child_process';
import mysql from 'mysql2/promise';
import {createSite} from '../server.mjs';
import {setPassword} from '../auth.mjs';
import {database} from './database.mjs';

const password=()=>randomBytes(24).toString('base64url');

async function fixture(t,{origin,setup=true}={}) {
  const db=await database(t);
  const data=mkdtempSync(join(tmpdir(),'jimu-auth-'));
  const secret=password();
  let time=Date.now();
  const server=await createSite({db,data,origin,now:()=>time});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    server.close();
    await once(server,'close');
    rmSync(data,{recursive:true,force:true});
  });
  if(setup)await setPassword(db,secret);
  const port=server.address().port;
  const from=origin||'http://127.0.0.1:'+port;
  const credentials={username:'admin',password:secret};
  function send(path,{body,cookie,headers={}}={}) {
    return new Promise((resolve,reject)=>{
      const req=request({
        host:'127.0.0.1',port,path,method:body===undefined?'GET':'POST',
        headers:{'X-Jimu':'1',Origin:from,'Content-Type':'application/json',
          ...(origin && {Host:new URL(origin).host,'X-Forwarded-Proto':new URL(origin).protocol.slice(0,-1)}),
          ...(cookie && {Cookie:cookie}),...headers}
      },res=>{
        let text='';
        res.setEncoding('utf8');
        res.on('data',chunk=>{text+=chunk});
        res.on('end',()=>resolve({status:res.statusCode,text,headers:res.headers,
          cookie:res.headers['set-cookie']?.[0].split(';')[0]}));
      });
      req.on('error',reject);
      req.end(body===undefined?undefined:JSON.stringify(body));
    });
  }
  const login=(body=credentials,options={})=>send('/api/auth/login',{body,...options});
  return {db,data,secret,credentials,login,send,advance:delta=>{time+=delta}};
}

test('initial setup is local only, password CLI enables the editor without a server restart',async t=>{
  const {send,login,db,secret}=await fixture(t,{setup:false});
  assert.equal((await login()).status,401);
  assert.match((await send('/admin/login')).text,/data-ready="false"/);
  const cli=input=>spawnSync(process.execPath,[join(import.meta.dirname,'..','admin-password.mjs')],{
    env:{...process.env,JIMU_DB:db},input,encoding:'utf8'
  });
  assert.notEqual(cli('  ').status,0);
  assert.equal(cli('1234').status,0);
  assert.equal((await login({username:'admin',password:'1234'})).status,200);
  const setup=cli(secret+'\n');
  assert.equal(setup.status,0);
  assert(!(setup.stdout+setup.stderr).includes(secret));
  assert.match((await send('/admin/login')).text,/data-ready="true"/);
  const {status,cookie}=await login();
  assert.equal(status,200);
  const connection=await mysql.createConnection(db);
  try {
    assert.equal((await connection.query('SELECT length(hash) AS n FROM admin'))[0][0].n,64);
    assert.notEqual((await connection.query('SELECT digest FROM sessions'))[0][0].digest,cookie.split('=')[1]);
  }finally{await connection.end()}
  assert.equal((await send('/auth.sqlite')).status,404);
  assert.equal((await send('/data/auth.sqlite')).status,404);
});

test('anonymous readers can view public pages but cannot access any management operation',async t=>{
  const {send,login}=await fixture(t);
  for(const path of ['/admin','/admin/','/admin?new=blog']) {
    const page=await send(path);
    assert.equal(page.status,303);
    assert.equal(page.headers.location,'/admin/login'+(path.includes('?')?'?new=blog':''));
  }
  assert.equal((await send('/')).status,200);
  assert.equal((await send('/api/entries')).text,'[]');
  const id='0123456789abcdef';
  for(const sub of ['session','entries','apps','entries/'+id]){
    assert.equal((await send('/api/admin/'+sub)).status,401);
  }
  assert.equal((await send('/admin.js')).status,401);
  for(const sub of ['save','withdraw','images','entries/'+id+'/call']){
    assert.equal((await send('/api/admin/'+sub,{body:{}})).status,401);
  }
  const {cookie}=await login();
  assert.equal((await send('/admin',{cookie})).status,200);
  assert.equal((await send('/admin.js',{cookie})).status,200);
  assert.equal((await send('/admin/login?new=tools',{cookie})).headers.location,'/admin?new=tools');
  assert.equal((await send('/api/admin/entries',{cookie})).text,'[]');
  assert.equal((await send('/api/admin/entries',{cookie:cookie+'0'})).status,401);
});

test('failed logins are generic and throttled, with checks for origin, host and app header',async t=>{
  const {send,login,advance,credentials}=await fixture(t);
  for(const headers of [{Origin:'null'},{Origin:'https://example.org'},{Origin:''},{'X-Jimu':''},{Host:'unexpected.test'}]){
    assert.equal((await login(credentials,{headers})).status,403);
  }
  const wrong=await login({...credentials,password:password()});
  assert.equal(wrong.status,401);
  assert.equal(wrong.cookie,undefined);
  assert.equal((await login({...credentials,username:'someone'})).text,wrong.text);
  for(let n=0;n<3;n++)assert.equal((await login({})).status,401);
  const limited=await login();
  assert.equal(limited.status,429);
  assert.ok(Number(limited.headers['retry-after'])>0);
  advance(60_001);
  const {cookie}=await login();
  assert.ok(cookie);
  const foreign={cookie,headers:{Origin:'https://example.org'},body:{}};
  assert.equal((await send('/api/admin/save',foreign)).status,403);
  assert.equal((await send('/api/auth/logout',foreign)).status,403);
  assert.equal((await send('/api/admin/session',{cookie})).status,200);
});

test('login rotates sessions, logout revokes on server, and expiry and password changes invalidate access',async t=>{
  const {db,send,login,advance}=await fixture(t);
  const status=async cookie=>(await send('/api/admin/session',{cookie})).status;
  const first=await login();
  const set=first.headers['set-cookie'][0];
  for(const flag of ['Path=/','SameSite=Strict','HttpOnly','Max-Age=43200'])assert.ok(set.includes(flag));
  assert.equal(first.headers['cache-control'],'no-store');
  const next=await login(undefined,{cookie:first.cookie});
  assert.notEqual(first.cookie,next.cookie);
  assert.equal(await status(first.cookie),401);
  assert.equal(await status(next.cookie),200);
  const out=await send('/api/auth/logout',{cookie:next.cookie,body:{}});
  assert.match(out.headers['set-cookie'][0],/Max-Age=0/);
  assert.equal(await status(next.cookie),401);
  const active=await login();
  advance(12*60*60*1000);
  assert.equal(await status(active.cookie),401);
  const other=await login();
  const updated=password();
  await setPassword(db,updated);
  assert.equal(await status(other.cookie),401);
  assert.equal((await login()).status,401);
  assert.equal((await login({username:'admin',password:updated})).status,200);
});

test('HTTPS proxy mode requires the configured origin, preserved host and HTTPS protocol',async t=>{
  await assert.rejects(createSite({origin:'http://jimu.ink'}),/HTTPS/);
  const {login,send,credentials}=await fixture(t,{origin:'https://jimu.ink'});
  const session=await login();
  assert.equal(session.status,200);
  assert.match(session.headers['set-cookie'][0],/^__Host-jimu=.*; Secure$/);
  assert.equal((await send('/admin',{cookie:session.cookie})).status,200);
  for(const headers of [{Origin:'http://jimu.ink'},{Host:'wrong.example'},{'X-Forwarded-Proto':'http'}]){
    assert.equal((await login(credentials,{headers})).status,403);
  }
});

test('plain HTTP proxy mode is only for a loopback origin',async t=>{
  await assert.rejects(createSite({origin:'http://192.168.1.2:8080'}),/HTTPS/);
  const {login,credentials}=await fixture(t,{origin:'http://localhost:8080'});
  const session=await login();
  assert.equal(session.status,200);
  assert.match(session.headers['set-cookie'][0],/^jimu_session=(?!.*Secure)/);
  assert.equal((await login(credentials,{headers:{'X-Forwarded-Proto':'https'}})).status,403);
});
