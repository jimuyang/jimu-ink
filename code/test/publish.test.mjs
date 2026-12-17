import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSite} from '../server.mjs';
import {buildBlog} from '../build-blog.mjs';
import {exportBlog} from '../export-blog.mjs';
import {setPassword} from '../auth.mjs';
import {database} from './database.mjs';

async function site(t) {
  const db=await database(t);
  const dir=mkdtempSync(join(tmpdir(),'jimu-test-'));
  const apps=join(dir,'apps');
  const data=join(dir,'data');
  const password=randomBytes(24).toString('hex');
  await setPassword(db,password);
  let server,origin,cookie;
  async function start() {
    server=await createSite({db,data,apps});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
  }
  async function stop() {
    server.close();
    await once(server,'close');
  }
  await start();
  t.after(async()=>{ await stop(); rmSync(dir,{recursive:true,force:true}) });
  const login=await fetch(origin+'/api/auth/login',{
    method:'POST',headers:{'X-Jimu':'1',Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({username:'admin',password})
  });
  assert.equal(login.status,200);
  cookie=login.headers.get('set-cookie').split(';')[0];
  async function api(path,input,expected=200) {
    const response=await fetch(origin+'/api/'+path,{
      headers:{'X-Jimu':'1',Origin:origin,'Content-Type':'application/json',
        ...(path.startsWith('admin/') && {Cookie:cookie})},
      method:input===undefined?'GET':'POST',
      body:Buffer.isBuffer(input)?input:JSON.stringify(input)
    });
    const result=await response.json();
    assert.equal(response.status,expected,JSON.stringify(result).slice(0,250));
    return result;
  }
  const blog=join(dir,'blog');
  return {apps,origin,api,blog,cookie,archive:()=>exportBlog({db,data,output:blog}),build:()=>buildBlog({db,data,output:join(dir,'dist')}),
    restart:async()=>{await stop();await start()}};
}

test('blog: markdown, preview, revision conflict, restart, withdraw and republish', async t=>{
  const {api,restart}=await site(t);
  assert.deepEqual(await api('entries'),[]);
  const draft=await api('admin/save',{kind:'blog',title:'第一篇',action:'draft',
    body:'# 小标题\n\n- one\n- two\n\n```js\nalert(0)\n```\n\n|a|b|\n|--|--|\n|1|2|\n\n<script>alert(0)</script>'});
  const path='entries/'+draft.id;
  for(const tag of ['h1','ul','code','table'])assert.match(draft.markup,new RegExp('<'+tag));
  assert(!draft.markup.includes('<script>'));
  assert.deepEqual(await api('entries'),[]);
  await api(path,undefined,404);
  const live=await api('admin/save',{...draft,action:'publish'});
  const v2=await api('admin/save',{...live,title:'新标题',body:'编辑中',action:'draft'});
  assert(v2.changed);
  await api('admin/save',{...live,title:'冲突',action:'publish'},409);
  await restart();
  assert.equal((await api('entries'))[0].title,'第一篇');
  assert.equal((await api(path)).markup,draft.markup);
  assert.equal((await api(path)).published,live.published);
  assert.equal((await api('admin/'+path)).title,'新标题');
  const update=await api('admin/save',{...v2,action:'publish'});
  assert.equal((await api(path)).title,'新标题');
  assert.equal(live.published,update.published);
  const withdrawn=await api('admin/withdraw',update);
  await api(path,undefined,404);
  assert.equal((await api('admin/entries')).length,1);
  const again=await api('admin/save',{...withdrawn,action:'publish'});
  assert.equal(again.id,draft.id);
});
test('tools: HTML and existing URLs, validation, data visible only after publishing',async t=>{
  const {api}=await site(t);
  const base={kind:'tools',title:'工具',action:'publish'};
  const tool=await api('admin/save',{...base,mode:'html',html:'<button>运行</button>',filename:'app.html'});
  assert.equal((await api('entries/'+tool.id)).html,'<button>运行</button>');
  assert.equal((await api('entries'))[0].html,undefined);
  const link=await api('admin/save',{...base,mode:'link',link:'http://127.0.0.1:4567/'});
  assert.equal((await api('entries/'+link.id)).link,'http://127.0.0.1:4567/');
  for (const input of [{mode:'html'},{mode:'link',link:'javascript:noop()'},{mode:'app',app:'unknown'},{mode:'markdown'}]){
    await api('admin/save',{...base,...input},400);
  }
  await api('entries/'+tool.id+'/call',{revision:1,action:'ping'},400);
});
test('trusted tool snapshots keep preview database and published versions apart',async t=>{
  const {api,apps}=await site(t);
  const dir=join(apps,'unit');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'index.html'),'<button>go</button>');
  const put=v=>writeFileSync(join(dir,'server.mjs'),`export default ({db, preview, action})=>{
    db.exec("create table if not exists demo(n integer)");
    if (action==="inc")db.exec("insert into demo values (1)");
    return [${v},preview,db.prepare("select count(*) as n from demo").get().n];
  }`);
  put(1);
  assert.deepEqual(await api('admin/apps'),['unit']);
  const tool=await api('admin/save',{kind:'tools',title:'T',mode:'app',app:'unit',action:'publish'});
  const call='entries/'+tool.id+'/call';
  assert.deepEqual((await api('admin/'+call,{action:'inc',revision:1})).result,[1,true,1]);
  assert.deepEqual((await api(call,{action:'get',revision:1})).result,[1,false,0]);
  assert.deepEqual((await api(call,{action:'inc',revision:1})).result,[1,false,1]);
  put(2);
  const draft=await api('admin/save',{...tool,reloadApp:true,action:'draft'});
  assert.deepEqual((await api('admin/'+call,{action:'get',revision:2})).result,[2,true,1]);
  assert.deepEqual((await api(call,{action:'get',revision:1})).result,[1,false,1]);
  const latest=await api('admin/save',{...draft,action:'publish'});
  assert.deepEqual((await api(call,{action:'get',revision:3})).result,[2,false,1]);
  await api(call,{action:'inc',revision:1},409);
  await api('admin/withdraw',latest);
  await api(call,{action:'get',revision:3},404);
});
test('local access boundaries and blog images',async t=>{
  const {origin,api,cookie}=await site(t);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const img=await api('admin/images',png);
  const getImage=()=>fetch(origin+img.url);
  assert.equal((await getImage()).status,404);
  const res=await fetch(origin+img.url,{headers:{cookie}});
  assert.equal(res.headers.get('content-type'),'image/png');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),png);
  const example=await api('admin/save',{kind:'blog',title:'Example',action:'publish',body:'    ![pic]('+img.url+')'});
  assert.equal((await getImage()).status,404);
  const live=await api('admin/save',{...example,action:'publish',body:'![pic]('+img.url+')'});
  assert.equal((await getImage()).status,200);
  const draft=await api('admin/save',{...live,action:'draft',body:'Revised'});
  assert.equal((await getImage()).status,200);
  await api('admin/withdraw',draft);
  assert.equal((await getImage()).status,404);
  await api('admin/images',Buffer.from('hello'),400);
  assert.equal((await fetch(origin+'/api/admin/entries')).status,403);
  assert.equal((await fetch(origin+'/api/admin/save',{method:'POST',headers:{Origin:'null','X-Jimu':'1'}})).status,403);
  assert.equal((await fetch(origin+'/data/site.sqlite')).status,404);
  assert.equal((await fetch(origin+'/server.mjs')).status,404);
});
test('each static release includes only live blog pages and their images',async t=>{
  const {api,build}=await site(t);
  const image=await api('admin/images',Buffer.from('GIF89a-test'));
  const other=await api('admin/images',Buffer.from('GIF89a-private'));
  const live=await api('admin/save',{kind:'blog',action:'publish',title:'博客 & 标题',
    summary:'<script>no</script>',body:`# 博客 & 标题\n\n**公开**\n\n![示意图](${image.url})`});
  const draft=await api('admin/save',{...live,action:'draft',title:'新标题',body:`![草稿](${other.url})`});
  await api('admin/save',{kind:'blog',action:'draft',title:'另一篇草稿'});
  await api('admin/save',{kind:'tools',action:'publish',title:'本机工具',mode:'html',html:'LOCAL'});
  const first=await build();
  assert.equal(first.count,1);
  assert.equal(first.images,1);
  const files=readdirSync(first.directory,{recursive:true}).sort();
  assert.deepEqual(files,['blog','blog/'+live.id,'blog/'+live.id+'/index.html',
    'images',image.url.slice(1),'index.html','post.css'].sort());
  const home=readFileSync(join(first.directory,'index.html'),'utf8');
  const page=readFileSync(join(first.directory,'blog',live.id,'index.html'),'utf8');
  assert(home.includes('href="/blog/'+live.id+'/"'));
  assert.match(page,/<strong>公开<\/strong>/);
  assert.equal(page.match(/<h1\b/g).length,1);
  assert(page.includes('博客 &amp; 标题'));
  assert(page.includes(image.url));
  assert.doesNotMatch(home+page,/新标题|草稿|本机工具|\/api\/|site\.js|<script>no/);
  await api('admin/withdraw',draft);
  const next=await build();
  assert.notEqual(first.directory,next.directory);
  assert.deepEqual(readdirSync(next.directory).sort(),['index.html','post.css']);
  assert.equal(readFileSync(join(first.directory,'index.html'),'utf8'),home);
});
test('Markdown source keeps indentation and unresolved images block export',async t=>{
  const {api,build}=await site(t);
  const body='    first line\n\n![image](./local.png)\n';
  const post=await api('admin/save',{kind:'blog',action:'publish',title:'导入',body});
  assert.equal(post.body,body);
  assert.match(post.markup,/<pre><code>first line/);
  await assert.rejects(build(),/插入图片/);
});

