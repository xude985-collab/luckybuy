/* 首页：幸运跑马灯 + 商品列表 + 晒单展示区 */

/* ---- 实时抢购动态（左侧从下往上滚动） ---- */
function renderLiveFeed() {
  const el = document.getElementById('live-feed-list');
  if (!el) return;
  const buys = Store.recentBuys();
  if (!buys.length) {
    el.innerHTML = '<div style="padding:16px;color:#888;font-size:13px">暂无抢购记录</div>';
    return;
  }
  const list = buys.slice(0, 20);
  const items = list.map(b => {
    const ago = timeAgo(b.time);
    return `<div class="live-feed-item">
      <span class="buyer">${escapeHtml(b.buyerName)}</span> 抢购了
      <span class="product">${escapeHtml(b.emoji)} ${escapeHtml(b.productName)}</span> × ${b.shares}份
      <div class="time">${ago}</div>
    </div>`;
  }).join('');
  if (list.length <= 3) {
    el.innerHTML = items;
  } else {
    el.innerHTML = `<div class="feed-track">${items}${items}</div>`;
  }
}

function timeAgo(ts) {
  if (!ts) return '';
  const t = Number(ts);
  if (!t) return '';
  const diff = Math.floor((Date.now() - t) / 1000);
  if (diff < 60) return '刚刚';
  if (diff < 3600) return Math.floor(diff / 60) + '分钟前';
  if (diff < 86400) return Math.floor(diff / 3600) + '小时前';
  return Math.floor(diff / 86400) + '天前';
}

/* ---- 幸运榜跑马灯 ---- */
function renderMarquee() {
  const el = document.getElementById('marquee');
  const feed = Store.winnersFeed();
  el.style.display = 'flex';
  if (!feed.length) {
    el.innerHTML = '<div class="label"><span class="notice-icon">🏆</span><span>幸运榜</span></div><span class="marquee-empty">暂无可显示的揭晓记录，开奖后将在这里滚动公示</span>';
    return;
  }
  const items = feed.concat(feed).map(w =>
    `<span class="item">🎉 <b>${escapeHtml(w.winnerName)}</b> 用 <b>$${escapeHtml(w.price)}</b> 夺得 <b>${escapeHtml(w.productName)}</b>（幸运号 ${w.winNumber}）</span>`
  ).join('');
  el.innerHTML = `<div class="label"><span class="notice-icon">🏆</span><span>幸运榜</span></div><div class="marquee-window"><div class="track">${items}</div></div>`;
}

/* ---- 倒计时工具 ---- */
function fmtCountdown(drawTime) {
  const left = drawTime - Date.now();
  if (left <= 0) return null;
  const min = Math.floor(left / 60000);
  const sec = Math.floor((left % 60000) / 1000);
  return min > 0 ? `${min}:${String(sec).padStart(2, '0')}` : `${sec}秒`;
}

let _countdownTimer = null;
function countdownContent(t, participated) {
  const countdown = t ? `⏰ <span class="card-countdown-time">${t}</span> 后开奖` : '🎲 正在揭晓...';
  return countdown + (participated ? '<div class="card-participation-note">您已参与本商品，敬请关注开奖结果</div>' : '');
}
function startCountdownTimer() {
  if (_countdownTimer) return;
  _countdownTimer = setInterval(() => {
    const blocks = document.querySelectorAll('.card-countdown[data-draw-time]');
    if (!blocks.length) { clearInterval(_countdownTimer); _countdownTimer = null; return; }
    blocks.forEach(el => {
      const t = fmtCountdown(Number(el.dataset.drawTime));
      el.innerHTML = countdownContent(t, el.dataset.participated === 'true');
      if (!t) {
        el.classList.add('card-countdown-now');
        delete el.dataset.drawTime;
      }
    });
  }, 1000);
}

