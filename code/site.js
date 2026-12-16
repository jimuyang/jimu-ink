const Jimu = (() => {
  async function request(path, data) {
    const headers = {'X-Jimu':'1'};
    const options = {headers};
    if (data !== undefined) {
      options.method='POST';
      if (data instanceof Blob) options.body=data;
      else {
        headers['Content-Type']='application/json';
        options.body=JSON.stringify(data);
      }
    }
    const response=await fetch(path,options);
    const result=await response.json();
    if(!response.ok) throw Object.assign(new Error(result.error||'请求失败'),{status:response.status});
    return result;
  }
  function node(tag,text,cls) {
    const el=document.createElement(tag);
    if (text!==undefined) el.textContent=text;
    if (cls) el.className=cls;
    return el;
  }
  const date=ms=>new Date(ms).toLocaleDateString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'});
  const url=post=>'/#'+post.kind+'/'+post.id;

  function installBridge() {
    let seq=0;
    const awaiting=new Map();
    window.jimu={call(action,input){
      return new Promise((resolve,reject)=>{
        const id=++seq;
        awaiting.set(id,{resolve,reject});
        parent.postMessage({kind:'jimu-call',id,action,input},'*');
      });
    }};
    addEventListener('message',event=>{
      const m=event.data;
      if(event.source!==parent || m?.kind!=='jimu-result' || !awaiting.has(m.id))return;
      const pending=awaiting.get(m.id);
      awaiting.delete(m.id);
      if(m.error)pending.reject(new Error(m.error));
      else pending.resolve(m.result);
    });
  }
  // Only a registered app can call its own snapshot. The embedded page never chooses a URL.
  let bridge;
  function stopTool() {
    if(bridge)window.removeEventListener('message',bridge);
    bridge=null;
  }
  function toolFrame(post, preview) {
    const frame=node('iframe',undefined,'tool-frame');
    frame.title=post.title;
    frame.setAttribute('sandbox','allow-scripts allow-downloads');
    let boot='';
    if(post.mode==='app'){
      boot='<script>('+installBridge.toString()+')()</script>';
      bridge=async event=>{
        const m=event.data;
        if(!frame.isConnected || event.source!==frame.contentWindow || event.origin!=='null' || m?.kind!=='jimu-call')return;
        const message={kind:'jimu-result',id:m.id};
        try{
          const path=(preview?'/api/admin':'/api')+'/entries/'+post.id+'/call';
          const data=await request(path,{revision:post.revision,action:m.action,input:m.input});
          message.result=data.result;
        }catch(e){message.error=e.message}
        if(frame.isConnected)event.source.postMessage(message,'*');
      };
      window.addEventListener('message',bridge);
    }
    const csp="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'";
    frame.srcdoc='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+csp+'">'+boot+post.html.replace(/^\s*<!doctype html>/i,'');
    return frame;
  }
  function render(target,post,preview=false) {
    stopTool();
    const article=node('article',undefined,post.kind==='blog'?'post':'post tool');
    const heading=node('h1',post.title,'post-title');
    article.append(heading);
    if(post.kind==='blog' && post.published)article.append(node('time',date(post.published),'post-date'));
    if(post.summary)article.append(node('p',post.summary,'lede'));
    if(post.mode==='link' && post.link) {
      const link=node('a','打开工具 ↗','open-link');
      link.href=post.link;
      link.target='_blank';
      link.rel='noopener noreferrer';
      article.append(link);
    }
    if(post.html)article.append(toolFrame(post,preview));
    const body=node('div',undefined,'prose');
    body.innerHTML=post.markup;
    for (const a of body.querySelectorAll('a')) {
      a.target='_blank';
      a.rel='noopener noreferrer';
    }
    if(body.firstElementChild?.tagName==='H1' && body.firstElementChild.textContent.trim()===post.title)body.firstElementChild.remove();
    article.append(body);
    target.replaceChildren(article);
  }
  let generation=0;
  async function show(panel,kind,id){
    const ticket=++generation;
    stopTool();
    for (const other of document.querySelectorAll('[role=tabpanel]'))other.replaceChildren();
    document.title='积木';
    if(!['blog','tools'].includes(kind))return;
    try{
      if(id){
        if(!/^[a-f0-9]{16}$/.test(id))throw new Error('找不到这条内容');
        const post=await request('/api/entries/'+id);
        if(ticket!==generation)return;
        if(post.kind!==kind)throw new Error('栏目不匹配');
        document.title=post.title+' · 积木';
        const back=node('a','← 返回'+(kind==='blog'?'博客':'工具'),'return-link');
        back.href='#'+kind;
        const container=node('div');
        panel.append(back,container);
        render(container,post);
      } else {
        const list=await request(kind==='tools'?'/api/entries?section=tools':'/api/entries');
        if(ticket!==generation)return;
        for(const post of list.filter(p=>p.kind===kind)){
          const row=node('a',undefined,'entry');
          row.href=post.internal||url(post);
          const info=node('div');
          info.append(node('strong',post.title));
          if(post.summary)info.append(node('p',post.summary));
          row.append(info,kind==='blog'?node('time',date(post.published)):node('span','→'));
          panel.append(row);
        }
      }
    }catch(error){
      if(ticket===generation)panel.replaceChildren(node('p',error.message,'notice'));
    }
  }
  return {request,node,date,url,render,show,stopTool};
})();
