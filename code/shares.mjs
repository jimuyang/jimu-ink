import { randomBytes, timingSafeEqual } from 'node:crypto';
import { hashPassword } from './auth.mjs';
import { check } from './store.mjs';
import { tableOptions } from './db.mjs';

export const shareLimit=20*1024*1024;
export const folderLimit=200*1024*1024;
export const siteLimit=1024*1024*1024;
const lifetime=2*60*60*1000;
const retryWindow=15*60*1000;
const identifier=()=>randomBytes(16).toString('hex');

function validatePin(pin) {
  check(typeof pin==='string' && /^[0-9]{4}$/.test(pin),'请输入 4 位数字密码');
}

export async function openShares(db,{now=Date.now,maxFolder=folderLimit,maxTotal=siteLimit}={}) {
  await db.query(`CREATE TABLE IF NOT EXISTS folders(
      id CHAR(32) PRIMARY KEY, seq BIGINT NOT NULL AUTO_INCREMENT UNIQUE, name VARCHAR(255) NOT NULL UNIQUE,
      hash VARBINARY(64) NOT NULL, failures INT NOT NULL DEFAULT 0, retry_at BIGINT NOT NULL DEFAULT 0
    ) ${tableOptions}`);
  await db.query(`CREATE TABLE IF NOT EXISTS files(
      id CHAR(32) PRIMARY KEY, seq BIGINT NOT NULL AUTO_INCREMENT UNIQUE, folder CHAR(32) NOT NULL,
      name VARCHAR(255) NOT NULL, created BIGINT NOT NULL, size INT NOT NULL, bytes LONGBLOB NOT NULL,
      UNIQUE(folder,name), FOREIGN KEY(folder) REFERENCES folders(id) ON DELETE CASCADE
    ) ${tableOptions}`);
  await db.query(`CREATE TABLE IF NOT EXISTS folder_grants(
      folder CHAR(32) NOT NULL, session CHAR(64) NOT NULL, expires BIGINT NOT NULL,
      PRIMARY KEY(folder,session)
    ) ${tableOptions}`);
  const folder=async id=>(await db.execute('SELECT name,hash,failures,retry_at FROM folders WHERE id=?',[id]))[0][0];
  // Bounds scrypt work in this process. Failure counts live in MySQL and cover every instance.
  const pending=new Set();
  // Grants die with the administrator session, including logout and password resets.
  async function grant(id,session) {
    await db.execute('DELETE FROM folder_grants WHERE expires<=?',[now()]);
    await db.execute('REPLACE INTO folder_grants VALUES (?,?,?)',[id,session,now()+lifetime]);
  }
  async function authorize(id,session) {
    const [[row]]=await db.execute('SELECT 1 FROM folder_grants WHERE folder=? AND session=? AND expires>?',[id,session,now()]);
    check(row,'请输入目录密码',403);
  }
  async function lock(id,session) {
    await db.execute('DELETE FROM folder_grants WHERE folder=? AND session=?',[id,session]);
    return {ok:true};
  }
  async function directories(){
    return (await db.query('SELECT id,name FROM folders ORDER BY seq DESC'))[0];
  }
  async function create({name,pin},session) {
    validatePin(pin);
    check(typeof name==='string' && name.trim() && name.length<=60 && !/[\x00-\x1f\x7f]/.test(name),'请输入 1 至 60 字的目录名');
    name=name.trim().normalize('NFC');
    const id=identifier();
    // A random 128-bit directory ID also makes a distinct salt for each PIN.
    const hash=await hashPassword(pin,id);
    const key=await session();
    try { await db.execute('INSERT INTO folders(id,name,hash) VALUES (?,?,?)',[id,name,hash]) }
    catch(error) { check(error.code!=='ER_DUP_ENTRY','已经有同名目录',409); throw error }
    await grant(id,key);
    return {id};
  }
  async function unlock(id,{pin},res,session) {
    validatePin(pin);
    const row=await folder(id);
    check(row,'目录不存在',404);
    if(pending.size>=4 || pending.has(id)){
      res.setHeader('Retry-After',1);
      check(false,'尝试过多，请稍后再试',429);
    }
    pending.add(id);
    try {
      // Count per folder before hashing, even when the caller switches IPs, browsers or app instances.
      const time=now();
      const [counted]=await db.execute(`UPDATE folders SET failures=IF(retry_at>?,failures+1,1),retry_at=?
        WHERE id=? AND (failures<5 OR retry_at<=?)`,[time,time+retryWindow,id,time]);
      if(!counted.affectedRows){
        res.setHeader('Retry-After',Math.ceil(((await folder(id)).retry_at-time)/1000));
        check(false,'尝试过多，请稍后再试',429);
      }
      check(timingSafeEqual(await hashPassword(pin,id),row.hash),'目录密码错误',403);
      await db.execute('UPDATE folders SET failures=0,retry_at=0 WHERE id=?',[id]);
      await grant(id,await session());
      return {ok:true};
    }finally{pending.delete(id)}
  }
  async function list(id) {
    const [files]=await db.execute('SELECT id,name,created,size FROM files WHERE folder=? ORDER BY created DESC,seq DESC',[id]);
    return {name:(await folder(id)).name,files,limit:maxFolder};
  }
  async function upload(id,encoded,bytes) {
    let name;
    try { name=decodeURIComponent(encoded||'').normalize('NFC') }
    catch { check(false,'文件名格式不正确') }
    check(name && name===name.trim() && name!=='.' && name!=='..' && !/[/\\\x00-\x1f\x7f]/.test(name) && Buffer.byteLength(name)<=255,'文件名不合法');
    check(bytes.length>0 && bytes.length<=shareLimit,'请上传非空文件，单个文件最大 20 MB',413);
    const connection=await db.getConnection();
    try {
      // Uploads from every instance queue on one MySQL lock, so the quota checks and the insert act as one step.
      const [[{locked}]]=await connection.query("SELECT GET_LOCK('jimu.shares.upload',10) AS locked");
      check(locked===1,'上传繁忙，请稍后再试',503);
      try {
        const [[taken]]=await connection.execute('SELECT 1 FROM files WHERE folder=? AND name=?',[id,name]);
        check(!taken,'目录中已有同名文件，请改名后上传',409);
        const [[usage]]=await connection.execute('SELECT COALESCE(SUM(size),0) AS size, COUNT(*) AS n FROM files WHERE folder=?',[id]);
        check(usage.n<200 && usage.size+bytes.length<=maxFolder,'目录已达容量或文件数上限',507);
        const [[total]]=await connection.query('SELECT COALESCE(SUM(size),0) AS size, COUNT(*) AS n FROM files');
        check(total.n<10000 && total.size+bytes.length<=maxTotal,'共享文件总容量或文件数已达上限',507);
        const file=identifier();
        await connection.execute('INSERT INTO files(id,folder,name,created,size,bytes) VALUES (?,?,?,?,?,?)',[file,id,name,now(),bytes.length,bytes]);
        return {id:file};
      } finally { await connection.query("SELECT RELEASE_LOCK('jimu.shares.upload')") }
    } finally { connection.release() }
  }
  async function download(id,file) {
    const [[row]]=await db.execute('SELECT name,bytes FROM files WHERE folder=? AND id=?',[id,file]);
    check(row,'文件不存在',404);
    return row;
  }
  return {directories,create,unlock,lock,authorize,list,upload,download};
}
