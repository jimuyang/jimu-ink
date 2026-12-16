(() => {
  const el=id=>document.getElementById(id);
  const form=el('access'), items=el('items'), picker=el('picker'), drop=el('drop');
  const root='/api/admin/shares';
  const {node,request}=Jimu;
  const format=bytes=>bytes<1024?bytes+' B':bytes<1048576?Math.ceil(bytes/1024)+' KB':+(bytes/1048576).toFixed(1)+' MB';
  let current, busy=false;
  function message(text='',error=false){
    el('message').hidden=!text;
    el('message').classList.toggle('error',error);
    el('message').textContent=text;
  }
  function view(title,mode){
    el('title').textContent=title;
    el('add').hidden=mode!=='list';
    el('lock').hidden=mode!=='files';
    el('back').hidden=!current;
    el('upload').hidden=mode!=='files';
    form.hidden=mode!=='access';
    items.replaceChildren();
    message();
  }
  function prompt(folder,cancel=true) {
    current=folder;
    view(folder?folder.name:'我的目录','access');
    form.reset();
    el('name-field').hidden=!!folder;
    el('folder').disabled=!!folder;
    el('cancel').hidden=!!folder||!cancel;
    el('prompt').textContent=folder?'解锁目录':'新建目录';
    el('pin-label').textContent=folder?'输入 4 位数字密码':'设置 4 位数字密码';
    el('submit').textContent=folder?'进入目录':'创建并进入';
    el(folder?'pin':'folder').focus();
  }
  async function run(action) {
    if(busy)return;
    busy=true;
    message();
    el('submit').disabled=drop.disabled=true;
    try { await action() }
    catch(e){
      if(e.status===401)return location.replace('/admin/login?next=share');
      if(e.status===403 && current)prompt(current);
      message(e.message||'操作失败，请重试',true);
    } finally {
      el('submit').disabled=drop.disabled=busy=false;
    }
  }
  function row(name,action,onClick,info) {
    const button=node('button',undefined,info?'item':'item directory');
    const label=node('span',name,'filename');
    if(info)label.append(node('small',info));
    button.append(label,node('span',action,'file-action'));
    button.onclick=()=>run(onClick);
    items.append(button);
  }
  async function home(){
    current=null;
    view('我的目录','list');
    const folders=await request(root);
    if(!folders.length)return prompt(null,false);
    for(const folder of folders)row(folder.name,'进入 →',async()=>{
      current=folder;
      try{await refresh()}catch(e){
        if(e.status!==403)throw e;
        prompt(folder);
      }
    });
  }
  const path=action=>root+'/'+current.id+'/'+action;
  async function refresh() {
    const {files,name,limit}=await request(path('files'));
    view(name,'files');
    const used=files.reduce((sum,f)=>sum+f.size,0);
    el('usage').textContent=files.length+' 个文件 · '+format(used)+' / '+format(limit);
    for(const file of files){
      const time=new Date(file.created).toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short'});
      row(file.name,'下载',()=>download(file),format(file.size)+' · '+time);
    }
  }
  async function transfer(url,options) {
    const response=await fetch(url,options);
    if(response.ok)return response;
    const result=await response.json().catch(()=>({}));
    throw Object.assign(new Error(result.error||(response.status===413?'文件超过 20 MB':'传输失败，请重试')),{status:response.status});
  }
  async function download(file){
    message('正在下载…');
    const res=await transfer(path('files/'+file.id),{headers:{'X-Jimu':'1'}});
    const a=node('a');
    a.href=URL.createObjectURL(await res.blob());
    a.download=file.name;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    message();
  }
  async function upload(files) {
    if(!current||!files.length)return;
    const errors=[];
    for(const [i,file] of files.entries()){
      message('正在上传 '+(i+1)+' / '+files.length);
      try {
        if(!file.size || file.size>20*1024*1024)throw new Error('文件须非空且不超过 20 MB');
        await transfer(path('files'),{method:'POST',headers:{
          'X-Jimu':'1','X-File-Name':encodeURIComponent(file.name),'Content-Type':'application/octet-stream'
        },body:file});
      }catch(e){
        if([401,403].includes(e.status))throw e;
        errors.push(file.name+' · '+e.message);
      }
    }
    await refresh();
    message(errors.length?errors.join('，'):'已上传 '+files.length+' 个文件',!!errors.length);
  }
  form.onsubmit=event=>{
    event.preventDefault();
    run(async()=>{
      const pin=el('pin').value;
      el('pin').value='';
      if(current)await request(path('unlock'),{pin});
      else {
        const name=el('folder').value.trim();
        const {id}=await request(root,{name,pin});
        current={name,id};
      }
      await refresh();
    });
  };
  el('add').onclick=()=>{if(!busy)prompt(null)};
  el('back').onclick=el('cancel').onclick=()=>run(home);
  el('lock').onclick=()=>run(async()=>{
    await request(path('lock'),{});
    await home();
  });
  el('logout').onclick=()=>run(async()=>{
    await request('/api/auth/logout',{});
    location.replace('/admin/login');
  });
  drop.onclick=()=>picker.click();
  picker.onchange=()=>{
    const files=Array.from(picker.files);
    picker.value='';
    run(()=>upload(files));
  };
  drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')};
  drop.ondragleave=()=>drop.classList.remove('over');
  drop.ondrop=e=>{
    e.preventDefault();
    drop.classList.remove('over');
    run(()=>upload(Array.from(e.dataTransfer.files)));
  };
  window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
  run(home);
})();
