import crypto from 'node:crypto';

const newId = prefix => prefix + crypto.randomBytes(12).toString('hex');

export async function membershipBalance(client, userId) {
  const {rows} = await client.query('SELECT COALESCE(SUM(remaining),0) AS balance FROM membership_coin_lots WHERE user_id=$1', [userId]);
  return Number(rows[0]?.balance || 0);
}

async function ledger(client, userId, kind, amount, ref, time) {
  await client.query('INSERT INTO wallet_tx(id,user_id,kind,amount,balance,ref,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [newId('tx_'),userId,kind,amount,await membershipBalance(client,userId),ref,time]);
}

// Callers lock the user first. All coin lots are permanent and consumed in issuance order.
export async function consumeMembershipCoins(client, userId, cost, orderId, time = Date.now()) {
  const {rows} = await client.query('SELECT * FROM membership_coin_lots WHERE user_id=$1 AND remaining>0 ORDER BY issued_at,id FOR UPDATE',[userId]);
  let left = cost;
  for (const lot of rows) {
    const used = Math.min(left, Number(lot.remaining));
    if (!used) break;
    await client.query('UPDATE membership_coin_lots SET remaining=remaining-$1 WHERE id=$2',[used,lot.id]);
    await client.query('INSERT INTO membership_coin_spends(order_id,lot_id,amount) VALUES($1,$2,$3)',[orderId,lot.id,used]);
    left -= used;
  }
  const used = cost-left;
  if (used) await ledger(client,userId,'membership-spend',-used,'会员金币参与 订单:'+orderId,time);
  return used;
}

export async function refundMembershipCoins(client, userId, orderId, time = Date.now()) {
  const {rows} = await client.query('SELECT s.* FROM membership_coin_spends s JOIN membership_coin_lots l ON l.id=s.lot_id WHERE s.order_id=$1 AND l.user_id=$2 AND s.refunded_at IS NULL FOR UPDATE OF s,l',[orderId,userId]);
  let restored = 0;
  for (const spend of rows) {
    await client.query('UPDATE membership_coin_lots SET remaining=remaining+$1 WHERE id=$2',[spend.amount,spend.lot_id]);
    restored += Number(spend.amount);
    await client.query('UPDATE membership_coin_spends SET refunded_at=$1 WHERE order_id=$2 AND lot_id=$3',[time,orderId,spend.lot_id]);
  }
  if (restored) await ledger(client,userId,'membership-refund',restored,'会员金币退款（永久有效） 订单:'+orderId,time);
  return restored;
}
