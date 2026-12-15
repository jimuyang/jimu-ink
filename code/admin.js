const $ = id=>document.getElementById(id);
const {node,request,date,url} = Jimu;
const api = '/api/admin/';
const query = new URLSearchParams(location.search);
const labels = {blog:'博客',tools:'工具'};
let rows = [], filter='all', record, mode='html', source='', filename='', reloadApp=false;
let dirty=false, busy=false, noticeTimer;
const local=location.protocol==='http:';

function notify(text, error=false) {
  clearTimeout(noticeTimer);
  const el=$(error?'error':'toast');
  $(error?'toast':'error').hidden=true;
  el.textContent=text;
  el.hidden=false;
  noticeTimer=setTimeout(()=>{el.hidden=true},error?6000:2400);
}
function report(error) {
  if(error.status!==401)return notify(error.message || '操作失败',true);
  if(!dirty)return location.replace('/admin/login'+location.search);
  if($('reader').open)$('reader').close();
  if(!$('reauth').open)$('reauth').showModal();
}
$('reauth').oncancel=event=>event.preventDefault();
$('discard').onclick=()=>{
  if(!confirm('确定放弃本页未保存的修改？'))return;
  dirty=false;
  location.replace('/');
};
$('logout').onclick=async()=>{
  if(busy || (dirty && !confirm('退出将放弃未保存的修改，确定退出？')))return;
  lock(true);
  try {
    await request('/api/auth/logout',{});
    dirty=false;
    location.replace('/admin/login');
  } catch(error) { lock(false); report(error) }
};
function status(post) {
  return !post.published ? '草稿' : post.changed ? '有修改' : '已发布';
}
function drawList() {
  const body=$('rows');
  body.replaceChildren();
  const q=$('search').value.trim().toLowerCase();
  for(const post of rows){
    if(filter!=='all' && filter!==post.kind)continue;
    if($('state').value && $('state').value!==status(post))continue;
    if(!post.title.toLowerCase().includes(q))continue;
    const row=node('div',undefined,'row');
    const info=node('a',undefined,'info');
    info.href='/admin?edit='+post.id;
    info.append(node('strong',post.title),node('small',labels[post.kind]+' · '+date(post.updated)+' 更新'));
    const badge=node('span',status(post),'badge '+(!post.published?'':post.changed?'changed':'online'));
    const controls=node('div',undefined,'actions');
    const edit=node('a','编辑','btn');
    edit.href=info.href;
    if(post.published) {
      const link=node('a','查看 ↗');
      link.href=url(post); link.target='_blank'; link.rel='noopener';
      controls.append(link);
    }
    controls.append(edit);
    row.append(info,badge,controls);
    body.append(row);
  }
  $('empty').hidden=rows.length>0;
  if(rows.length && !body.children.length)body.append(node('p','没有匹配的内容','notice'));
}
async function loadList() {
  rows=await request(api+'entries');
  drawList();
}
for(const button of $('kinds').children)button.onclick=()=>{
  filter=button.dataset.kind;
  for(const option of $('kinds').children)option.setAttribute('aria-pressed',String(button===option));
  drawList();
};
$('state').onchange=drawList;
$('search').oninput=drawList;

