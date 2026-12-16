(() => {
  const form=document.getElementById('login');
  const password=form.elements.password;
  const button=form.querySelector('button[type="submit"]');
  const error=document.getElementById('login-error');
  const reveal=document.getElementById('reveal');
  const dialog=form.closest('dialog');
  if(reveal)reveal.onclick=()=>{
    password.type=password.type==='password'?'text':'password';
    reveal.textContent=password.type==='password'?'显示':'隐藏';
    password.focus();
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if(button.disabled)return;
    const username=form.elements.username.value.trim();
    button.disabled=true;
    button.textContent='正在登录…';
    error.hidden=true;
    try{
      await Jimu.request('/api/auth/login',{username,password:password.value});
      if(dialog)dialog.close();
      else location.replace(location.search==='?next=share'?'/admin/share':'/admin'+location.search);
    }catch(e){
      error.textContent=e.message||'登录失败，请稍后再试';
      error.hidden=false;
      password.focus();
    }finally{
      password.value='';
      button.disabled=false;
      button.textContent='登录';
    }
  };
})();
