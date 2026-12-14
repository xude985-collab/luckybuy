/* 充值页：套餐选择 + 自定义金额 + 支付方式 */
let packages = [];
let selectedAmount = 0;
let selectedBonus = 0;
let selectedMethod = 'vm';
let paying=false;
let testCreditAccount = '';
let testCreditUserId = '';
let testUsersPromise = null;
let methods={vm:false,stripe:false,paypal:false};
let rechargeUnlocked=false;
let rechargeAccessFailed=false;
let confirmationTimer=null,confirmingPayment=false,awaitingVMConfirmation=false;
let pendingVMRecharge=null,resultRechargeAmount=0;

function vmAttemptKey(){return 'lb-vm-topup-'+Store.currentUser().id;}
function readVMAttempt(){try{return JSON.parse(sessionStorage.getItem(vmAttemptKey())||'null');}catch{return null;}}
function clearVMAttempt(id){const old=readVMAttempt();if(!id||old?.rechargeId===id)sessionStorage.removeItem(vmAttemptKey());}
function vmRequestKey(amount){let old=readVMAttempt();if(old?.amount!==amount||!/^[-a-f0-9]{36}$/i.test(old?.key||'')){old={amount,key:crypto.randomUUID()};sessionStorage.setItem(vmAttemptKey(),JSON.stringify(old));}return old.key;}

function startNewRecharge(){
  if(paying||!Store.currentUser())return;
  // Only an explicit new-payment action retires the previous browser request.
  // The original server order and its callback remain intact.
  clearVMAttempt();pendingVMRecharge=null;
  const amount=resultRechargeAmount||selectedAmount;
  location.href='recharge.html'+(Number.isSafeInteger(amount)&&amount>=1&&amount<=5000?'?amount='+amount:'');
}

function renderPendingVMRecharge(){
  const box=document.getElementById('pending-vm-recharge');
  if(!box)return;
  const button=document.querySelector('.recharge-btn');
  if(button&&!paying)button.textContent=`立即支付 ${selectedAmount>0?'$'+selectedAmount:''}`;
  const old=pendingVMRecharge;
  box.hidden=!(selectedMethod==='vm'&&old&&Number(old.amount)===selectedAmount);
  if(box.hidden)return;
  if(button&&!paying)button.textContent=`${old.checkout_url?'继续上次支付':'查询上次充值'} $${selectedAmount}`;
  box.innerHTML=`<p>上次 $${Number(old.amount)} 充值尚未完成${old.id?`，订单号：${escapeHtml(old.id)}`:''}。${old.checkout_url?'可继续原订单支付。':'尚未取得支付链接。'}</p><p>如需另外充值，请点击“发起新充值”；原订单仍保留在充值记录中。</p><button type="button" class="btn ghost" id="start-new-vm-recharge">发起新充值</button>`;
  document.getElementById('start-new-vm-recharge').onclick=startNewRecharge;
}

function setRechargeResultState(state){
  const icon=document.getElementById('payment-result-icon');
  if(icon)icon.textContent=state==='paid'?'✅':state==='failed'?'❌':'⏳';
  document.querySelector('.recharge-result')?.classList.toggle('success',state==='paid');
}

async function refreshRechargeAccess(){
  const result=await Store.request('GET','/wallet/recharge-access');
  rechargeAccessFailed=!result.ok;
  rechargeUnlocked=result.ok&&result.unlocked===true;
}

function renderResult() {
  if(param('kind')==='membership'&&rechargeUnlocked)return false;
  const result = param('result');
  if (!result) return false;
  const app = document.getElementById('recharge-app');
  if (result === 'success' || result === 'pending') {
    app.innerHTML = `
      <div class="recharge-result">
        <div class="result-icon" id="payment-result-icon" aria-live="polite">⏳</div>
        <h2 id="payment-status-title">正在确认到账状态</h2>
        <p id="payment-status-message">请稍候，以服务器确认结果为准。</p>
        <p id="payment-order-info"></p>
        <a href="index.html" class="btn">去夺宝</a>
        <button type="button" id="start-new-recharge" class="btn ghost" style="margin-left:12px" onclick="startNewRecharge()">发起新充值</button>
        <a id="continue-recharge-payment" class="btn" style="margin-left:12px;display:none" hidden>继续原订单支付</a>
      </div>`;
    if(param('kind')==='membership') {
      document.getElementById('payment-status-message').textContent='请查看下方会员记录，支付回跳本身不代表扣款或金币到账。';
    } else confirmRecharge();
  } else if (result === 'pending') {
    app.innerHTML = '<div class="recharge-result"><h2>支付仍在确认中</h2><p>请检查支付平台的扣款记录，确认前请勿重复支付。</p><a href="profile.html" class="btn">查看余额</a></div>';
  } else {
    app.innerHTML = `
      <div class="recharge-result cancel">
        <div class="result-icon">❌</div>
        <h2>支付已取消</h2>
        <p>未完成支付，金币未到账。</p>
        <a href="recharge.html" class="btn">重新充值</a>
      </div>`;
  }
  return true;
}