/* ---- 商品网格 ---- */
function cardHtml(p, index = 0) {
  const percent = pct(p);
  const remain = p.totalShares - p.soldShares;
  const done = p.status === 'revealed';
  const drawing = p.status === 'drawing';
  const unavailable = p.status === 'unavailable';
  const badge = done ? '<span class="badge done">已揭晓</span>'
    : drawing ? '<span class="badge drawing">揭晓中</span>'
    : unavailable ? '<span class="badge unavailable">暂不可售</span>'
    : '<span class="badge">进行中</span>';
  let countdownBlock = '';
  if (drawing) {
    const t = p.drawTime ? fmtCountdown(p.drawTime) : null;
    const participated = !!Store.currentUser() && Store.myOrders().some(o => o.productId === p.id && o.count > 0);
    countdownBlock = `<div class="card-countdown${t ? '' : ' card-countdown-now'}"${t ? ` data-draw-time="${p.drawTime}"` : ''} data-product-id="${escapeHtml(p.id)}" data-participated="${participated}">${countdownContent(t, participated)}</div>`;
  }
  // 封面:优先用真实商品图(gallery第一张),否则显示emoji
  const cover = (p.gallery && p.gallery.length && p.gallery[0].url)
    ? `<img src="${escapeHtml(cardImageUrl(p.gallery[0].url))}" data-original-src="${escapeHtml(p.gallery[0].url)}" onerror="this.onerror=null;this.src=this.dataset.originalSrc" alt="${escapeHtml(p.name)}" loading="${index < 4 ? 'eager' : 'lazy'}" decoding="async" style="width:100%;height:100%;object-fit:contain;background:#fff">`
    : escapeHtml(p.img || '🎁');
  let buySection = '';
  if (p.status === 'active' && !p.pricingPending) {
    buySection = `
      <div class="card-buy-section" onclick="event.stopPropagation()">
        <div class="card-qty">
          <button onclick="cardStep('${p.id}',-1)">−</button>
          <input id="cqty-${p.id}" type="number" value="1" min="1" max="${remain}">
          <button onclick="cardStep('${p.id}',1)">＋</button>
        </div>
        <div class="card-quick-pick">
          <span onclick="cardSet('${p.id}',1)">1 份</span>
          <span onclick="cardSet('${p.id}',5)">5 份</span>
          <span onclick="cardSet('${p.id}',10)">10 份</span>
          <span onclick="cardSet('${p.id}',${remain})">全包 (${remain})</span>
        </div>
        <button class="card-buy-btn" id="cbtn-${p.id}" onclick="cardBuy('${p.id}')">立即夺宝 ($${p.price}/份)</button>
      </div>`;
  }
  if(p.pricingPending)buySection='<div class="card-buy-section">商品价格待核实，暂未开放参与</div>';
  if(unavailable)buySection='<div class="card-stock-note">暂不可参与</div>';
  return `
    <div class="card" onclick="location.href='detail.html?id=${p.id}'">
      <div class="thumb">${cover}</div>
      <div class="body">
        <div class="sku-line"><code class="sku">${escapeHtml(p.sku || '')}</code></div>
        <div class="name">${escapeHtml(p.name)}</div>
        <div class="period">${escapeHtml(p.period)} · <b>$${p.price}</b>/份
          ${badge}</div>
        <div class="progress"><i style="width:${percent}%"></i></div>
        <div class="progress-meta">
          <span>总 ${p.pricingPending?'待定':p.totalShares} 份 · 已售 ${p.soldShares} 份</span>
          ${done ? `<span class="remain">幸运号 <b>${p.winNumber}</b></span>`
                 : `<span class="remain">剩 <b>${p.pricingPending?'待定':remain}</b> 份</span>`}
        </div>
        <div class="card-free-quota"><div>完成度 <b>${percent}%</b> · 满额后倒计时开奖</div><div>${p.freeQuota > 0 ? `免费共 <b>${p.freeQuota}</b> 份 · 剩 <b>${Math.max(0,p.freeQuota-(p.freeUsed||0))}</b> 份` : '免费共 0 份 · 剩 0 份'} · 每人每商品限 1 份</div></div>
        ${countdownBlock}
        ${buySection}
      </div>
    </div>`;
}
function cardImageUrl(url) {
  try {
    const image = new URL(url);
    if (image.hostname === 'm.media-amazon.com' && /^\/images\/I\/[^/]+\._(?:AC_)?SL\d+_\.jpg$/.test(image.pathname)) {
      image.pathname = image.pathname.replace(/\._(?:AC_)?SL\d+_\.jpg$/, '._AC_SL600_.jpg');
      return cachedProductImage(image.href);
    }
  } catch (_) {}
  return cachedProductImage(url);
}
let activeCat = 'all';
let currentPage = 1;
let activeSearch='';
const catalogKey=()=>JSON.stringify([activeCat,currentPage,activeSearch]);
const PAGE_SIZE = window.innerWidth <= 600 ? 8 : 16;
function searchCatalog(value){activeSearch=String(value||'').trim().slice(0,100);currentPage=1;document.getElementById('catalog-search').value=activeSearch;document.getElementById('catalog-clear').style.display=activeSearch?'inline-block':'none';renderGrid();}

