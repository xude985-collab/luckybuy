import pool from '../db.js';
import {getConfig, genId, withTransaction} from './helpers.js';
import {membershipBalance, expireUserLots, MEMBERSHIP_TTL} from './membershipCoins.js';
import {vmConfigured, verifyVM, usdCents} from './vmPay.js';

export const TERMS_VERSION = '2026-12-03-v1';
export function publicMembershipPlan(config = {}) {
  const hasEnvironmentPlan = !!(process.env.MEMBERSHIP_BASE_COINS || process.env.MEMBERSHIP_COINS);
  const hasBreakdown = hasEnvironmentPlan ? !!process.env.MEMBERSHIP_BASE_COINS : config.membershipBaseCoins != null;
  const baseCoins = Number(hasEnvironmentPlan
    ? process.env.MEMBERSHIP_BASE_COINS || process.env.MEMBERSHIP_COINS
    : config.membershipBaseCoins ?? config.membershipCoins ?? 0);
  const bonusCoins = hasBreakdown ? Number(hasEnvironmentPlan ? process.env.MEMBERSHIP_BONUS_COINS || 0 : config.membershipBonusCoins ?? 0) : 0;
  const coins = baseCoins + bonusCoins;
  const email = String(process.env.SUPPORT_EMAIL || config.supportEmail || '');
  const social = String(process.env.SUPPORT_SOCIAL || config.supportSocial || '');
  const validCoins = Number.isSafeInteger(baseCoins) && baseCoins > 0
    && Number.isSafeInteger(bonusCoins) && bonusCoins >= 0 && Number.isSafeInteger(coins) && coins <= 100000;
  const emailReady = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const contactReady = emailReady && social.trim().length>0;
  return {id:'monthly-999',name:'会员套餐包',amount:'9.99',currency:'USD',billing:'monthly',
    coins:validCoins?coins:null,baseCoins:validCoins?baseCoins:null,bonusCoins:validCoins?bonusCoins:null,
    validDays:30,termsVersion:TERMS_VERSION,
    available:vmConfigured() && validCoins && contactReady,
    support:{email:emailReady?email:'',social:social.trim()}};
}

export async function processVMNotification(fields) {
  if (!vmConfigured()) throw Object.assign(new Error('VM not configured'),{status:503});
  if (!verifyVM(fields,process.env.VM_SECRET_KEY) || fields.channelId !== process.env.VM_CHANNEL_ID)
    throw Object.assign(new Error('VM signature verification failed'),{status:400});
  for (const key of ['orderNum','transID','code','msg','orderAmount']) {
    if (typeof fields[key] !== 'string' || (key !== 'msg' && !fields[key])) throw Object.assign(new Error('Invalid VM callback fields'),{status:400});
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(fields.transID)) throw Object.assign(new Error('Invalid VM transaction ID'),{status:400});
  let amount;
  try { amount=usdCents(fields.orderAmount); } catch { throw Object.assign(new Error('Invalid VM amount'),{status:400}); }
  const {rows} = await pool.query('SELECT user_id FROM memberships WHERE id=$1',[fields.orderNum]);
  if (!rows[0]) throw Object.assign(new Error('Unknown VM order'),{status:404});
  return withTransaction(async client => {
    // Same lock order as purchase/refund/expiry prevents concurrent overspend and deadlock.
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[rows[0].user_id]);
    const sub=(await client.query('SELECT * FROM memberships WHERE id=$1 FOR UPDATE',[fields.orderNum])).rows[0];
    if (amount!==Number(sub.amount_cents)) throw Object.assign(new Error('VM payment amount mismatch'),{status:400});
    const old=(await client.query('SELECT * FROM membership_payment_events WHERE channel_id=$1 AND trans_id=$2',[fields.channelId,fields.transID])).rows[0];
    if (old) {
      if (old.membership_id!==sub.id || Number(old.amount_cents)!==amount || old.code!==fields.code)
        throw Object.assign(new Error('VM transaction conflict'),{status:409});
      return {replayed:true};
    }
    if (!sub.last_paid_at && sub.provider_trans_id && sub.provider_trans_id!==fields.transID)
      throw Object.assign(new Error('VM initial transaction mismatch'),{status:400});
    const time=Date.now();
    await client.query('INSERT INTO membership_payment_events(channel_id,trans_id,membership_id,amount_cents,code,created_at) VALUES($1,$2,$3,$4,$5,$6)',
      [fields.channelId,fields.transID,sub.id,amount,fields.code,time]);
    if (fields.code!=='00') {
      if (!sub.last_paid_at) await client.query("UPDATE memberships SET status='payment_failed',updated_at=$1 WHERE id=$2",[time,sub.id]);
      return {paid:false};
    }
    await expireUserLots(client,sub.user_id,time);
    const lotId=genId('ml_');
    await client.query('INSERT INTO membership_coin_lots(id,user_id,membership_id,payment_trans_id,amount,remaining,issued_at,expires_at) VALUES($1,$2,$3,$4,$5,$5,$6,$7)',
      [lotId,sub.user_id,sub.id,fields.transID,sub.coins_per_period,time,time+MEMBERSHIP_TTL]);
    await client.query('INSERT INTO wallet_tx(id,user_id,kind,amount,balance,ref,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [genId('tx_'),sub.user_id,'membership-grant',Number(sub.coins_per_period),await membershipBalance(client,sub.user_id,time),
        `会员${sub.last_paid_at?'续费':'首期'} USD 9.99，金币有效30天；订单:${sub.id}；交易:${fields.transID}`,time]);
    // A paid callback never silently re-enables an already requested/confirmed cancellation.
    const status=['cancel_requested','cancelled'].includes(sub.status)?sub.status:'active';
    await client.query('UPDATE memberships SET status=$1,last_paid_at=$2,updated_at=$2,provider_trans_id=COALESCE(provider_trans_id,$3) WHERE id=$4',
      [status,time,fields.transID,sub.id]);
    return {paid:true,coins:Number(sub.coins_per_period)};
  });
}

export function startMembershipExpiryWorker() {
  let running=false;
  async function tick() {
    if(running)return;running=true;
    try {
      const {rows}=await pool.query('SELECT DISTINCT user_id FROM membership_coin_lots WHERE remaining>0 AND expires_at<=$1 LIMIT 100',[Date.now()]);
      for(const {user_id} of rows) await withTransaction(async client=>{
        await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[user_id]);
        await expireUserLots(client,user_id);
      });
    } finally {running=false;}
  }
  const timer=setInterval(()=>tick().catch(()=>console.error('[membership] expiry retry pending')),60000);
  timer.unref();
}

export async function getPublicMembershipPlan() { return publicMembershipPlan(await getConfig()); }
