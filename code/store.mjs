import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: false });
export const escapeHtml = md.utils.escapeHtml;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const maxFile = 8 * 1024 * 1024;
export function check(value, message, status = 400) {
  if (!value) throw Object.assign(new Error(message), { status });
}
function field(value, limit, label) {
  const s = String(value ?? '').trim();
  check(s.length <= limit, `${label}最多 ${limit} 字`);
  return s;
}

function item(row, draft, source = false) {
  const raw = draft ? row.draft : row.live;
  check(raw, '内容未发布或已撤回', 404);
  const {body, ...fields} = JSON.parse(raw);
  const markup=md.render(body);
  const heading='<h1>'+escapeHtml(fields.title)+'</h1>\n';
  return {
    ...fields, id:row.id, kind:row.kind, published:row.published,
    revision:draft ? row.revision : row.liveRevision,
    ...((draft || source) && {body}),
    ...(draft && {changed:!!row.live && row.live!==row.draft, updated:row.updated}),
    markup:markup.startsWith(heading) ? markup.slice(heading.length) : markup
  };
}

export function publishedBlogs(data, {source=false}={}) {
  const db = new DatabaseSync(join(data,'site.sqlite'),{readOnly:true});
  try {
    // A single read keeps a build consistent if a post changes while it runs.
    return db.prepare(`SELECT id,kind,live,published,liveRevision FROM entries
      WHERE kind='blog' AND live IS NOT NULL ORDER BY published DESC, rowid DESC`).all()
      .map(row=>item(row,false,source));
  } finally { db.close() }
}