test('Git export follows live Markdown and referenced images, even with a newer draft',async t=>{
  const {api,blog,archive}=await site(t);
  const image=await api('admin/images',Buffer.from('GIF89a-live'));
  const unused=await api('admin/images',Buffer.from('GIF89a-draft'));
  const body=`    keep indentation\n\n![pic](${image.url})\n`;
  const post=await api('admin/save',{kind:'blog',title:'Article "A"',body,action:'publish'});
  const draft=await api('admin/save',{...post,title:'Private title',body:`![private](${unused.url})`,action:'draft'});
  await api('admin/save',{kind:'blog',title:'Private article',action:'draft'});
  await api('admin/save',{kind:'tools',mode:'html',title:'Tool',html:'<p>Private</p>',action:'publish'});
  assert.deepEqual(await archive(),{count:1,images:1,stale:[]});
  const doc=post.id+'.md',file=join(blog,doc);
  const list=readdirSync(blog,{recursive:true}).sort();
  assert.deepEqual(list,[doc,'images',image.url.slice(1)].sort());
  const text=readFileSync(file,'utf8');
  assert.ok(text.includes('title: '+JSON.stringify(post.title)));
  assert.ok(text.endsWith(body.replace('/images/','images/')));
  assert.doesNotMatch(text,/Private|private/);
  assert.equal(readFileSync(join(blog,image.url.slice(1)),'utf8'),'GIF89a-live');
  assert.equal((await api('entries/'+post.id)).body,undefined);
  assert.deepEqual((await archive()).stale,[]);
  const newer=await api('admin/save',{...draft,action:'publish',title:'Updated',body:'Revised'});
  assert.deepEqual((await archive()).stale,[image.url.slice(1)]);
  assert.match(readFileSync(file,'utf8'),/Revised/);
  await api('admin/withdraw',newer);
  assert.deepEqual((await archive()).stale.sort(),[doc,image.url.slice(1)].sort());
  assert.match(readFileSync(file,'utf8'),/Revised/);
});
test('homepage footer shows the ICP filing number only when configured',async t=>{
  await assert.rejects(createSite({icp:'<b>京ICP备00000000号</b>'}),/JIMU_ICP/);
  async function home(icp) {
    const dir=mkdtempSync(join(tmpdir(),'jimu-test-'));
    const server=await createSite({db:await database(t),data:join(dir,'data'),apps:join(dir,'apps'),icp});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(async()=>{ server.close(); await once(server,'close'); rmSync(dir,{recursive:true,force:true}) });
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/');
    assert.equal(response.status,200);
    return response.text();
  }
  const html=await home('京ICP备00000000号-1');
  assert.ok(html.includes('<footer><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">京ICP备00000000号-1</a></footer>'));
  assert.doesNotMatch(await home(),/<footer|beian|<!-- icp -->/);
});