async function confirmRecharge() {
  if(confirmingPayment||document.hidden)return;
  confirmingPayment=true;clearTimeout(confirmationTimer);
  const id = param('id');
  const title = document.getElementById('payment-status-title');
  const message = document.getElementById('payment-status-message');
  if (!id) {
    title.textContent = '暂无法确认充值记录';
    message.textContent = '请前往个人中心查看余额。';
    confirmingPayment=false;return;
  }
  let creationPending=false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = attempt===0 ? await Store.refreshRecharge(id) : await Store.getRechargeStatus(id);
    if (!r.ok||!r.recharge) { title.textContent = '查询失败'; message.textContent = r.msg || '请刷新重试';confirmingPayment=false;return; }
    resultRechargeAmount=Number(r.recharge.amount)||0;
    document.getElementById('payment-order-info').textContent=`订单号：${r.recharge.id||id} · 金额：$${resultRechargeAmount}`;
    setRechargeResultState(r.recharge.status);
    awaitingVMConfirmation=r.recharge.method==='vm'&&r.recharge.status==='pending';
    creationPending=awaitingVMConfirmation&&!r.recharge.checkout_url;
    if(creationPending){
      const saved=readVMAttempt();
      title.textContent='支付订单创建待确认';
      message.textContent=saved?.rechargeId===id&&saved.lastError?saved.lastError:'尚未取得收银台链接，请联系客服核对，确认前请勿重复支付。';
    }
    const resume=document.getElementById('continue-recharge-payment');
    if(resume){resume.hidden=!awaitingVMConfirmation||!r.recharge.checkout_url;resume.style.display=resume.hidden?'none':'inline-flex';if(!resume.hidden)resume.href=r.recharge.checkout_url;}
    if (r.recharge.status === 'paid') {
      title.textContent = '充值成功'; message.textContent = '金币已到账。';
      clearVMAttempt(id);await Store.refreshMe(); renderTopbar('home');confirmingPayment=false;return;
    }
    if (r.recharge.status === 'failed') {
      clearVMAttempt(id);title.textContent = '充值未完成'; message.textContent = '如已扣款，请联系管理员核对。';confirmingPayment=false;return;
    }
    if (attempt < 4) await new Promise(resolve => setTimeout(resolve, 2000));
  }
  if(!creationPending){title.textContent = '支付仍在确认中'; message.textContent = '到账可能稍有延迟，请稍后刷新确认，勿重复支付。';}
  confirmingPayment=false;
  if(awaitingVMConfirmation)confirmationTimer=setTimeout(confirmRecharge,5000);
}