export function openStore(data, apps) {
  const modules = join(data, 'modules');
  const databases = join(data, 'tools');
  const images = join(data, 'images');
  for (const path of [modules, databases, images]) mkdirSync(path, {recursive:true, mode:0o700});
  const db = new DatabaseSync(join(data, 'site.sqlite'));
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS entries(
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, revision INTEGER NOT NULL,
      draft TEXT NOT NULL, live TEXT, published INTEGER,
      liveRevision INTEGER, updated INTEGER NOT NULL
    );`);
  function lookup(id) {
    const row = db.prepare('SELECT * FROM entries WHERE id=?').get(id);
    check(row, '找不到这条内容', 404);
    return row;
  }
  function version(input) {
    const row = lookup(input.id);
    check(input.revision === row.revision, '另一窗口已保存新版，请复制本次改动后刷新，避免相互覆盖', 409);
    return row;
  }
  function list(admin = false) {
    const source = admin ? 'draft' : 'live';
    return db.prepare(`SELECT id,kind,published,liveRevision,
        json_extract(${source},'$.title') AS title,
        json_extract(${source},'$.mode') AS mode,
        json_extract(${source},'$.summary') AS summary
        ${admin ? ",updated,revision,live IS NOT NULL AND draft<>live AS changed" : ''}
      FROM entries ${admin ? '' : 'WHERE live IS NOT NULL'}
      ORDER BY ${admin?'updated':'published'} DESC, rowid DESC`).all();
  }
  const isFile = path => lstatSync(path, {throwIfNoEntry:false})?.isFile();
  function appNames() {
    if (!existsSync(apps)) return [];
    return readdirSync(apps,{withFileTypes:true})
      .filter(d=>d.isDirectory() && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(d.name))
      .filter(d=>['index.html','server.mjs'].every(name=>isFile(join(apps,d.name,name))))
      .map(d=>d.name).sort();
  }
  // Only the owner can install server code on disk. Never take a module or its hash from a form.
  function snapshot(name) {
    check(appNames().includes(name), '请在 apps 下放入 index.html 和 server.mjs，再重新载入应用');
    const read = file => {
      const path = join(apps, name, file);
      check(lstatSync(path).size<=maxFile, '应用单个文件不能超过 8 MB');
      const content = readFileSync(path,'utf8');
      check(content.trim(), file+' 不能为空');
      return content;
    };
    const html = read('index.html');
    const code = read('server.mjs');
    const module = hash(code);
    const file = join(modules,module+'.mjs');
    if (!existsSync(file)) writeFileSync(file,code,{flag:'wx',mode:0o600});
    return {app:name,html,module};
  }
  function prepare(input, old, publish) {
    const {kind} = input;
    check(['blog','tools'].includes(kind) && (!old || kind===old.kind), '栏目无效');
    const post = {
      title:field(input.title,100,'标题'),
      summary:field(input.summary,240,'简介'),
      body:String(input.body ?? ''),
      mode:kind==='blog' ? 'markdown' : input.mode
    };
    check(post.title,'请填写标题');
    check(post.body.length<=200000,'正文最多 20 万字符');
    if (post.mode==='markdown') {
      check(kind==='blog','工具需要选择发布方式');
      if (publish) check(post.body.trim(),'发布前请填写正文');
    } else if (post.mode==='link') {
      post.link=field(input.link,2048,'地址');
      if (publish || post.link) {
        const url=URL.parse(post.link);
        check(url && ['https:','http:'].includes(url.protocol) && !url.username && !url.password,
          '请填写不含账号信息的 HTTP 或 HTTPS 地址');
        post.link=url.href;
      }
    } else if (post.mode==='html') {
      post.html=String(input.html??'');
      check(Buffer.byteLength(post.html)<=maxFile,'HTML 文件不能超过 8 MB');
      post.filename=field(input.filename,255,'文件名');
      if (publish) check(post.html.trim(),'请选择一个能独立运行的 HTML 文件');
    } else if (post.mode==='app') {
      const previous=old && JSON.parse(old.draft);
      if (input.app && previous?.app===input.app && !input.reloadApp) {
        Object.assign(post,{app:previous.app,html:previous.html,module:previous.module});
      } else if (input.app) Object.assign(post,snapshot(input.app));
      if (publish) check(post.app,'请选择本机应用');
    } else check(false,'不支持的工具类型');
    return JSON.stringify(post);
  }
  function save(input) {
    const old = input.id ? version(input) : null;
    const id = old?.id ?? randomBytes(8).toString('hex');
    const now = Date.now();
    const revision = (old?.revision||0)+1;
    const publish = input.action==='publish';
    check(publish || input.action==='draft','保存方式无效');
    const draft = prepare(input,old,publish);
    db.prepare(`INSERT OR REPLACE INTO entries
      (id,kind,revision,draft,live,published,liveRevision,updated) VALUES (?,?,?,?,?,?,?,?)`)
      .run(id,input.kind,revision,draft,publish?draft:old?.live??null,
        publish?old?.published??now:old?.published??null,publish?revision:old?.liveRevision??null,now);
    return item(lookup(id),true);
  }
  function withdraw(input) {
    const row = version(input);
    check(row.live,'尚未发布');
    db.prepare(`UPDATE entries SET live=NULL,published=NULL,liveRevision=NULL,
      revision=revision+1,updated=? WHERE id=?`).run(Date.now(),row.id);
    return item(lookup(row.id),true);
  }
  const liveImages = db.prepare(`SELECT json_extract(live,'$.body') AS body FROM entries
    WHERE live IS NOT NULL AND instr(json_extract(live,'$.body'),?)>0`);
  function publicImage(filename) {
    // A path in sample code is not a published image.
    for (const {body} of liveImages.iterate(filename)) {
      if(md.render(body).includes('<img src="/images/'+filename+'"'))return true;
    }
    return false;
  }
  function saveImage(bytes) {
    const ext = bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a' ? 'png'
      : bytes.subarray(0,3).toString('hex')==='ffd8ff' ? 'jpeg'
      : /^GIF8[79]a/.test(bytes.subarray(0,6).toString()) ? 'gif'
      : bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP' ? 'webp' : '';
    check(ext,'请选择 PNG、JPEG、GIF 或 WebP 图片');
    const filename = hash(bytes)+'.'+ext;
    const path=join(images,filename);
    if (!existsSync(path)) writeFileSync(path,bytes,{mode:0o600,flag:'wx'});
    return {url:'/images/'+filename};
  }
  async function call(id, input, preview) {
    const row = lookup(id);
    const raw = preview ? row.draft : row.live;
    check(raw && row.kind==='tools','工具未发布',404);
    check(input.revision===(preview?row.revision:row.liveRevision),'工具已更新，请刷新后重试',409);
    const asset=JSON.parse(raw);
    check(asset.mode==='app' && asset.module,'该工具没有后端');
    const action=field(input.action,80,'操作名');
    check(action,'缺少操作名');
    const {default:handler}=await import(pathToFileURL(join(modules,asset.module+'.mjs')).href);
    check(typeof handler==='function','server.mjs 需要默认导出一个处理函数');
    const database=new DatabaseSync(join(databases, id+(preview?'.preview':'')+'.sqlite'));
    try {
      return {result:(await handler({action, input:input.input, db:database, preview}))??null};
    } finally { database.close() }
  }
  return {images, list, appNames, save, withdraw, saveImage, publicImage, call,
    read:(id,draft=false)=>item(lookup(id),draft), close:()=>db.close()};
}
