import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { connect, tableOptions } from './db.mjs';

const derive = promisify(scrypt);
const lifetime = 12 * 60 * 60;
const windowMs = 60_000;
const digest = token => createHash('sha256').update(token).digest('hex');
const tooMany = () => Object.assign(new Error('登录尝试过多，请稍后再试'),{status:429});
export const hashPassword = (password,salt) => derive(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024});

async function createTables(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS admin(
      id TINYINT PRIMARY KEY CHECK(id=1), salt VARBINARY(16) NOT NULL, hash VARBINARY(64) NOT NULL,
      failures INT NOT NULL DEFAULT 0, reset_at BIGINT NOT NULL DEFAULT 0
    ) ${tableOptions}`);
  await db.query(`CREATE TABLE IF NOT EXISTS sessions(
      digest CHAR(64) PRIMARY KEY, expires BIGINT NOT NULL
    ) ${tableOptions}`);
}

export async function setPassword(url,password) {
  if(typeof password!=='string' || !password.trim())throw new Error('密码不能为空');
  if(Buffer.byteLength(password)>1024)throw new Error('密码输入过长');
  const salt=randomBytes(16);
  const hash=await hashPassword(password,salt);
  const db=connect(url);
  try {
    await createTables(db);
    const connection=await db.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute('INSERT INTO admin(id,salt,hash) VALUES (1,?,?) ON DUPLICATE KEY UPDATE salt=?,hash=?',[salt,hash,salt,hash]);
      await connection.query('DELETE FROM sessions');
      await connection.commit();
    } catch(error) { await connection.rollback(); throw error }
    finally { connection.release() }
  } finally { await db.end() }
}

export async function openAuth(db,{secure=false,now=Date.now}={}) {
  await createTables(db);
  const name=secure?'__Host-jimu':'jimu_session';
  const cookie=(value,age)=>`${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure?'; Secure':''}`;
  const credentials=async()=>(await db.query('SELECT salt,hash FROM admin WHERE id=1'))[0][0];
  const revoke=id=>id && db.execute('DELETE FROM sessions WHERE digest=?',[id]);
  // Bounds scrypt work in this process. The failure count lives in MySQL and covers every instance.
  let pending=false;

  function sessionId(req) {
    const pair=req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='));
    const value=pair?.slice(name.length+1);
    return value && /^[a-f0-9]{64}$/.test(value) ? digest(value) : null;
  }

  async function login(req,res,{username,password}) {
    if(pending) {
      res.setHeader('Retry-After',1);
      throw tooMany();
    }
    pending=true;
    try {
      const admin=await credentials();
      if(!admin) return false;
      // Count each check before hashing, so all instances together get five per minute.
      // MySQL assigns SET from left to right: failures still reads the old reset_at.
      const time=now();
      const [counted]=await db.execute(`UPDATE admin SET failures=IF(reset_at<=?,1,failures+1),
        reset_at=IF(reset_at<=?,?,reset_at) WHERE id=1 AND (reset_at<=? OR failures<5)`,[time,time,time+windowMs,time]);
      if(!counted.affectedRows) {
        const [[{reset_at}]]=await db.query('SELECT reset_at FROM admin WHERE id=1');
        res.setHeader('Retry-After',Math.max(1,Math.ceil((reset_at-time)/1000)));
        throw tooMany();
      }
      const valid=typeof password==='string' && Buffer.byteLength(password)<=1024;
      const hash=await hashPassword(valid?password:'',admin.salt);
      if(!timingSafeEqual(hash,admin.hash) || !valid || username!=='admin') return false;
      const token=randomBytes(32).toString('hex');
      await db.execute('DELETE FROM sessions WHERE expires<=?',[now()]);
      // A concurrent CLI password reset must invalidate in-flight logins too.
      const [issued]=await db.execute('INSERT INTO sessions SELECT ?,? FROM admin WHERE id=1 AND salt=?',
        [digest(token),now()+lifetime*1000,admin.salt]);
      if(!issued.affectedRows)return false;
      await revoke(sessionId(req));
      await db.execute('UPDATE admin SET failures=0 WHERE id=1');
      res.setHeader('Set-Cookie',cookie(token,lifetime));
      return true;
    } finally { pending=false }
  }

  async function logout(req,res) {
    await revoke(sessionId(req));
    res.setHeader('Set-Cookie',cookie('',0));
  }

  return {
    configured:async()=>!!await credentials(),
    async currentSession(req) {
      const id=sessionId(req);
      if(!id) return null;
      const [[row]]=await db.execute('SELECT 1 FROM sessions WHERE digest=? AND expires>?',[id,now()]);
      return row ? id : null;
    },
    async signedIn(req) { return !!await this.currentSession(req) },
    login, logout
  };
}
