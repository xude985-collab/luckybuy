/* 我的记录：参与订单 + 幸运标记 + 填地址 */

function inviteCard(u) {
  const link = new URL('/login?ref=' + encodeURIComponent(u.inviteCode), location.origin).href;
  const invites = u.invites || 0;
  const earned = u.inviteEarned || 0;
  return `
    <div class="invite-card">
      <div class="invite-bal">
        <span>充值金币 <b>${u.paidCoins || 0}</b></span>
        <span>免费金币 <b>${u.freeCoins || 0}</b></span>
      </div>
      <div class="invite-title">邀请好友，双方得金币</div>
      <div class="invite-code-row">
        <span class="invite-code">${u.inviteCode}</span>
        <button class="btn ghost" onclick="copyText('${u.inviteCode}')">复制邀请码</button>
      </div>
      <div class="invite-link-row">
        <input readonly value="${link}" id="inviteLink">
        <button class="btn" onclick="copyText(document.getElementById('inviteLink').value)">复制链接</button>
      </div>
      <div class="invite-stat">已成功邀请 <b>${invites}</b> 人 · 累计获得 <b>${earned}</b> 金币</div>
    </div>`;
}

function copyText(t) {
  if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => toast('已复制'), () => toast('复制失败，请手动复制'));
  else toast('请手动复制：' + t);
}

function isMobile() { return window.innerWidth <= 600; }

function render() {
  const box = document.getElementById('orders');
  if (!Store.isLoggedIn()) {
    box.innerHTML = '<div class="empty">请先 <a href="login.html" style="color:#ff5722">登录</a> 查看你的记录</div>';
    return;
  }
  const u = Store.currentUser();
  const card = inviteCard(u);
  const orders = Store.myOrders();
  if (!orders.length) {
    box.innerHTML = card + '<div class="empty">还没有参与记录，去首页夺宝试试～</div>';
    return;
  }
  if (isMobile()) {
    box.innerHTML = card + renderOrderCards(orders);
  } else {
    box.innerHTML = card + renderOrderTable(orders);
  }
}

function orderProductLink(o) {
  const name = escapeHtml(o.productName);
  if (!o.productId) return name;
  return `<a class="order-product-link" href="detail.html?id=${escapeHtml(encodeURIComponent(o.productId))}">${name}</a>`;
}

function renderOrderTable(orders) {
  const rows = orders.map(o => {
    const p = Store.getProduct(o.productId);
    const revealed = o.productStatus === 'revealed' || (p && p.status === 'revealed');
    const won = revealed && o.numbers.includes(o.winNumber ?? p?.winNumber);
    const nums = o.numbers.length > 10
      ? o.numbers.slice(0, 10).join(', ') + ` … 共 ${o.numbers.length} 个`
      : o.numbers.join(', ');
    let result = '进行中';
    if (revealed) {
      if (won) {
        result = o.address
          ? '<span class="win-tag">🎉 幸运中选 · 地址已提交</span>'
          : `<span class="win-tag">🎉 幸运中选</span> ` +
            `<button class="btn" style="padding:4px 12px;font-size:12px" onclick="fillAddress('${o.id}')">填地址</button>`;
      } else {
        result = '未中选';
      }
    }
    return `<tr>
      <td>${orderProductLink(o)}<br><small style="color:#999">${escapeHtml(o.period)}</small></td>
      <td>${o.count} 份</td>
      <td>$${o.cost}</td>
      <td class="nums">${nums}</td>
      <td>${result}</td>
      <td><small>${o.time.slice(0, 16).replace('T', ' ')}</small></td>
    </tr>`;
  }).join('');
  return `<table>
    <thead><tr>
      <th>商品</th><th>份数</th><th>花费</th><th>幸运号码</th><th>结果</th><th>时间</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderOrderCards(orders) {
  return '<div class="order-cards">' + orders.map(o => {
    const p = Store.getProduct(o.productId);
    const revealed = o.productStatus === 'revealed' || (p && p.status === 'revealed');
    const won = revealed && o.numbers.includes(o.winNumber ?? p?.winNumber);
    const nums = o.numbers.length > 8
      ? o.numbers.slice(0, 8).join(', ') + ` …共${o.numbers.length}个`
      : o.numbers.join(', ');
    let result = '<span style="color:#888">进行中</span>';
    if (revealed) {
      if (won) {
        result = o.address
          ? '<span class="win-tag">🎉 幸运中选 · 已填地址</span>'
          : `<span class="win-tag">🎉 幸运中选</span> <button class="btn" style="padding:4px 10px;font-size:11px" onclick="fillAddress('${o.id}')">填地址</button>`;
      } else {
        result = '<span style="color:#999">未中选</span>';
      }
    }
    return `<div class="order-card">
      <div class="order-card-top">
        <span class="order-card-name">${orderProductLink(o)}</span>
        <span class="order-card-time">${o.time.slice(5, 16).replace('T', ' ')}</span>
      </div>
      <div class="order-card-meta">${o.count}份 · $${o.cost} · ${escapeHtml(o.period)}</div>
      <div class="order-card-nums">号码：${nums}</div>
      <div class="order-card-result">${result}</div>
    </div>`;
  }).join('') + '</div>';
}

async function fillAddress(orderId) {
  const order = Store.myOrders().find(o => o.id === orderId);
  if (!order) { toast('订单不存在，请刷新重试'); return; }
  const name = prompt('收件人姓名：'); if (!name) return;
  const phone = prompt('联系电话：'); if (!phone) return;
  const addr = prompt('详细收货地址：'); if (!addr) return;
  const r = await Store.saveAddress(order.productId, { name, phone, address: addr });
  toast(r.msg);
  render();
}

onReady(() => { renderTopbar('orders'); render(); });