function render() {
  if (renderResult()) return;
  if (!requireLogin()) return;

  const u = Store.currentUser();
  const app = document.getElementById('recharge-app');
  if(rechargeAccessFailed){
    app.innerHTML='<p role="status">充值状态暂时无法读取，请重试。</p><button class="btn ghost" id="retry-recharge-access">重新加载</button>';
    document.getElementById('retry-recharge-access').onclick=async()=>{await refreshRechargeAccess();render();};
    return;
  }
  if(!rechargeUnlocked){app.replaceChildren();return;}

  const pkgCards = packages.map(p => {
    const active = selectedAmount === p.amount ? 'active' : '';
    const bonusTag = p.bonus > 0 ? `<span class="pkg-bonus">送 ${p.bonus} 免费金币</span>` : '';
    return `<div class="pkg-card ${active}" onclick="selectPkg(${p.amount}, ${p.bonus})">
      <div class="pkg-amount">$${p.amount}</div>
      ${bonusTag}
    </div>`;
  }).join('');

  app.innerHTML = `${param('kind')==='membership'&&rechargeUnlocked?'<p role="status">首次充值已完成，已开放其他充值金额。</p>':''}
    <div class="recharge-balance">
      金币：<b>${u.paidCoins||0}</b> · 免费金币：<b>${u.freeCoins||0}</b>
    </div>
    <section id="pending-vm-recharge" class="recharge-section" role="status" hidden></section>

    ${u.isAdmin ? `<div class="recharge-section" id="test-credit">
      <h3>测试充值（无需付款）</h3>
      <label for="test-account">充值给</label>
      <select id="test-account" aria-label="测试充值用户" style="display:block;width:100%;max-width:100%;min-height:44px;margin-top:8px" onchange="testCreditAccount=this.selectedOptions[0].dataset.account;testCreditUserId=this.value">
        <option value="${escapeHtml(u.id)}" data-account="${escapeHtml(u.account)}">自己 · ${escapeHtml(u.name)}（${escapeHtml(u.account)}）</option>
      </select><small id="test-user-status" role="status">正在读取其他用户…</small>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
        ${[10,100,1000,5000].map(n=>`<button class="btn ghost" onclick="testCredit(${n})">+${n} 金币</button>`).join('')}
      </div><p id="test-credit-result" role="status"></p>
    </div>` : ''}
    <div class="recharge-section">
      <h3>选择套餐</h3>
      <div class="pkg-grid">${pkgCards}</div>
    </div>

    <div class="recharge-section">
      <h3>自定义金额</h3>
      <div class="custom-amount">
        <span class="dollar">$</span>
        <input id="custom-amt" type="number" min="1" max="5000" placeholder="输入金额（1~5000）"
          oninput="onCustomInput(this.value)">
      </div>
    </div>

    <div class="recharge-section">
      <h3>支付方式</h3>
      <p>${!methods.vm&&!methods.stripe&&!methods.paypal?'支付服务暂未开通，请稍后再来；您的余额不受影响。':'本次为单次充值，不新增自动续费。'}</p><div class="pay-methods">
        ${methods.vm?`<div class="pay-method active" role="button" aria-disabled="false" onclick="selectMethod('vm')"><span class="pay-icon">💳</span><span>信用卡 / 借记卡</span><span class="pay-via">安全支付</span></div>`:''}
        ${!methods.vm&&methods.stripe?`<div class="pay-method ${selectedMethod === 'stripe' ? 'active' : ''}" role="button" aria-disabled="false" onclick="selectMethod('stripe')">
          <span class="pay-icon">💳</span>
          <span>信用卡 / 借记卡${methods.stripe?'':'（未开通）'}</span>
          <span class="pay-via">via Stripe</span>
        </div>`:''}
        ${!methods.vm&&methods.paypal?`<div class="pay-method ${selectedMethod === 'paypal' ? 'active' : ''}" role="button" aria-disabled="false" onclick="selectMethod('paypal')">
          <span class="pay-icon">🅿️</span>
          <span>PayPal${methods.paypal?'':'（未开通）'}</span>
          <span class="pay-via">PayPal Checkout</span>
        </div>`:''}
      </div>
    </div>

    <div class="recharge-summary">
      ${selectedAmount > 0
        ? `<span>支付 <b>$${selectedAmount}</b>，到账 <b>${selectedAmount}</b> 个充值金币${selectedBonus > 0 ? `，另赠 <b>${selectedBonus}</b> 个免费金币` : ''}</span>`
        : '<span style="color:var(--muted)">请选择套餐或输入金额</span>'}
    </div>

    <button class="btn block recharge-btn" onclick="doPay()" ${selectedAmount < 1 || !methods[selectedMethod] || paying ? 'disabled' : ''}>
      立即支付 ${selectedAmount > 0 ? '$' + selectedAmount : ''}
    </button><p><a href="recharge.html?view=subscription#membership-app">管理自动续费</a> · <a href="terms.html">用户协议</a></p><section style="margin-top:24px"><h3>充值记录</h3><div id="recharge-history">读取中…</div></section>`;
  renderPendingVMRecharge();
  loadRechargeHistory();
  if(u.isAdmin)loadTestCreditUsers();
}

function selectPkg(amount, bonus) {
  if(paying)return;
  selectedAmount = amount;
  selectedBonus = bonus;
  render();
}

