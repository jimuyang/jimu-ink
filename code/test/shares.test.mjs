import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {createSite} from '../server.mjs';
import {setPassword} from '../auth.mjs';
import {openShares,shareLimit} from '../shares.mjs';
import {connect} from '../db.mjs';
import {database} from './database.mjs';

async function fixture(t) {
  const db=await database(t);
  const data=mkdtempSync(join(tmpdir(),'jimu-share-'));
  const password=randomBytes(20).toString('hex');
  await setPassword(db,password);
  let now=Date.now(),origin,server,cookie='';
  async function start(){
    server=await createSite({db,data,now:()=>now});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
  }
  async function stop(){server.close();await once(server,'close')}
  await start();
  t.after(async()=>{await stop();rmSync(data,{recursive:true,force:true})});
  async function send(path,body,extra={}){
    const binary=Buffer.isBuffer(body);
    return fetch(origin+path,{method:body===undefined?'GET':'POST',redirect:'manual',
      headers:{Origin:origin,Cookie:cookie,'X-Jimu':'1','Content-Type':binary?'application/octet-stream':'application/json',...extra},
      body:binary?body:JSON.stringify(body)});
  }
  async function login(){
    const res=await send('/api/auth/login',{username:'admin',password});
    assert.equal(res.status,200);
    cookie=res.headers.get('set-cookie').split(';')[0];
    return cookie;
  }
  return {send,login,advance:n=>{now+=n},restart:async()=>{await stop();await start()}};
}
const root='/api/admin/shares';
const pin='0017';
const body=Buffer.from([0,1,9,255,13,10,60,62]);
const name="笔记 (1) 'A'.html";
const fileHeader={'X-File-Name':encodeURIComponent(name)};
async function create(send,name) {
  const res=await send(root,{name,pin});
  assert.equal(res.status,201);
  const {id}=await res.json();
  assert.match(id,/^[0-9a-f]{32}$/);
  return root+'/'+id;
}

test('shared files are owner only, with a separate PIN per folder and login session',async t=>{
  const {send,login,restart}=await fixture(t);
  assert.equal((await send('/admin/share')).headers.get('location'),'/admin/login?next=share');
  assert.equal((await send('/share.js')).status,401);
  assert.equal((await send(root)).status,401);
  assert.deepEqual(await (await send('/api/entries?section=tools')).json(),[]);
  assert.equal((await send(root,{name:'a',pin})).status,401);
  const first=await login();
  assert.equal((await (await send('/api/entries?section=tools')).json())[0].internal,'/admin/share');
  assert.equal((await send('/admin/share')).status,200);
  assert.equal((await send('/share.js')).status,200);
  assert.equal((await send(root,{name:'a',pin},{Origin:'null'})).status,403);
  for(const bad of [null,1234,'123','12345',' 123','１２３４','111a']){
    assert.equal((await send(root,{name:'a',pin:bad})).status,400);
  }
  const a=await create(send,'甲'),b=await create(send,'乙');
  assert.equal((await send(root,{name:'甲',pin})).status,409);
  assert.deepEqual((await (await send(root)).json()).map(o=>Object.keys(o)),[['id','name'],['id','name']]);
  const post=await send(a+'/files',body,fileHeader);
  assert.equal(post.status,201);
  const file=(await post.json()).id;
  const url=a+'/files/'+file;
  assert.equal((await send(a+'/files',body,fileHeader)).status,409);
  assert.equal((await send(b+'/files/'+file)).status,404);
  assert.equal((await send(a+'/files',body,{'X-File-Name':'..%2Fbad'})).status,400);
  assert.equal((await send(a+'/files',body,{'X-File-Name':'bad%0D%0A'})).status,400);
  assert.equal((await send(a+'/files',Buffer.alloc(0),fileHeader)).status,413);
  assert.equal((await send('/data/shares.sqlite')).status,404);
  assert.equal((await send(url,undefined,{'X-Jimu':''})).status,403);
  assert.equal((await send(url,undefined,{Cookie:''})).status,401);
  assert.equal((await send(a+'/unlock',{pin},{Cookie:''})).status,401);
  assert.equal((await send(a+'/files',body,{...fileHeader,Cookie:''})).status,401);
  assert.equal((await send(a+'/lock',{})).status,200);
  assert.equal((await send(b+'/files')).status,200);
  assert.equal((await send(url)).status,403);
  assert.equal((await send(a+'/files',body,fileHeader)).status,403);
  assert.equal((await send(a+'/unlock',{pin})).status,200);
  const res=await send(url);
  assert.equal(res.headers.get('content-type'),'application/octet-stream');
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal(decodeURIComponent(res.headers.get('content-disposition').split("''")[1]),name);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),body);
  await send('/api/auth/logout',{});
  assert.equal((await send(url,undefined,{Cookie:first})).status,401);
  await login();
  assert.equal((await send(url)).status,403);
  await restart();
  assert.equal((await send(a+'/files')).status,403);
  assert.equal((await send(a+'/unlock',{pin})).status,200);
  assert.equal((await (await send(a+'/files')).json()).files[0].name,name);
  assert.deepEqual(Buffer.from(await (await send(url)).arrayBuffer()),body);
});
test('wrong PIN cooldown survives restart, expires separately from the administrator session',async t=>{
  const {send,login,restart,advance}=await fixture(t);
  await login();
  const a=await create(send,'文件');
  await send(a+'/lock',{});
  for(let i=0;i<5;i++)assert.equal((await send(a+'/unlock',{pin:'9900'})).status,403);
  await restart();
  const res=await send(a+'/unlock',{pin});
  assert.equal(res.status,429);
  assert.equal(res.headers.get('retry-after'),'900');
  advance(900001);
  assert.equal((await send(a+'/unlock',{pin})).status,200);
  advance(2*3600000);
  assert.equal((await send(a+'/files')).status,403);
  assert.equal((await send(root)).status,200);
});
test('file, directory and whole site quotas fail without leaving partial files',async t=>{
  const db=connect(await database(t));
  try{
    const shares=await openShares(db,{maxFolder:10,maxTotal:14});
    const {id:a}=await shares.create({name:'a',pin},()=> 'session');
    const {id:b}=await shares.create({name:'b',pin},()=> 'session');
    await assert.rejects(shares.upload(a,'large',Buffer.alloc(shareLimit+1)),{status:413});
    await shares.upload(a,'one',body);
    await assert.rejects(shares.upload(a,'extra',Buffer.alloc(3)),{status:507});
    await assert.rejects(shares.upload(b,'extra',Buffer.alloc(7)),{status:507});
    assert.equal((await shares.list(a)).files.length,1);
    assert.equal((await shares.list(b)).files.length,0);
    await shares.upload(b,'allowed',Buffer.alloc(6));
  }finally{await db.end()}
});
