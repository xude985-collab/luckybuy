/* Member pricing, consent and support. Only signed server notifications grant coins. */
const Membership = (() => {
  let plan=null, paying=false, state=null;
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
  }
  function coinBreakdown(){
    if(plan?.coins==null)return '本套餐暂未开放订阅。';
    const base=Number(plan.baseCoins??plan.coins),bonus=Number(plan.bonusCoins||0);
    return `基础 ${base} 个金币 + 赠送 ${bonus} 个金币 = 总到账 ${Number(plan.coins)} 个会员金币`;
  }
  const ready=Store.request('GET','/membership/plan').then(result=>{
    if(result.ok&&result.plan)plan=result.plan;
    paintPublic();return plan;
  });
  function contactEmail(subject) {
    if(!plan?.support?.email)return '';
    return 'mailto:'+plan.support.email+'?subject='+encodeURIComponent(subject);
  }
  async function loadState() {
    if(!Store.isLoggedIn())return;
    const result=await Store.request('GET','/membership/me');
    const box=document.getElementById('membership-state');
    if(!box)return;
    if(!result.ok){box.textContent='会员记录加载失败，请稍后重试';return;}
    state=result;
    if(!(result.memberships||[]).some(s=>['pending','active','cancel_requested'].includes(s.status)))
      sessionStorage.removeItem('lb-vm-membership-'+Store.currentUser().id);
    const requestedId=param('kind')==='membership'?param('id'):null;
    const selected=requestedId?(result.memberships||[]).find(s=>s.id===requestedId):null;
    if(requestedId){
      const title=document.getElementById('payment-status-title'),message=document.getElementById('payment-status-message');
      if(title)title.textContent=selected?.last_paid_at?'会员支付成功':selected?.status==='payment_failed'?'会员支付未成功':'会员支付仍在确认中';
      if(message)message.textContent=selected?.last_paid_at?'本期金币已发放，请在下方查看余额和有效期。':'以服务器收到的支付结果为准，请勿重复支付；可刷新会员记录或联系客服核对。';
    }
    box.innerHTML=`<h3>我的会员金币：${Number(result.balance)||0} 枚</h3><p>会员金币优先使用，充值金币和原免费金币的有效期不受影响。</p>
      ${(result.lots||[]).map(l=>`<p>剩余 ${Number(l.remaining)} 枚 · ${esc(new Date(Number(l.expires_at)).toLocaleString())} 到期</p>`).join('')}
      ${(result.memberships||[]).map(s=>`<article class="membership-record"><p>${esc(statuses[s.status]||s.status)} · $9.99/月 · 每期 ${Number(s.coins_per_period)} 枚</p><p class="membership-order">订单：${esc(s.id)}</p>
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
  }
  async function pay() {
    if(paying)return;
    if(!plan?.available){toast('会员订阅暂未开通');return;}
    if(!requireLogin())return;
    const agree=document.getElementById('membership-agree'),recurring=document.getElementById('membership-recurring');
    if(!agree?.checked||!recurring?.checked){toast('请先阅读用户协议并确认月度续费规则');return;}
    paying=true;const button=document.getElementById('membership-pay');button.disabled=true;button.textContent='正在创建支付订单…';
    const storageKey='lb-vm-membership-'+Store.currentUser().id;
    let key=sessionStorage.getItem(storageKey);
    if(!key){key=crypto.randomUUID();sessionStorage.setItem(storageKey,key);}
    try{
      const result=await Store.request('POST','/membership/checkout',{requestKey:key,termsVersion:plan.termsVersion,planAmount:plan.amount,planCoins:plan.coins,agreeTerms:true,agreeRecurring:true});
      if(result.ok&&result.url){location.href=result.url;return;}
      toast(result.msg||'支付订单创建失败，请联系客服核对');
      await loadState();
    } finally {paying=false;button.textContent='订阅并支付 $9.99';updateButton();}
  }
  function updateButton(){
    const button=document.getElementById('membership-pay');
    const blocked=(state?.memberships||[]).some(s=>['pending','active','cancel_requested'].includes(s.status));
    if(button)button.disabled=paying||blocked||!plan?.available||!document.getElementById('membership-agree')?.checked||!document.getElementById('membership-recurring')?.checked;
  }
  async function mount(){
    const box=document.getElementById('membership-app');if(!box)return;
    await ready;
    box.innerHTML=`<div class="membership-heading"><div><p class="membership-eyebrow">月度会员</p><h2>会员套餐包</h2></div><p class="membership-price">$9.99<span> / 月</span></p></div>
      <p>${plan?.coins==null?'本套餐暂未开放订阅。':`首期及每次月度续费支付成功后，发放 <b>${Number(plan.coins)} 枚会员金币</b>。`}</p>
      <p class="membership-coin-breakdown"><strong>${esc(coinBreakdown())}</strong></p>
      <p>每期金币自到账起有效 30 天，未使用部分到期自动清零，不结转。充值金币、原免费金币不会因此清零。</p>
      <p>通过 VM 收银台支付并授权月度续费；取消续费、投诉及退费请联系下方客服。</p>
      <details class="membership-agreement"><summary>支付前阅读《用户协议》及订阅规则</summary><p>每月收取 USD 9.99。每期支付成功后才发币，失败不发币；重复通知不会重复发币。会员金币优先使用，满30天清除本期未用余额。取消续费不改变已发金币的原有效期。</p><p>可在会员记录提交取消申请，或向客服邮箱提出取消续费。客服需在支付平台完成取消并确认生效，提交申请不代表授权已解除。退款请提供订单号，由客服核对支付及使用记录处理。</p><a href="terms.html#membership" target="_blank" rel="noopener">阅读完整用户协议与服务条款</a></details>
      <label class="membership-check"><input id="membership-agree" type="checkbox">我已阅读并同意 <a href="terms.html" target="_blank" rel="noopener">《用户协议》</a>，知悉金币有效期为30天。</label>
      <label class="membership-check"><input id="membership-recurring" type="checkbox">我同意每月支付 $9.99 自动续费，直至取消生效。</label>
      <button id="membership-pay" class="btn" disabled>订阅并支付 $9.99</button><p id="membership-availability" role="status">${plan?.available?'付款及后续每期续费结果以支付平台通知和会员记录为准。':'会员订阅暂未开通，请勿付款。'}</p>
      <div class="membership-support" data-membership-support></div><div id="membership-state" aria-live="polite">正在读取会员记录…</div><button class="btn ghost" id="membership-refresh">刷新会员记录</button>`;
    paintPublic();
    box.querySelectorAll('input[type="checkbox"]').forEach(input=>input.onchange=updateButton);
    document.getElementById('membership-pay').onclick=pay;
    document.getElementById('membership-refresh').onclick=loadState;
    await Store.ready;await loadState();
  }
  mount();
  return {ready,loadState,pay};
})();