function setMode(value) {
  mode=value;
  for(const button of document.querySelectorAll('[data-mode]'))
    button.setAttribute('aria-pressed',String(value===button.dataset.mode));
  for(const el of document.querySelectorAll('[data-field]'))el.hidden=el.dataset.field!==value;
}
function changed() {
  dirty=true;
  $('status').textContent='尚未保存';
  $('count').textContent=$('body').value.trim().length+' 字符';
}
function saved(post) {
  record=post;
  dirty=reloadApp=false;
  $('live').hidden=!post.published;
  $('publish').textContent=post.published?'更新发布':local?'发布到本机':'发布';
  $('open-live').href=url(post);
  $('status').textContent=post.changed?'草稿已保存，前台仍显示已发布版本':post.published?'已发布':post.id?'草稿已保存':'⌘ S 保存草稿';
  $('count').textContent=post.body.trim().length+' 字符';
  if(post.id)history.replaceState(null,'','/admin?edit='+post.id);
}
async function scan(selected) {
  const apps=await request(api+'apps');
  $('app').replaceChildren(new Option(apps.length?'请选择本机应用':'未找到可用应用',''));
  for(const name of apps)$('app').add(new Option(name,name));
  if(selected && !apps.includes(selected))$('app').add(new Option(selected+'（仅存快照）',selected));
  $('app').value=selected;
}
async function edit(post) {
  const blog=post.kind==='blog';
  $('library').hidden=true;
  $('editor').hidden=false;
  $('kind').textContent=(post.id?'编辑':blog?'写':'添加')+labels[post.kind];
  $('title').placeholder=blog?'文章标题':'工具名称';
  $('body').placeholder=blog?'开始写作，或导入 Markdown 文件…':'工具的使用方法或说明（选填，支持 Markdown）';
  $('format').textContent=blog?'Markdown':'工具说明';
  $('tool').hidden=blog;
  for(const key of ['title','summary','body','link'])$(key).value=post[key]||'';
  if(!blog) {
    await scan(post.app||'');
    setMode(post.mode||'html');
    if(post.mode==='html'){
      source=post.html;
      filename=post.filename;
      $('filename').textContent=filename||'未选择文件';
    }
  }
  saved(post);
  if(!post.id)$('title').focus();
}
function lock(flag) {
  busy=flag;
  $('fields').disabled=flag;
  for(const id of ['save','publish','preview','withdraw','logout'])$(id).disabled=flag;
}
async function submit(action) {
  if(!record || busy)return;
  if(!$('title').value.trim()){
    $('title').focus();
    return notify('先写一个标题',true);
  }
  if(action==='withdraw' && !confirm('撤回后前台将无法访问这个地址，后台会保留草稿。确定撤回？'))return;
  lock(true);
  try{
    const {id,kind,revision}=record;
    if(action==='withdraw'){
      const post=await request(api+'withdraw',{id,revision});
      const needsSave=dirty;
      const needsReload=reloadApp;
      saved(post);
      reloadApp=needsReload;
      if(needsSave)changed();
      return notify('已撤回，前台不再展示');
    }
    const input={id,kind,revision,action:action==='publish'?'publish':'draft',
      title:$('title').value,summary:$('summary').value,body:$('body').value};
    if(kind==='tools') {
      input.mode=mode;
      if(mode==='link')input.link=$('link').value;
      if(mode==='html')Object.assign(input,{html:source,filename});
      if(mode==='app')Object.assign(input,{app:$('app').value,reloadApp});
    }
    const post=await request(api+'save',input);
    saved(post);
    if(action==='preview'){
      Jimu.render($('draft'),post,true);
      $('reader').showModal();
      $('reader').scrollTop=0;
    }else notify(action==='publish'?'已发布，可查看前台':'草稿已保存');
  }catch(error){report(error)}
  finally{lock(false)}
}
for(const id of ['save','preview','publish','withdraw'])$(id).onclick=()=>submit(id);
$('close').onclick=()=>$('reader').close();
$('reader').onclose=()=>{
  Jimu.stopTool();
  $('draft').replaceChildren();
};
$('fields').oninput=changed;
for(const btn of document.querySelectorAll('[data-mode]'))btn.onclick=()=>{
  if(mode!==btn.dataset.mode){setMode(btn.dataset.mode);changed()}
};
$('scan').onclick=async()=>{
  try {
    await scan($('app').value);
    reloadApp=true;
    changed();
    notify('列表已刷新，下次保存将从目录重新载入文件');
  }catch(error){report(error)}
};
function picker(button,id,read) {
  $(button).onclick=()=>$(id).click();
  $(id).onchange=async()=>{
    const file=$(id).files[0];
    $(id).value='';
    if(!file)return;
    lock(true);
    try{
      if(file.size>8*1024*1024)throw new Error('单个文件不能超过 8 MB');
      await read(file);
    }catch(error){report(error)}
    finally{lock(false)}
  };
}
picker('pick','html',async file=>{
  if(!/\.html?$/i.test(file.name))throw new Error('请选择 HTML 文件');
  source=await file.text();
  filename=file.name;
  $('filename').textContent=filename;
  if(!$('title').value.trim())$('title').value=filename.replace(/\.html?$/i,'').slice(0,100);
  changed();
});
picker('import','md',async file=>{
  if(file.size>1000000)throw new Error('文稿过长，请分成几篇导入');
  const text=await file.text();
  if(text.length>200000)throw new Error('正文最多 20 万字符');
  if($('body').value.trim() && !confirm('用导入的文件替换当前编辑区正文？'))return;
  if(!$('title').value.trim()){
    const h1=text.match(/^#\s+(.+)$/m);
    $('title').value=(h1?.[1]||file.name.replace(/\.(md|markdown)$/i,'')).trim().slice(0,100);
  }
  $('body').value=text;
  changed();
});
async function insertImage(file){
  const text=$('body'), start=text.selectionStart, end=text.selectionEnd;
  const result=await request(api+'images',file);
  const alt=file.name.replace(/\.[^.]+$/,'').replace(/[\[\]\\\n]/g,'');
  text.setRangeText('!['+alt+']('+result.url+')',start,end,'end');
  changed();
}
picker('image','picture',insertImage);
$('body').onpaste=async e=>{
  const file=Array.from(e.clipboardData.files).find(f=>f.type.startsWith('image/'));
  if(!file)return;
  e.preventDefault();
  lock(true);
  try{await insertImage(file)}catch(error){report(error)}
  finally{lock(false);$('body').focus()}
};
$('export').onclick=()=>{
  const a=document.createElement('a');
  const text=$('body').value;
  const title=$('title').value.trim();
  const heading=title && text.trimStart().split(/\r?\n/,1)[0].trimEnd()!=='# '+title?'# '+title+'\n\n':'';
  a.href=URL.createObjectURL(new Blob([heading+text],{type:'text/markdown;charset=utf-8'}));
  a.download=(title||'积木')+'.md';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
window.addEventListener('beforeunload',event=>{
  if(!dirty)return;
  event.preventDefault();
  event.returnValue='';
});
document.addEventListener('keydown',event=>{
  if(record && (event.metaKey||event.ctrlKey) && event.key.toLowerCase()==='s'){
    event.preventDefault();
    if(!$('reader').open && !$('reauth').open)submit('save');
  }
});
window.addEventListener('pagehide',event=>{if(event.persisted)document.body.hidden=true});
window.addEventListener('pageshow',async event=>{
  if(!event.persisted)return;
  try {
    await request(api+'session');
    if(!record)await loadList();
    document.body.hidden=false;
  }catch(error){
    if(error.status===401 && !dirty)return report(error);
    document.body.hidden=false;
    report(error);
  }
});
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden && !busy)request(api+'session').catch(report);
});
async function init(){
  const id=query.get('edit'),kind=query.get('new');
  if(id)return edit(await request(api+'entries/'+encodeURIComponent(id)));
  if(kind==='blog'||kind==='tools')return edit({kind,body:''});
  await loadList();
}
init().catch(report);