function renderCatTabs() {
  const tabs = [{ key: 'all', name: '全部商品', icon: '🏷️' }].concat(Store.listCategories().filter(c=>c.productCount!==0));
  document.querySelector('#cat-tabs .category-options').innerHTML = tabs.map(c =>
    `<span class="cat-tab${c.key === activeCat ? ' active' : ''}" onclick="selectCat('${c.key}')">${escapeHtml(c.icon)} ${escapeHtml(c.name)}</span>`
  ).join('');
}

function selectCat(key) {
  activeCat = key;
  currentPage = 1;
  renderCatTabs();
  renderGrid();
}

let gridRequest=0;
let catalogRetryTimer = null;
let catalogSlowTimer = null;
let catalogFailures = 0;
let displayedCatalogKey = '';
let homeDrawingIds = [];
let homeDrawPollTimer = null;
let homeDrawPolling = false;
function scheduleHomeDrawPoll() {
  clearTimeout(homeDrawPollTimer);
  if (!document.hidden && homeDrawingIds.length && !homeDrawPolling)
    homeDrawPollTimer = setTimeout(pollHomeDraws, 5000);
}
async function pollHomeDraws() {
  if (document.hidden || homeDrawPolling) return;
  homeDrawPolling = true;
  try {
    const results = await Promise.all(homeDrawingIds.map(async id => {
      const result = await Store.refreshProduct(id);
      return result.ok && Store.getProduct(id)?.status !== 'drawing';
    }));
    if (results.some(Boolean)) {
      await Promise.all([renderGrid(), Store.refreshWinners(), Store.refreshNotifications()]);
      renderMarquee();
      renderDrawNotification();
      checkUnclaimedWins();
    }
  } finally {
    homeDrawPolling = false;
    scheduleHomeDrawPoll();
  }
}
async function renderGrid({ resetQuantities = false } = {}) {
  clearTimeout(catalogRetryTimer);
  clearTimeout(catalogSlowTimer);
  const seq=++gridRequest;
  const requestedKey = catalogKey();
  const grid=document.getElementById('grid');
  grid.setAttribute('aria-busy', 'true');
  if (displayedCatalogKey !== requestedKey) {
    homeDrawingIds = [];
    scheduleHomeDrawPoll();
    removePagination();
    // Keep the initial skeleton, but never display a previous category/page as the new one.
    if (!grid.querySelector('.catalog-loading')) {
      grid.innerHTML = '<div class="catalog-loading" role="status"><p>正在加载商品…</p><div class="catalog-skeletons" aria-hidden="true"><i></i><i></i><i></i><i></i></div></div>';
    }
  }
  grid.querySelectorAll('.card-buy-btn').forEach(button => { button.disabled = true; });
  catalogSlowTimer = setTimeout(() => {
    if (seq !== gridRequest) return;
    const loading = grid.querySelector('.catalog-loading');
    if (!loading) return;
    loading.querySelector('p').textContent = '连接商品服务较慢，正在尝试恢复…';
    if (!loading.querySelector('button')) {
      const retry = document.createElement('button');
      retry.className = 'btn ghost';
      retry.textContent = '重新连接';
      retry.onclick = () => { renderGrid(); recoverHomeSections(); };
      loading.append(retry);
    }
  }, 8000);
  const r=await Store.catalog(currentPage,PAGE_SIZE,activeCat,'active',activeSearch).catch(() => ({ok:false}));
  if(seq!==gridRequest)return;
  clearTimeout(catalogSlowTimer);
  document.body.classList.remove('home-catalog-loading');
  grid.setAttribute('aria-busy', 'false');
  if(!r.ok){
    const existing = displayedCatalogKey === requestedKey && grid.querySelector('.card');
    if (!existing) grid.innerHTML = '';
    grid.querySelector('.catalog-error')?.remove();
    const notice = document.createElement('div');
    notice.className = 'empty catalog-error';
    notice.style.gridColumn = '1 / -1';
    notice.innerHTML = `${existing ? '连接暂时中断，以下为上次加载内容，暂不可购买。' : '商品加载失败，正在等待恢复。'}<button class="btn ghost" onclick="renderGrid()">重试</button>`;
    grid.prepend(notice);
    grid.querySelectorAll('.card-buy-btn').forEach(button => { button.disabled = true; });
    const delay = Math.min(60000, 15000 * 2 ** Math.min(catalogFailures++, 2));
    if (!document.hidden) catalogRetryTimer = setTimeout(renderGrid, delay);
    return;
  }
  catalogFailures = 0;
  const quantities = new Map();
  const focusedId = grid.contains(document.activeElement) ? document.activeElement.id : null;
  if (!resetQuantities && displayedCatalogKey === requestedKey) {
    grid.querySelectorAll('.card-qty input').forEach(input => quantities.set(input.id, input.value));
  }
  displayedCatalogKey = requestedKey;
  const pageItems=r.products,total=r.total??pageItems.length,totalPages=r.pages||Math.ceil(total/PAGE_SIZE)||1;
  homeDrawingIds = pageItems.filter(p => p.status === 'drawing').map(p => p.id);
  scheduleHomeDrawPoll();
  if(currentPage>totalPages){currentPage=totalPages;return renderGrid();}
  if (!total) {
    grid.innerHTML = activeSearch?'<div class="empty">未找到匹配商品，请尝试其他名称或 SKU。</div>':'<div class="empty">该类别下暂无商品。</div>';
    removePagination();
    return;
  }
  grid.innerHTML = pageItems.map(cardHtml).join('');
  grid.querySelectorAll('.card-qty input').forEach(input => {
    if (!quantities.has(input.id)) return;
    const value = quantities.get(input.id);
    const count = Number(value);
    input.value = Number.isSafeInteger(count) && count > 0 ? Math.min(count, Number(input.max)) : value;
  });
  if (quantities.has(focusedId)) document.getElementById(focusedId)?.focus({preventScroll:true});
  startCountdownTimer();
  renderPagination(totalPages, total);
}

