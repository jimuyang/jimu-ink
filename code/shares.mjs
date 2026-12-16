import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.mjs';
import { check } from './store.mjs';

export const shareLimit=20*1024*1024;
export const folderLimit=200*1024*1024;
export const siteLimit=1024*1024*1024;
const lifetime=2*60*60*1000;
const retryWindow=15*60*1000;
const identifier=()=>randomBytes(16).toString('hex');

function validatePin(pin) {
  check(typeof pin==='string' && /^[0-9]{4}$/.test(pin),'请输入 4 位数字密码');
}

export function openShares(data,{now=Date.now,maxFolder=folderLimit,maxTotal=siteLimit}={}) {
  const db=new DatabaseSync(join(data,'shares.sqlite'));
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS folders(
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, hash BLOB NOT NULL,
      failures INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS files(
      id TEXT PRIMARY KEY, folder TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
      name TEXT NOT NULL, created INTEGER NOT NULL, bytes BLOB NOT NULL,
      UNIQUE(folder,name)
    );`);
  const folder=db.prepare('SELECT name,hash,failures,retry_at FROM folders WHERE id=?');
  const grants=new Map();
  const pending=new Set();
  // Grants die with the administrator session, including logout and password resets.
  function grant(id,session) {
    for(const [key,expires] of grants)if(expires<=now())grants.delete(key);
    grants.set(id+session,now()+lifetime);
  }
  function authorize(id,session) {
    check(grants.get(id+session)>now(),'请输入目录密码',403);
  }
  function lock(id,session) {
    grants.delete(id+session);
    return {ok:true};
  }
  function directories(){
    return db.prepare('SELECT id,name FROM folders ORDER BY rowid DESC').all();
  }
  async function create({name,pin},session) {
    validatePin(pin);
    check(typeof name==='string' && name.trim() && name.length<=60 && !/[\x00-\x1f\x7f]/.test(name),'请输入 1 至 60 字的目录名');
    name=name.trim().normalize('NFC');
    const id=identifier();
    // A random 128-bit directory ID also makes a distinct salt for each PIN.
    const hash=await hashPassword(pin,id);
    const key=session();
    check(!db.prepare('SELECT 1 FROM folders WHERE name=?').get(name),'已经有同名目录',409);
    db.prepare('INSERT INTO folders(id,name,hash) VALUES(?,?,?)').run(id,name,hash);
    grant(id,key);
    return {id};
  }
  async function unlock(id,{pin},res,session) {
    validatePin(pin);
    const row=folder.get(id);
    check(row,'目录不存在',404);
    const remaining=row.retry_at-now();
    // Count per folder, even when the caller switches IPs or browsers.
    if(pending.size>=4 || pending.has(id) || (row.failures>=5 && remaining>0)){
      res.setHeader('Retry-After',row.failures>=5 && remaining>0?Math.ceil(remaining/1000):1);
      check(false,'尝试过多，请稍后再试',429);
    }
    pending.add(id);
    try {
      if(!timingSafeEqual(await hashPassword(pin,id),row.hash)){
        const count=remaining>0?row.failures+1:1;
        db.prepare('UPDATE folders SET failures=?,retry_at=? WHERE id=?').run(count,now()+retryWindow,id);
        check(false,'目录密码错误',403);
      }
      db.prepare('UPDATE folders SET failures=0,retry_at=0 WHERE id=?').run(id);
      grant(id,session());
      return {ok:true};
    }finally{pending.delete(id)}
  }
  function list(id) {
    const files=db.prepare('SELECT id,name,created,length(bytes) AS size FROM files WHERE folder=? ORDER BY created DESC,rowid DESC').all(id);
    return {name:folder.get(id).name,files,limit:maxFolder};
  }
  function upload(id,encoded,bytes) {
    let name;
    try { name=decodeURIComponent(encoded||'').normalize('NFC') }
    catch { check(false,'文件名格式不正确') }
    check(name && name===name.trim() && name!=='.' && name!=='..' && !/[/\\\x00-\x1f\x7f]/.test(name) && Buffer.byteLength(name)<=255,'文件名不合法');
    check(bytes.length>0 && bytes.length<=shareLimit,'请上传非空文件，单个文件最大 20 MB',413);
    check(!db.prepare('SELECT 1 FROM files WHERE folder=? AND name=?').get(id,name),'目录中已有同名文件，请改名后上传',409);
    // No await between checking quotas and committing the BLOB in this single process.
    const usage=db.prepare('SELECT coalesce(sum(length(bytes)),0) AS size, count(*) AS n FROM files WHERE folder=?').get(id);
    check(usage.n<200 && usage.size+bytes.length<=maxFolder,'目录已达容量或文件数上限',507);
    const total=db.prepare('SELECT coalesce(sum(length(bytes)),0) AS size,count(*) AS n FROM files').get();
    check(total.n<10000 && total.size+bytes.length<=maxTotal,'共享文件总容量或文件数已达上限',507);
    const file=identifier();
    db.prepare('INSERT INTO files VALUES(?,?,?,?,?)').run(file,id,name,now(),bytes);
    return {id:file};
  }
  function download(id,file) {
    const row=db.prepare('SELECT name,bytes FROM files WHERE folder=? AND id=?').get(id,file);
    check(row,'文件不存在',404);
    return row;
  }
  return {directories,create,unlock,lock,authorize,list,upload,download,close:()=>db.close()};
}
