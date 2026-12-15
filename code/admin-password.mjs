import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setPassword } from './auth.mjs';

async function readPassword() {
  const input=process.stdin;
  if(!input.isTTY) {
    input.setEncoding('utf8');
    let text='';
    for await (const chunk of input) {
      text+=chunk;
      if(text.length>1024)throw new Error('密码过长');
    }
    return text.replace(/\r?\n$/,'');
  }
  const output=new Writable({write(_chunk,_encoding,done){done()}});
  const rl=createInterface({input,output,terminal:true,historySize:0});
  rl.on('SIGINT',()=>rl.close());
  try {
    process.stderr.write('设置 admin 密码（15 至 256 个字符，输入不显示）\n新密码：');
    const password=await rl.question('');
    process.stderr.write('\n再输一次：');
    if(password!==await rl.question('')) throw new Error('两次密码不一致');
    return password;
  } finally {
    rl.close();
    process.stderr.write('\n');
  }
}

process.umask(0o077);
try {
  const password=await readPassword();
  if(/[\r\n]/.test(password)) throw new Error('密码只能有一行');
  await setPassword(process.env.JIMU_DATA || join(import.meta.dirname,'data'),password);
  console.log('管理员密码已设置，旧会话已失效。请用 admin 登录 /admin。');
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
