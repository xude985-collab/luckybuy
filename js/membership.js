/* Member pricing, consent and support. Only signed server notifications grant coins. */
const Membership = (() => {
  let plan=null, paying=false, state=null, firstPaymentVerified=false;
  let stateRequest=null,statePollTimer=null,stateError='';
  const statuses={pending:'支付待确认',active:'订阅中',cancel_requested:'已申请取消，等待支付平台确认',cancelled:'续费已取消',payment_failed:'支付未成功'};
  const esc=value=>escapeHtml(value);
  function supportHTML() {
    const email=plan?.support?.email, social=plan?.support?.social;
    return `${email?`<span>客服邮箱：<a href="mailto:${esc(email)}">${esc(email)}</a></span>`:'<span>客服邮箱待公布，订阅暂未开放</span>'}
      ${social?`<span>客服社交账号：${esc(social)}</span>`:''}`;
  }
  function paintPublic() {
    document.querySelectorAll('[data-membership-support]').forEach(el=>{el.innerHTML=supportHTML();});
    document.querySelectorAll('[data-membership-coins]').forEach(el=>{el.textContent=plan?.coins==null?'以支付前展示并确认的套餐数量为准（暂未开放）':String(plan.coins)+' 枚';});
    document.querySelectorAll('[data-membership-breakdown]').forEach(el=>{el.textContent=coinBreakdown();});
    document.querySelectorAll('[data-membership-email]').forEach(el=>{
      const email=plan?.support?.email;
      el.innerHTML=email?`客服邮箱：<a href="mailto:${esc(email)}">${esc(email)}</a>`:'';
      el.hidden=!email;
    });
  }
  function coinBreakdown(){
    if(plan?.coins==null)return '本套餐暂未开放订阅。';
    const base=Number(plan.baseCoins??plan.coins),bonus=Number(plan.bonusCoins||0);
    return `${base} 个充值金币 + ${bonus} 个免费金币 = 总到账 ${Number(plan.coins)} 个金币`;
  }
  const ready=Store.request('GET','/membership/plan').then(result=>{
    if(result.ok&&result.plan)plan=result.plan;
    paintPublic();return plan;
  });
  function contactEmail(subject) {
    if(!plan?.support?.email)return '';
    return 'mailto:'+plan.support.email+'?subject='+encodeURIComponent(subject);
  }
  function loadState(){
    if(stateRequest)return stateRequest;
    stateRequest=refreshState().finally(()=>{stateRequest=null;});
    return stateRequest;
  }
  function scheduleStatePoll(){
    clearTimeout(statePollTimer);
    if(document.hidden||firstPaymentVerified)return;
    if((param('kind')==='membership'&&state===null)||stateError||state?.memberships?.some(s=>s.status==='pending'))
      statePollTimer=setTimeout(loadState,5000);
  }
  async function refreshState() {
    clearTimeout(statePollTimer);
    if(!Store.isLoggedIn())return;
    const result=await Store.request('GET','/membership/me');
    const box=document.getElementById('membership-state');
    if(!box)return;
    if(!result.ok){stateError='支付状态暂时无法读取，请稍后刷新记录重试';box.textContent=stateError;updateButton();scheduleStatePoll();return;}
    state=result;stateError='';
    if((result.memberships||[]).some(s=>s.last_paid_at)){
      document.querySelector('#membership-app .first-recharge-offer')?.remove();
      if(param('view')!=='subscription')document.getElementById('membership-app').hidden=true;
      if(!firstPaymentVerified){firstPaymentVerified=true;await Store.refreshMe();renderTopbar('recharge');window.dispatchEvent(new Event('first-recharge-complete'));}
    }
    if(!(result.memberships||[]).some(s=>['pending','active','cancel_requested'].includes(s.status)))
      sessionStorage.removeItem('lb-vm-membership-'+Store.currentUser().id);
    const requestedId=param('kind')==='membership'?param('id'):null;
    const selected=requestedId?(result.memberships||[]).find(s=>s.id===requestedId):null;
    if(requestedId){
      const title=document.getElementById('payment-status-title'),message=document.getElementById('payment-status-message');
      if(title)title.textContent=selected?.last_paid_at?'会员支付成功':selected?.status==='payment_failed'?'会员支付未成功':'会员支付仍在确认中';
      if(message)message.textContent=selected?.last_paid_at?'本期金币已发放，永久有效，请在下方查看余额。':'以服务器收到的支付结果为准，请勿重复支付；可刷新会员记录或联系客服核对。';
    }
    box.innerHTML=`<p>充值金币计入“金币”，赠送金币计入“免费”，所有充值金币和免费赠送金币均永久有效，不会到期清零。</p>
      ${(result.memberships||[]).map(s=>`<article class="membership-record"><p>${esc(statuses[s.status]||s.status)} · $9.99/月 · 每期 ${s.base_coins_per_period!=null&&s.bonus_coins_per_period!=null?`${Number(s.base_coins_per_period)} 个充值金币 + ${Number(s.bonus_coins_per_period)} 个免费金币`:`${Number(s.coins_per_period)} 个金币`}</p><p class="membership-order">订单：${esc(s.id)}</p>
        ${s.status==='pending'&&s.checkout_url?`<a class="btn" href="${esc(s.checkout_url)}">继续原订单支付</a>`:''}
        ${['active','pending'].includes(s.status)?`<button class="btn ghost" data-cancel-membership="${esc(s.id)}">申请取消续费</button>`:''}
        ${plan?.support?.email?`<a class="btn ghost" href="${esc(contactEmail('会员订阅咨询/取消/退费 '+s.id))}">邮件联系客服</a>`:''}</article>`).join('')||'<p>暂无订阅记录</p>'}`;
    box.querySelectorAll('[data-cancel-membership]').forEach(button=>{button.onclick=async()=>{
      if(!confirm('将记录取消申请。需要客服在支付平台取消授权并确认生效，才会停止续费。继续申请？'))return;
      button.disabled=true;
      const result=await Store.request('POST','/membership/cancel-request',{membershipId:button.dataset.cancelMembership});
      toast(result.msg||'申请暂未完成');await loadState();
    };});
    updateButton();
    scheduleStatePoll();
  }
  async function pay() {
    if(paying)return;
    if(!plan?.available){toast('会员订阅暂未开通');return;}
    if(!requireLogin())return;
    const agree=document.getElementById('membership-agree');
    if(!agree?.checked){toast('请先阅读用户协议并确认月度续费规则');return;}
    if(!state||stateError){await loadState();if(!state||stateError)return;}
    const existing=blockingMembership();
    if(existing){
      if(existing.status==='pending'&&existing.checkout_url){
        location.href=existing.checkout_url;
      }else{await loadState();toast('正在核对原订单支付状态，请查看充值记录');}
      return;
    }
    paying=true;const button=document.getElementById('membership-pay');button.disabled=true;button.textContent='正在创建支付订单…';
    const storageKey='lb-vm-membership-'+Store.currentUser().id;
    let key=sessionStorage.getItem(storageKey);
    if(!key){key=crypto.randomUUID();sessionStorage.setItem(storageKey,key);}
    try{
      const result=await Store.request('POST','/membership/checkout',{requestKey:key,termsVersion:plan.termsVersion,planAmount:plan.amount,planCoins:plan.coins,planBaseCoins:plan.baseCoins,planBonusCoins:plan.bonusCoins,agreeTerms:true,agreeRecurring:true});
      if(result.ok&&result.url){location.href=result.url;return;}
      toast(result.msg||'支付订单创建失败，请联系客服核对');
      await loadState();
    } finally {paying=false;updateButton();}
  }
  function blockingMembership(){
    const records=state?.memberships||[];
    return records.find(s=>['active','cancel_requested'].includes(s.status))||records.find(s=>s.status==='pending');
  }
  function updateButton(){
    const button=document.getElementById('membership-pay');
    if(!button)return;
    const existing=blockingMembership(),pending=existing?.status==='pending';
    const canResume=pending&&!!existing.checkout_url;
    const amount=canResume&&Number.isSafeInteger(Number(existing.amount_cents))?(Number(existing.amount_cents)/100).toFixed(2):(plan?.amount||'9.99');
    button.textContent=paying?(canResume?'正在打开支付页面…':'正在创建支付订单…'):stateError?'刷新支付状态':canResume?'继续支付 $'+amount:pending?'查询原订单状态':existing?'查看原订单状态':'确认充值 $'+amount;
    button.disabled=paying||!state||!plan?.available||!document.getElementById('membership-agree')?.checked;
    const availability=document.getElementById('membership-availability');
    if(availability)availability.textContent=!plan?.available?'支付暂未开通':stateError||(!state?'正在读取支付状态…':canResume?'上次尚未完成付款，可直接继续支付。':pending?'原订单支付结果正在确认，点击上方按钮查询。':existing?'已有订阅记录，点击上方按钮查询。':'');
  }
  async function mount(){
    const box=document.getElementById('membership-app');if(!box)return;
    await ready;
    await Store.ready;
    if(!Store.isLoggedIn())return;
    const access=await Store.request('GET','/wallet/recharge-access');
    if(!access.ok){box.innerHTML='<p>充值状态暂时无法读取，请刷新重试。</p>';return;}
    if(access.unlocked===true){
      if(param('view')!=='subscription'){box.hidden=true;return;}
      box.innerHTML='<h2>自动续费管理</h2><div id="membership-state" aria-live="polite">正在读取记录…</div><button class="btn ghost" id="membership-refresh">刷新记录</button><p><a href="terms.html">用户协议</a></p>';
      document.getElementById('membership-refresh').onclick=loadState;
      await loadState();return;
    }
    box.innerHTML=`<div class="first-recharge-offer"><div class="membership-heading"><div><h2>首次充值</h2></div><p class="membership-price">$${esc(plan?.amount||'9.99')}</p></div>
      <p>${plan?.coins==null?'充值暂未开放。':`充值 <b>$${esc(plan.amount)}</b> 得 <b>${Number(plan.baseCoins??plan.coins)} 个充值金币</b>，送 <b>${Number(plan.bonusCoins||0)} 个免费金币</b>，总到账 <b>${Number(plan.coins)} 个金币</b>。`}</p>
      <label class="membership-check"><input id="membership-agree" type="checkbox">同意 <a href="terms.html" target="_blank" rel="noopener">《用户协议》</a> 及 $${esc(plan?.amount||'9.99')}/月自动续费，可取消。</label>
      <button id="membership-pay" class="btn" disabled>确认充值 $${esc(plan?.amount||'9.99')}</button><p id="membership-availability" role="status">${plan?.available?'':'支付暂未开通'}</p></div>
      <details><summary>查看充值记录</summary><div id="membership-state" aria-live="polite">正在读取记录…</div><button class="btn ghost" id="membership-refresh">刷新记录</button></details>`;
    paintPublic();
    box.querySelectorAll('input[type="checkbox"]').forEach(input=>input.onchange=updateButton);
    document.getElementById('membership-pay').onclick=pay;
    document.getElementById('membership-refresh').onclick=loadState;
    await Store.ready;await loadState();
  }
  mount();
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(statePollTimer);else if(document.getElementById('membership-state'))loadState();});
  return {ready,loadState,pay};
})();