function renderPagination(totalPages, total) {
  let pg = document.getElementById('pagination');
  if (!pg) {
    pg = document.createElement('div');
    pg.id = 'pagination';
    pg.className = 'pagination';
    document.getElementById('grid').after(pg);
  }
  pg.innerHTML = `
    <button onclick="goPage(${currentPage - 1})" ${currentPage <= 1 ? 'disabled' : ''}>上一页</button>
    <span class="page-info">第 ${currentPage} / ${totalPages} 页 · 共 ${total} 件 · 每页 ${PAGE_SIZE} 件</span>
    <button onclick="goPage(${currentPage + 1})" ${currentPage >= totalPages ? 'disabled' : ''}>下一页</button>`;
}
function removePagination() {
  const pg = document.getElementById('pagination');
  if (pg) pg.remove();
}
function goPage(n) {
  currentPage = n;
  renderGrid();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---- 晒单展示区 ---- */
async function renderShowcase() {
  const wrap = document.getElementById('showcase');
  const items = await Store.getApprovedShowcases();
  if (!items.length) {
    wrap.innerHTML = `
      <div class="page-title">🎬 幸运晒单</div>
      <div class="empty">揭晓后，幸运儿的收货照片和视频会展示在这里。</div>`;
    return;
  }
  const cards = items.map(s => {
    const media = s.media_type === 'video'
      ? `<video class="media" src="${escapeHtml(s.media_url)}" preload="none" controls muted></video>`
      : `<div class="media"><img src="${escapeHtml(s.media_url)}" loading="lazy" decoding="async" alt="" style="width:100%;height:100%;object-fit:cover"></div>`;
    const likes = Number(s.likes) || 0;
    return `<a href="showcase.html?id=${s.id}" class="showcase-item">${media}
      <div class="cap">${esc(s.caption || s.product_name || '')}</div>
      <div class="sc-card-bottom">
        <div class="meta">${escapeHtml(s.emoji||'🎁')} ${esc(s.product_name||'')} · ${esc(s.user_name||'幸运用户')}</div>
        <span class="sc-card-like" data-id="${s.id}" onclick="scLike(event,this)">🤍 <span class="sc-like-n">${likes}</span></span>
      </div>
    </a>`;
  }).join('');
  wrap.innerHTML = `
    <div class="page-title">🎬 幸运晒单</div>
    <div class="showcase-grid">${cards}</div>`;
}

async function scLike(e, el) {
  e.preventDefault();
  e.stopPropagation();
  if (!Store.isLoggedIn()) { toast('请先登录'); return; }
  const id = el.dataset.id;
  el.style.pointerEvents = 'none';
  const r = await Store.toggleShowcaseLike(id);
  if (r.ok) {
    el.querySelector('.sc-like-n').textContent = r.likes;
    el.childNodes[0].textContent = r.liked ? '❤️ ' : '🤍 ';
  }
  el.style.pointerEvents = '';
}

function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

function renderAll() {
  renderMarquee();
  renderLiveFeed();
  renderCatTabs();
  renderGrid();
  startCountdownTimer();
}

/* ---- 首页快速购买 ---- */
function cardStep(pid, d) {
  const el = document.getElementById('cqty-' + pid);
  if (!el) return;
  const p = Store.getProduct(pid);
  const max = p ? p.totalShares - p.soldShares : 999;
  el.value = Math.max(1, Math.min(max, (parseInt(el.value) || 1) + d));
}
function cardSet(pid, v) {
  const el = document.getElementById('cqty-' + pid);
  if (el) el.value = Math.max(1, Math.min(Number(el.max), v));
}
function catalogAllowsPurchase(pid) {
  const grid = document.getElementById('grid');
  const button = document.getElementById('cbtn-' + pid);
  return grid.getAttribute('aria-busy') === 'false'
    && displayedCatalogKey === catalogKey()
    && !grid.querySelector('.catalog-error') && button && !button.disabled;
}
let cardBuying=false;
async function cardBuy(pid) {
  if(cardBuying)return;cardBuying=true;
  try {
  await Store.homeLoads.session;
  if (Store.hasError('/auth/me')) { toast('登录状态暂未确认，请稍后重试'); return; }
  if (!requireLogin()) return;
  if (!catalogAllowsPurchase(pid)) { toast('商品信息正在更新，请稍后重试'); return; }
  const el = document.getElementById('cqty-' + pid);
  const count = Number(el?.value);
  if (!Number.isSafeInteger(count) || count < 1) { toast('请输入至少 1 份的整数'); return; }

  const p = Store.getProduct(pid);
  if (!p || p.status !== 'active' || p.pricingPending) { toast('该商品暂不可购买'); return; }
  if (count > p.totalShares - p.soldShares) { toast('购买份数不能超过剩余份数'); return; }
  const u = Store.currentUser();
  const myUsedFree = Store.myOrders().filter(o => o.productId === pid).reduce((s, o) => s + (o.freeUsed || 0), 0) > 0;
  const quota = p.freeQuota || 0;
  const poolLeft = Math.max(0, quota - (p.freeUsed || 0));
  const canUseFree = u.freeCoins >= 1 && poolLeft > 0 && !myUsedFree;

  let useFree = false;
  if (canUseFree) {
    useFree = await showCardCoinChoice(u, p);
    if (useFree === null) return;
  }
  if (!catalogAllowsPurchase(pid)) { toast('商品信息已更新，请重新确认后购买'); return; }

  const btn = document.getElementById('cbtn-' + pid);
  if (btn) { btn.disabled = true; btn.textContent = '处理中…'; }
  try {
    const r = await Store.buyShares(pid, count, useFree);
    if (r.needRecharge) { toast(r.msg); setTimeout(() => openRecharge('home'), 700); return; }
    if (r.ok) {
      const o = r.order;
      let extra = '';
      if (o && o.freeUsed > 0) extra = `（免费 ${o.freeUsed} + 充值 ${o.paidUsed}）`;
      toast((r.msg || '购买成功') + extra);
      await Store.refreshMe();
      renderTopbar('home');
      renderGrid({resetQuantities:true});
    } else { toast(r.msg || '购买失败'); }
  } catch (e) { toast('网络异常，请重试'); }
  finally {
    if (btn) {
      const grid = document.getElementById('grid');
      btn.disabled = grid.getAttribute('aria-busy') === 'true' || !!grid.querySelector('.catalog-error');
      const pp = Store.getProduct(pid); btn.textContent = `立即夺宝 ($${pp?.price||1}/份)`;
    }
  }
  } finally {cardBuying=false;}
}

function showCardCoinChoice(u, p) {
  return new Promise((resolve) => {
    const mask = document.createElement('div');
    mask.className = 'coin-choice-mask';
    mask.innerHTML = `
      <div class="coin-choice-modal">
        <div class="coin-choice-title">选择支付方式</div>
        <div class="coin-choice-info">充值金币：<b>${u.paidCoins||0}</b> · 免费金币：<b>${u.freeCoins||0}</b></div>
        <div class="coin-choice-tip">每人每商品限用 1 次免费金币</div>
        <div class="coin-choice-btns">
          <button class="btn coin-choice-free">使用免费金币</button>
          <button class="btn ghost coin-choice-paid">使用充值金币</button>
        </div>
        <a href="#" class="coin-choice-cancel">取消</a>
      </div>`;
    document.body.appendChild(mask);
    mask.querySelector('.coin-choice-free').onclick = () => { mask.remove(); resolve(true); };
    mask.querySelector('.coin-choice-paid').onclick = () => { mask.remove(); resolve(false); };
    mask.querySelector('.coin-choice-cancel').onclick = (e) => { e.preventDefault(); mask.remove(); resolve(null); };
  });
}

function syncHomeIdentity() {
  renderTopbar('home');
  document.querySelectorAll('.card-countdown').forEach(el => {
    const participated = !!Store.currentUser() && Store.myOrders().some(o => o.productId === el.dataset.productId && o.count > 0);
    el.dataset.participated = String(participated);
    el.innerHTML = countdownContent(el.dataset.drawTime ? fmtCountdown(Number(el.dataset.drawTime)) : null, participated);
  });
}
function bootHome() {
  document.getElementById('catalog-search-form')?.addEventListener('submit',event=>{event.preventDefault();searchCatalog(document.getElementById('catalog-search').value);});
  document.getElementById('catalog-clear')?.addEventListener('click',()=>searchCatalog(''));
  renderMobNav('home', null);
  const grid = document.getElementById('grid');
  const sidebar = document.querySelector('.left-col');
  const syncSidebarHeight = () => {
    const card = grid.querySelector('.card');
    if (window.innerWidth > 900 && card) {
      sidebar.style.setProperty('--catalog-row-height', `${card.getBoundingClientRect().height}px`);
    } else {
      sidebar.style.removeProperty('--catalog-row-height');
    }
  };
  new ResizeObserver(syncSidebarHeight).observe(grid);
  window.addEventListener('resize', syncSidebarHeight);
  renderCatTabs();
  renderGrid();
  renderShowcase();
  const loads = Store.homeLoads;
  loads.categories.then(renderCatTabs);
  loads.winners.then(renderMarquee);
  loads.recent.then(renderLiveFeed);
  loads.session.then(async () => {
    syncHomeIdentity();
    await Store.refreshNotifications();
    renderDrawNotification();
    checkUnclaimedWins();
  });
}
bootHome();

let homeRecoveryTimer = null;
let homeRecoveryDelay = 15000;
async function recoverHomeSections() {
  clearTimeout(homeRecoveryTimer);
  if (document.hidden) return;
  await Store.retryHomeData();
  syncHomeIdentity();
  if (Store.hasError('/showcase/approved')) await renderShowcase();
  await Store.refreshNotifications();
  renderDrawNotification(); checkUnclaimedWins();
  renderCatTabs(); renderMarquee(); renderLiveFeed();
  if (Store.errors().length) {
    homeRecoveryTimer = setTimeout(recoverHomeSections, homeRecoveryDelay);
    homeRecoveryDelay = Math.min(60000, homeRecoveryDelay * 2);
  } else homeRecoveryDelay = 15000;
}
Store.ready.then(() => {
  if (Store.errors().length) homeRecoveryTimer = setTimeout(recoverHomeSections, 15000);
});
window.addEventListener('home-retry', () => { renderGrid(); recoverHomeSections(); renderShowcase(); });

// 页面恢复可见时刷新商品数据（解决从详情页返回时数据过期问题）
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(catalogRetryTimer);
  if (document.hidden) clearTimeout(homeRecoveryTimer);
  scheduleHomeDrawPoll();
  if (!document.hidden) {
    recoverHomeSections();
    Promise.all([Store.refreshRecentBuys(), Store.refreshWinners()]).then(() => {
      renderAll();
    }).catch(() => {});
  }
});
