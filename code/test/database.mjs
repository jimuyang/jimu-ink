import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';

// Each fixture gets its own empty database on the MySQL server in JIMU_TEST_DB.
export async function database(t) {
  const server=process.env.JIMU_TEST_DB;
  if(!server) throw new Error('请把 JIMU_TEST_DB 设为能建库的 MySQL 地址，例如 mysql://root:密码@127.0.0.1:3306');
  const name='jimu_test_'+randomBytes(6).toString('hex');
  const admin=await mysql.createConnection(server);
  await admin.query(`CREATE DATABASE ${name}`);
  t.after(async()=>{
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  });
  const url=new URL(server);
  url.pathname='/'+name;
  return url.href;
}
