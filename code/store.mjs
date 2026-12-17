import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import MarkdownIt from 'markdown-it';
import { connect, tableOptions } from './db.mjs';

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
// App instances share these content-addressed files. Rename keeps a half-written file out of sight.
function writeOnce(path, content) {
  if (existsSync(path)) return;
  const temporary = path+'.'+randomBytes(6).toString('hex')+'.tmp';
  writeFileSync(temporary, content, {mode:0o600, flag:'wx'});
  renameSync(temporary, path);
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

export async function publishedBlogs(url, {source=false}={}) {
  const db = connect(url);
  try {
    // A single read keeps a build consistent if a post changes while it runs.
    const [rows] = await db.query(`SELECT id,kind,live,published,liveRevision FROM entries
      WHERE kind='blog' AND live IS NOT NULL ORDER BY published DESC, seq DESC`);
    return rows.map(row=>item(row,false,source));
  } finally { await db.end() }
}

export async function openStore(db, data, apps) {
  const modules = join(data, 'modules');
  const databases = join(data, 'tools');
  const images = join(data, 'images');
  for (const path of [modules, databases, images]) mkdirSync(path, {recursive:true, mode:0o700});
  // seq takes the place of SQLite's rowid and breaks ties in insertion order.
  await db.query(`CREATE TABLE IF NOT EXISTS entries(
      id CHAR(16) PRIMARY KEY, seq BIGINT NOT NULL AUTO_INCREMENT UNIQUE, kind VARCHAR(16) NOT NULL,
      revision INT NOT NULL, draft LONGTEXT NOT NULL, live LONGTEXT, published BIGINT,
      liveRevision INT, updated BIGINT NOT NULL
    ) ${tableOptions}`);
  const conflict = '另一窗口已保存新版，请复制本次改动后刷新，避免相互覆盖';
  async function lookup(id) {
    // MySQL would compare a JSON number with the text ID as a number.
    const [[row]] = await db.execute('SELECT * FROM entries WHERE id=?', [String(id)]);
    check(row, '找不到这条内容', 404);
    return row;
  }
  async function version(input) {
    const row = await lookup(input.id);
    check(input.revision === row.revision, conflict, 409);
    return row;
  }
  async function list(admin = false) {
    const source = admin ? 'draft' : 'live';
    const [rows] = await db.query(`SELECT id,kind,published,liveRevision,
        JSON_UNQUOTE(JSON_EXTRACT(${source},'$.title')) AS title,
        JSON_UNQUOTE(JSON_EXTRACT(${source},'$.mode')) AS mode,
        JSON_UNQUOTE(JSON_EXTRACT(${source},'$.summary')) AS summary
        ${admin ? ",updated,revision,live IS NOT NULL AND draft<>live AS changed" : ''}
      FROM entries ${admin ? '' : 'WHERE live IS NOT NULL'}
      ORDER BY ${admin?'updated':'published'} DESC, seq DESC`);
    return rows;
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
    writeOnce(join(modules,module+'.mjs'),code);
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
  async function save(input) {
    const old = input.id ? await version(input) : null;
    const id = old?.id ?? randomBytes(8).toString('hex');
    const now = Date.now();
    const revision = (old?.revision||0)+1;
    const publish = input.action==='publish';
    check(publish || input.action==='draft','保存方式无效');
    const draft = prepare(input,old,publish);
    const row = {id, kind:old?.kind ?? input.kind, revision, draft, live:publish?draft:old?.live??null,
      published:publish?old?.published??now:old?.published??null,
      liveRevision:publish?revision:old?.liveRevision??null, updated:now};
    if (old) {
      // The revision check is part of the write, so two app instances cannot overwrite each other.
      const [result] = await db.execute(`UPDATE entries SET revision=?,draft=?,live=?,published=?,liveRevision=?,updated=?
        WHERE id=? AND revision=?`, [revision,draft,row.live,row.published,row.liveRevision,now,id,old.revision]);
      check(result.affectedRows, conflict, 409);
    } else {
      await db.execute(`INSERT INTO entries (id,kind,revision,draft,live,published,liveRevision,updated)
        VALUES (?,?,?,?,?,?,?,?)`, [id,row.kind,revision,draft,row.live,row.published,row.liveRevision,now]);
    }
    return item(row,true);
  }
  async function withdraw(input) {
    const row = await version(input);
    check(row.live,'尚未发布');
    const updated = Date.now();
    const [result] = await db.execute(`UPDATE entries SET live=NULL,published=NULL,liveRevision=NULL,
      revision=revision+1,updated=? WHERE id=? AND revision=?`, [updated,row.id,row.revision]);
    check(result.affectedRows, conflict, 409);
    return item({...row,live:null,published:null,liveRevision:null,revision:row.revision+1,updated},true);
  }
  async function publicImage(filename) {
    const [rows] = await db.execute(`SELECT JSON_UNQUOTE(JSON_EXTRACT(live,'$.body')) AS body FROM entries
      WHERE live IS NOT NULL AND INSTR(JSON_UNQUOTE(JSON_EXTRACT(live,'$.body')),?)>0`, [filename]);
    // A path in sample code is not a published image.
    return rows.some(({body})=>md.render(body).includes('<img src="/images/'+filename+'"'));
  }
  function saveImage(bytes) {
    const ext = bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a' ? 'png'
      : bytes.subarray(0,3).toString('hex')==='ffd8ff' ? 'jpeg'
      : /^GIF8[79]a/.test(bytes.subarray(0,6).toString()) ? 'gif'
      : bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP' ? 'webp' : '';
    check(ext,'请选择 PNG、JPEG、GIF 或 WebP 图片');
    const filename = hash(bytes)+'.'+ext;
    writeOnce(join(images,filename),bytes);
    return {url:'/images/'+filename};
  }
  async function call(id, input, preview) {
    const row = await lookup(id);
    const raw = preview ? row.draft : row.live;
    check(raw && row.kind==='tools','工具未发布',404);
    check(input.revision===(preview?row.revision:row.liveRevision),'工具已更新，请刷新后重试',409);
    const asset=JSON.parse(raw);
    check(asset.mode==='app' && asset.module,'该工具没有后端');
    const action=field(input.action,80,'操作名');
    check(action,'缺少操作名');
    const {default:handler}=await import(pathToFileURL(join(modules,asset.module+'.mjs')).href);
    check(typeof handler==='function','server.mjs 需要默认导出一个处理函数');
    // Tool databases stay SQLite files on the shared volume. Another instance may hold the lock briefly.
    const database=new DatabaseSync(join(databases, id+(preview?'.preview':'')+'.sqlite'),{timeout:3000});
    try {
      return {result:(await handler({action, input:input.input, db:database, preview}))??null};
    } finally { database.close() }
  }
  return {images, list, appNames, save, withdraw, saveImage, publicImage, call,
    read:async(id,draft=false)=>item(await lookup(id),draft)};
}