function onCustomInput(val) {
  const n = Number(val);
  if (Number.isSafeInteger(n) && n >= 1 && n<=5000) {
    selectedAmount = n;
    const pkg = packages.find(p => p.amount === n);
    selectedBonus = pkg ? (pkg.bonus || 0) : 0;
  } else {
    selectedAmount = 0;
    selectedBonus = 0;
  }
  updateSummary();
}

function selectMethod(m) {
  if(paying)return;
  if(!methods[m]){toast('此支付方式暂未开通');return;}
  selectedMethod = m;
  render();
}

function updateSummary() {
  document.querySelectorAll('.pkg-card').forEach((card, i) => card.classList.toggle('active', packages[i].amount === selectedAmount));
  const summary = document.querySelector('.recharge-summary');
  if (summary) summary.textContent = selectedAmount > 0
    ? `支付 $${selectedAmount}，到账 ${selectedAmount} 个充值金币，赠送 ${selectedBonus} 个免费金币` : '请选择套餐或输入金额';
  const btn = document.querySelector('.recharge-btn');
  if (btn) {
    btn.disabled = paying || !methods[selectedMethod] || selectedAmount < 1 || selectedAmount > 5000;
    btn.textContent = `立即支付 ${selectedAmount > 0 ? '$' + selectedAmount : ''}`;
  }
  renderPendingVMRecharge();
}

async function doPay() {
  if(paying)return;
  if(!methods[selectedMethod]){toast('此支付方式暂未开通');return;}
  if (selectedAmount < 1) { toast('请选择金额'); return; }
  paying=true;
  const btn = document.querySelector('.recharge-btn');
  if (btn) { btn.disabled = true; btn.textContent = '处理中…'; }
  const r = await Store.recharge(selectedAmount, selectedMethod,selectedMethod==='vm'?vmRequestKey(selectedAmount):undefined);
  if(selectedMethod==='vm'){
    const attempt=readVMAttempt();if(attempt&&r.rechargeId)sessionStorage.setItem(vmAttemptKey(),JSON.stringify({...attempt,rechargeId:r.rechargeId,lastError:!r.ok?r.msg:undefined}));
    if(r.ok&&r.paymentStatus==='paid'){clearVMAttempt();paying=false;location.href='recharge.html?result=success&id='+encodeURIComponent(r.rechargeId);return;}
    if(!r.ok&&r.uncertain&&r.rechargeId){paying=false;location.href='recharge.html?result=pending&id='+encodeURIComponent(r.rechargeId);return;}
    if(!r.ok&&!r.uncertain)clearVMAttempt();
  }
  if(r.ok&&r.url){paying=false;updateSummary();return;}
  if (r.ok && r.simulated) {
    toast(r.msg);
    setTimeout(() => location.href = 'recharge.html?result=success&id=' + encodeURIComponent(r.rechargeId), 500);
    return;
  }
  if (!r.ok) { paying=false;toast(r.msg || '支付失败'); render(); }
}

onReady(async () => {
  renderTopbar('home');
  await refreshRechargeAccess();
  if (param('result')) { render(); return; }
  packages = await Store.getPackages();
  methods=Store.paymentMethods();
  selectedMethod=methods.vm?'vm':methods.stripe?'stripe':methods.paypal?'paypal':'';
  if (packages.length && !selectedAmount) {
    const requested=Number(param('amount'));
    selectedAmount=Number.isSafeInteger(requested)&&requested>=1&&requested<=5000?requested:packages[0].amount;
    selectedBonus=packages.find(p=>p.amount===selectedAmount)?.bonus||0;
  }
  render();
});
window.addEventListener('first-recharge-complete',async()=>{
  await refreshRechargeAccess();
  if(rechargeUnlocked&&param('view')!=='subscription')document.getElementById('membership-app').hidden=true;
  if(!param('result')||param('kind')==='membership'){
    if(rechargeUnlocked&&!packages.length){
      packages=await Store.getPackages();methods=Store.paymentMethods();
      selectedMethod=methods.vm?'vm':methods.stripe?'stripe':methods.paypal?'paypal':'';
      selectedAmount=packages[0]?.amount||0;selectedBonus=packages[0]?.bonus||0;
    }
    render();
  }
});

