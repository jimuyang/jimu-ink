import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const lifetime = 12 * 60 * 60;
const windowMs = 60_000;
const digest = token => createHash('sha256').update(token).digest('hex');
export const hashPassword = (password,salt) => derive(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024});

function openDatabase(data) {
  mkdirSync(data,{recursive:true,mode:0o700});
  const db=new DatabaseSync(join(data,'auth.sqlite'));
  db.exec(`PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS admin (
      id INTEGER PRIMARY KEY CHECK(id=1), salt BLOB NOT NULL, hash BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY, expires INTEGER NOT NULL
    );`);
  return db;
}

export async function setPassword(data,password) {
  if(typeof password!=='string' || !password.trim())throw new Error('密码不能为空');
  if(Buffer.byteLength(password)>1024)throw new Error('密码输入过长');
  const salt=randomBytes(16);
  const hash=await hashPassword(password,salt);
  const db=openDatabase(data);
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT OR REPLACE INTO admin VALUES (1,?,?)').run(salt,hash);
    db.exec('DELETE FROM sessions; COMMIT');
  } finally { db.close() }
}

export function openAuth(data,{secure=false,now=Date.now}={}) {
  const db=openDatabase(data);
  const name=secure?'__Host-jimu':'jimu_session';
  const cookie=(value,age)=>`${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure?'; Secure':''}`;
  const credentials=db.prepare('SELECT salt,hash FROM admin WHERE id=1');
  const session=db.prepare('SELECT 1 FROM sessions WHERE digest=? AND expires>?');
  const revoke=db.prepare('DELETE FROM sessions WHERE digest=?');
  let failures=0, resetAt=0, pending=false;

  function sessionId(req) {
    const pair=req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='));
    const value=pair?.slice(name.length+1);
    return value && /^[a-f0-9]{64}$/.test(value) ? digest(value) : null;
  }

  async function login(req,res,{username,password}) {
    const admin=credentials.get();
    if(!admin) return false;
    // One account and one process. Bound scrypt work even behind a reverse proxy.
    if(now()>=resetAt) { failures=0; resetAt=now()+windowMs }
    if(pending || failures>=5) {
      res.setHeader('Retry-After',pending?1:Math.max(1,Math.ceil((resetAt-now())/1000)));
      throw Object.assign(new Error('登录尝试过多，请稍后再试'),{status:429});
    }
    pending=true;
    try {
      const valid=typeof password==='string' && Buffer.byteLength(password)<=1024;
      const hash=await hashPassword(valid?password:'',admin.salt);
      if(!timingSafeEqual(hash,admin.hash) || !valid || username!=='admin') {
        failures++;
        return false;
      }
      const token=randomBytes(32).toString('hex');
      db.prepare('DELETE FROM sessions WHERE expires<=?').run(now());
      // A concurrent CLI password reset must invalidate in-flight logins too.
      const issued=db.prepare('INSERT INTO sessions SELECT ?,? FROM admin WHERE salt=?')
        .run(digest(token),now()+lifetime*1000,admin.salt);
      if(!issued.changes)return false;
      revoke.run(sessionId(req));
      failures=0;
      res.setHeader('Set-Cookie',cookie(token,lifetime));
      return true;
    } finally { pending=false }
  }

  function logout(req,res) {
    revoke.run(sessionId(req));
    res.setHeader('Set-Cookie',cookie('',0));
  }

  return {
    configured:()=>!!credentials.get(),
    currentSession(req) {
      const id=sessionId(req);
      return id && session.get(id,now()) ? id : null;
    },
    signedIn(req) { return !!this.currentSession(req) },
    login, logout, close:()=>db.close()
  };
}
