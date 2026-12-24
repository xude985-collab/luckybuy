/* 幸运区：展示所有已揭晓商品 */

function winnerCardHtml(p) {
  const cover = (p.gallery && p.gallery.length && p.gallery[0].url)
    ? `<img src="${escapeHtml(p.gallery[0].url)}" alt="${escapeHtml(p.name)}" style="width:100%;height:100%;object-fit:contain;background:#fafafa">`
    : escapeHtml(p.img || '🎁');
  return `
    <div class="card winner-card" onclick="location.href='detail.html?id=${p.id}'">
      <div class="thumb">${cover}</div>
      <div class="body">
        <div class="sku-line"><code class="sku">${escapeHtml(p.sku || '')}</code></div>
        <div class="name">${escapeHtml(p.name)}</div>
        <div class="winner-result">
          <div class="winner-number">🎯 幸运号 <b>${p.winNumber ?? '—'}</b></div>
          <div class="winner-name">🎉 幸运儿：<b>${escapeHtml(p.winnerName || '暂无')}</b></div>
        </div>
        <button class="btn ghost" style="width:100%;margin-top:10px;font-size:13px">查看详情 & 验证</button>
      </div>
    </div>`;
}

let winnerPage=1;
async function renderWinners(page=1) {
  const grid = document.getElementById('winners-grid');
  const r=await Store.catalog(page,30,'all','done');
  if(!r.ok){grid.textContent='加载失败，请稍后重试';return;}
  winnerPage=page;const list=r.products||[];
  if (!list.length) {
    grid.innerHTML = '<div class="empty">暂无已揭晓商品，敬请期待！</div>';
    return;
  }
  grid.innerHTML = list.map(winnerCardHtml).join('');
  document.getElementById('winner-pages').innerHTML=`<button class="btn ghost" onclick="renderWinners(winnerPage-1)" ${page<=1?'disabled':''}>上一页</button> <span>第 ${page}/${r.pages||1} 页</span> <button class="btn ghost" onclick="renderWinners(winnerPage+1)" ${page>=(r.pages||1)?'disabled':''}>下一页</button>`;
}

onReady(() => {
  renderTopbar('winners');
  renderWinners();
});