async function loadRechargeHistory(){
 const box=document.getElementById('recharge-history');if(!box)return;
 const r=await Store.getRechargeHistory();if(!r.ok){box.textContent=r.msg||'读取失败';return;}
 const attempt=readVMAttempt();if(attempt?.rechargeId&&r.recharges?.some(rc=>rc.id===attempt.rechargeId&&['paid','failed'].includes(rc.status)))clearVMAttempt(attempt.rechargeId);
 const current=readVMAttempt();
 pendingVMRecharge=current?.rechargeId?(r.recharges||[]).find(rc=>rc.id===current.rechargeId&&rc.method==='vm'&&rc.status==='pending')||null:current?{amount:current.amount,status:'pending',checkout_url:null}:null;
 renderPendingVMRecharge();
 const names={pending:'等待确认',paid:'已到账',failed:'未完成'};
 box.innerHTML=(r.recharges||[]).map(rc=>`<p>${escapeHtml(new Date(Number(rc.created_at)).toLocaleString())} · ${rc.method==='admin-test'?'测试充值（未付款） · ':''}$${rc.amount} · ${names[rc.status]||escapeHtml(rc.status)} ${rc.status==='pending'?`${rc.method==='vm'&&rc.checkout_url?`<a href="${escapeHtml(rc.checkout_url)}">继续支付</a> · `:''}<a href="recharge.html?result=pending&id=${encodeURIComponent(rc.id)}">查询到账</a>`:''}${rc.method==='vm'?`<small style="display:block;overflow-wrap:anywhere">订单号：${escapeHtml(rc.id)}</small>`:''}</p>`).join('')||'暂无充值记录';
}

document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(confirmationTimer);else if(param('kind')!=='membership'&&param('id')&&document.getElementById('payment-status-title'))confirmRecharge();else if(document.getElementById('recharge-history'))loadRechargeHistory();});
window.addEventListener('pageshow',event=>{if(event.persisted){paying=false;updateSummary();if(document.getElementById('recharge-history'))loadRechargeHistory();}});

let testCrediting=false;
async function testCredit(amount){
 if(testCrediting)return;
 const select=document.getElementById('test-account');
 const account=select.selectedOptions[0].dataset.account;
 const userId=select.value;
 const storageKey='lb-test-credit-'+Store.currentUser().id;
 let pending;
 try { pending=JSON.parse(sessionStorage.getItem(storageKey)||'null'); } catch {}
 if(pending && (pending.account!==account||pending.amount!==amount||(pending.userId&&pending.userId!==userId))){
   toast('上次到账结果待确认，请用原账号和金额再点一次');return;
 }
 pending=pending||{account,userId,amount,requestKey:crypto.randomUUID()};
 sessionStorage.setItem(storageKey,JSON.stringify(pending));
 testCrediting=true;
 select.disabled=true;
 const buttons=document.querySelectorAll('#test-credit button');buttons.forEach(b=>b.disabled=true);
 const result=document.getElementById('test-credit-result');result.textContent='正在到账…';
 try{
  const r=await Store.request('POST','/admin/test-recharge',pending);
  if(r.ok||!r.uncertain)sessionStorage.removeItem(storageKey);
  result.textContent=r.msg||'请点击原金额重试确认';toast(result.textContent);
  if(r.ok){await Store.refreshMe();renderTopbar('home');document.querySelector('.recharge-balance b').textContent='$'+Store.totalCoins(Store.currentUser());await loadRechargeHistory();}
 }finally{testCrediting=false;select.disabled=false;buttons.forEach(b=>b.disabled=false);}
}

async function loadTestCreditUsers(){
 const select=document.getElementById('test-account'),status=document.getElementById('test-user-status');
 if(!select)return;
 if(!testUsersPromise)testUsersPromise=(async()=>{
  const users=[];let page=1,pages=1;
  do{const r=await Store.request('GET','/admin/users?page='+page);if(!r.ok)throw new Error(r.msg||'用户列表读取失败');users.push(...(r.users||[]));pages=r.pages||1;page++;}while(page<=pages);
  return users;
 })().catch(e=>{testUsersPromise=null;throw e;});
 try{
  const users=await testUsersPromise;if(!select.isConnected)return;
  for(const u of users){if(u.disabled||u.id===Store.currentUser().id)continue;const option=new Option(`${u.name||'未设置昵称'}（${u.account}）`,u.id);option.dataset.account=u.account;select.add(option);}
  if(testCreditUserId&&[...select.options].some(o=>o.value===testCreditUserId))select.value=testCreditUserId;
  status.textContent='选择用户后，点击下方金额即可到账。';
 }catch(e){if(status.isConnected)status.textContent=e.message+'，请刷新重试；仍可给自己充值。';}
}
