import mysql from 'mysql2/promise';

// Binary collation compares text exactly, as SQLite did: case, accents and spaces all count.
export const tableOptions = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin';

// Every app instance opens its own pool to the same database.
export function connect(url) {
  if (!url) throw new Error('请设置 JIMU_DB，例如 mysql://jimu:密码@127.0.0.1:3306/jimu');
  return mysql.createPool({ uri: url, decimalNumbers: true });
}
