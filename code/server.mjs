import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect } from './db.mjs';
import { openStore, check, maxFile } from './store.mjs';
import { openAuth } from './auth.mjs';
import { openShares, shareLimit } from './shares.mjs';

const root = import.meta.dirname;
const pages = new Map([
  ['/','index.html'], ['/index.html','index.html'], ['/admin','admin.html'], ['/admin/','admin.html'],
  ['/admin.js','admin.js'], ['/admin.css','admin.css'], ['/site.js','site.js'], ['/post.css','post.css'],
  ['/admin/login','login.html'], ['/login.js','login.js'],
  ['/admin/share','share.html'], ['/share.js','share.js'], ['/share.css','share.css']
]);
const types = {html:'text/html',css:'text/css',js:'text/javascript'};
const icpNumber = /^\p{Script=Han}ICP备\d{6,12}号(?:-\d{1,3})?$/u;
async function content(req, limit) {
  check(Number(req.headers['content-length']||0)<=limit,'文件太大',413);
  const chunks=[];
  let total=0;
  for await (const chunk of req) {
    total+=chunk.length;
    check(total<=limit,'请求太大',413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function createSite({db:url,data=join(root,'data'),apps=join(root,'apps'),origin:publicOrigin,icp,now}={}) {
  const external=publicOrigin ? new URL(publicOrigin) : null;
  const secure=external?.protocol==='https:';
  // Plain HTTP is only for trying the containers on this computer.
  const loopback=external?.protocol==='http:' && ['localhost','127.0.0.1'].includes(external.hostname);
  if(external && (!(secure || loopback) || external.origin!==publicOrigin)) {
    throw new Error('JIMU_ORIGIN 必须是完整的 HTTPS 来源，例如 https://jimu.ink；本机试用容器时可用 http://localhost:8080');
  }
  if(icp && !icpNumber.test(icp)) throw new Error('JIMU_ICP 必须是网站备案号，例如 京ICP备00000000号-1');
  // The number pattern admits no markup, so it goes into the page unescaped.
  const footer=icp ? `<footer><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">${icp}</a></footer>` : '';
  const db=connect(url);
  let store,auth,shares;
  try {
    store=await openStore(db,data,apps);
    auth=await openAuth(db,{secure,now});
    shares=await openShares(db,{now});
  } catch(error) { await db.end(); throw error }
  const server=createServer(async (req,res)=>{
    const send = (status,type,body) => {
      res.writeHead(status,{'Content-Type':type,'Content-Length':Buffer.byteLength(body)});
      res.end(body);
    };
    const json=(object,status=200)=>send(status,'application/json; charset=utf-8',JSON.stringify(object));
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'self'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; base-uri 'none'");
    try {
      // Load balancers and Docker probe instances directly, without the public host name.
      if(req.method==='GET' && req.url==='/healthz') {
        await db.query('SELECT 1');
        return send(200,'text/plain; charset=utf-8','ok');
      }
      const port=req.socket.localPort, host=req.headers.host;
      if(external) {
        check(host===external.host && req.headers['x-forwarded-proto']===external.protocol.slice(0,-1),'站点来源无效',403);
      } else {
        check([`127.0.0.1:${port}`,`localhost:${port}`].includes(host),'仅本机访问',403);
      }
      const origin=external?.origin || 'http://'+host;
      const {pathname:path,search}=new URL(req.url,origin);
      if(req.method==='GET' && pages.has(path)){
        const name=pages.get(path);
        if(name==='share.html' && !await auth.signedIn(req)) {
          res.writeHead(303,{Location:'/admin/login?next=share'});
          return res.end();
        }
        if(name.startsWith('share.')) {
          check(await auth.signedIn(req),'请先登录',401);
          res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; form-action 'none'; object-src 'none'; base-uri 'none'");
        }
        if(name==='admin.html' || name==='login.html') {
          const signedIn=await auth.signedIn(req);
          if((name==='admin.html')!==signedIn) {
            const location=signedIn && search==='?next=share'?'/admin/share':(signedIn?'/admin':'/admin/login')+search;
            res.writeHead(303,{Location:location});
            return res.end();
          }
          if(!signedIn) {
            res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; form-action 'none'; object-src 'none'; base-uri 'none'");
            const html=await readFile(join(root,name),'utf8');
            return send(200,'text/html; charset=utf-8',html.replace('data-ready="false"',`data-ready="${await auth.configured()}"`));
          }
        }
        if(name==='admin.js')check(await auth.signedIn(req),'请先登录',401);
        if(name==='index.html') {
          const html=await readFile(join(root,name),'utf8');
          return send(200,'text/html; charset=utf-8',html.replace('<!-- icp -->',()=>footer));
        }
        return send(200,types[name.split('.').at(-1)]+'; charset=utf-8',await readFile(join(root,name)));
      }
      const image=path.match(/^\/images\/([0-9a-f]{64}\.(png|jpeg|gif|webp))$/);
      if(image && req.method==='GET') {
        check(await auth.signedIn(req) || await store.publicImage(image[1]),'文件不存在',404);
        return send(200,'image/'+image[2],await readFile(join(store.images,image[1])));
      }
      check(path.startsWith('/api/'),'没有此页面',404);
      // Sandboxed tools and other sites must not be able to operate the editor.
      check(req.headers['x-jimu']==='1' && (!req.headers.origin || req.headers.origin===origin),'请求来源无效',403);
      const isEditor=path.startsWith('/api/admin/');
      const authorize=async()=>{
        if(!isEditor)return;
        const session=await auth.currentSession(req);
        check(session,'登录已过期，请重新登录',401);
        return session;
      };
      const session=await authorize();
      const directories=path==='/api/admin/shares';
      const share=path.match(/^\/api\/admin\/shares\/([a-f0-9]{32})\/(unlock|lock|files)(?:\/([a-f0-9]{32}))?$/);
      if(share && share[3])check(share[2]==='files','文件不存在',404);
      const target=path.match(/^\/api\/(?:admin\/)?entries\/([a-f0-9]{16})(\/call)?$/);
      if(req.method==='GET'){
        if(directories)return json(await shares.directories());
        if(share?.[2]==='files'){
          await shares.authorize(share[1],session);
          if(!share[3])return json(await shares.list(share[1]));
          const {name,bytes}=await shares.download(share[1],share[3]);
          res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)));
          res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
          return send(200,'application/octet-stream',bytes);
        }
        if(path==='/api/admin/session') return json({username:'admin'});
        if(path==='/api/entries'){
          const entries=await store.list();
          if(search==='?section=tools' && await auth.signedIn(req)){
            entries.unshift({kind:'tools',title:'共享文件',summary:'仅自己可用',internal:'/admin/share'});
          }
          return json(entries);
        }
        if(path==='/api/admin/entries') return json(await store.list(true));
        if(path==='/api/admin/apps') return json(store.appNames());
        if(target && !target[2]) return json(await store.read(target[1],isEditor));
      }
      if(req.method==='POST'){
        check(req.headers.origin===origin,'请求来源无效',403);
        if(share?.[2]==='files' && !share[3]){
          await shares.authorize(share[1],session);
          const bytes=await content(req,shareLimit);
          await shares.authorize(share[1],await authorize());
          return json(await shares.upload(share[1],req.headers['x-file-name'],bytes),201);
        }
        const upload=path==='/api/admin/images';
        if(!upload)check(req.headers['content-type']?.split(';')[0]==='application/json','需要 JSON 请求');
        const limit=upload ? maxFile : directories || share || path.startsWith('/api/auth/') ? 4096 : target ? 1024*1024 : 20*1024*1024;
        const raw=await content(req,limit);
        // An upload can outlive the session that started it.
        await authorize();
        if(upload)return json(store.saveImage(raw));
        let input;
        try{ input=JSON.parse(raw.toString('utf8')) }catch{ check(false,'请求格式有误') }
        check(input && typeof input==='object' && !Array.isArray(input),'请求格式有误');
        if(directories)return json(await shares.create(input,authorize),201);
        if(share?.[2]==='unlock')return json(await shares.unlock(share[1],input,res,authorize));
        if(share?.[2]==='lock')return json(await shares.lock(share[1],session));
        if(path==='/api/auth/login'){
          check(await auth.login(req,res,input),'账号或密码错误',401);
          return json({username:'admin'});
        }
        if(path==='/api/auth/logout'){
          await auth.logout(req,res);
          return json({ok:true});
        }
        if(path==='/api/admin/save') return json(await store.save(input));
        if(path==='/api/admin/withdraw') return json(await store.withdraw(input));
        if(target?.[2])return json(await store.call(target[1],input,isEditor));
      }
      check(false,'找不到此接口',404);
    }catch(error){
      const status=error.status || (error.code==='ENOENT'?404:500);
      if(status===500)console.error(error.name, error.code || 'request failed');
      if(!res.headersSent)json({error:error.status?error.message:status===404?'文件不存在':'处理失败，请检查本机服务或工具代码'},status);
    }
  });
  server.on('close',()=>db.end());
  return server;
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  process.umask(0o077);
  const server=await createSite({db:process.env.JIMU_DB,data:process.env.JIMU_DATA,apps:process.env.JIMU_APPS,
    origin:process.env.JIMU_ORIGIN,icp:process.env.JIMU_ICP?.trim()});
  // Finish requests in flight before exiting, so restarting one container drops nothing.
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>server.close());
  server.listen(Number(process.env.PORT||4178),process.env.JIMU_LISTEN||'127.0.0.1',()=>{
    const url=process.env.JIMU_ORIGIN || 'http://127.0.0.1:'+server.address().port;
    console.log('积木  '+url+'/');
    console.log('发布后台  '+url+'/admin');
  });
}
