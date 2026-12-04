import pool from '../db.js';
import {getConfig, walletTx, withTransaction} from './helpers.js';
import {vmConfigured, verifyVM, usdCents} from './vmPay.js';
import {audit} from './operations.js';

export const TERMS_VERSION = '2026-12-04-v3';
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
  const contactReady = emailReady;
  return {id:'monthly-999',name:'首次充值',amount:'9.99',currency:'USD',billing:'monthly',
    coins:validCoins?coins:null,baseCoins:validCoins?baseCoins:null,bonusCoins:validCoins?bonusCoins:null,
    validDays:null,neverExpires:true,termsVersion:TERMS_VERSION,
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
    // Same user-first lock order as purchase/refund prevents concurrent balance changes.
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[rows[0].user_id]);
    const sub=(await client.query('SELECT * FROM memberships WHERE id=$1 FOR UPDATE',[fields.orderNum])).rows[0];
    if (amount!==Number(sub.amount_cents)) throw Object.assign(new Error('VM payment amount mismatch'),{status:400});
    const old=(await client.query('SELECT * FROM membership_payment_events WHERE channel_id=$1 AND trans_id=$2',[fields.channelId,fields.transID])).rows[0];
    if (old) {
      if (old.membership_id!==sub.id || Number(old.amount_cents)!==amount || old.code!==fields.code)
        throw Object.assign(new Error('VM transaction conflict'),{status:409});
      await audit(client,'system:payment','vm-notification-replayed',sub.id,{transId:fields.transID,code:fields.code,credited:false});
      return {replayed:true};
    }
    if (!sub.last_paid_at && sub.provider_trans_id && sub.provider_trans_id!==fields.transID)
      throw Object.assign(new Error('VM initial transaction mismatch'),{status:400});
    const time=Date.now();
    await client.query('INSERT INTO membership_payment_events(channel_id,trans_id,membership_id,amount_cents,code,created_at) VALUES($1,$2,$3,$4,$5,$6)',
      [fields.channelId,fields.transID,sub.id,amount,fields.code,time]);
    if (fields.code!=='00') {
      if (!sub.last_paid_at) await client.query("UPDATE memberships SET status='payment_failed',updated_at=$1 WHERE id=$2",[time,sub.id]);
      await audit(client,'system:payment','vm-notification-failed',sub.id,{transId:fields.transID,code:fields.code,credited:false});
      return {paid:false};
    }
    const baseCoins=Number(sub.base_coins_per_period),bonusCoins=Number(sub.bonus_coins_per_period);
    if(!Number.isSafeInteger(baseCoins)||baseCoins<1||!Number.isSafeInteger(bonusCoins)||bonusCoins<0||baseCoins+bonusCoins!==Number(sub.coins_per_period))
      throw Object.assign(new Error('Invalid coin allocation for VM order'),{status:409});
    const ref=`${sub.last_paid_at?'续费':'首次充值'} USD 9.99，永久有效；订单:${sub.id}；交易:${fields.transID}`;
    await walletTx(sub.user_id,'recharge',baseCoins,`充值金币；${ref}`,client);
    if(bonusCoins>0)await walletTx(sub.user_id,'grant',bonusCoins,`赠送免费金币；${ref}`,client);
    // A paid callback never silently re-enables an already requested/confirmed cancellation.
    const status=['cancel_requested','cancelled'].includes(sub.status)?sub.status:'active';
    await client.query('UPDATE memberships SET status=$1,last_paid_at=$2,updated_at=$2,provider_trans_id=COALESCE(provider_trans_id,$3) WHERE id=$4',
      [status,time,fields.transID,sub.id]);
    await audit(client,'system:payment','vm-notification-paid',sub.id,{transId:fields.transID,amountCents:amount,baseCoins,bonusCoins,credited:true});
    return {paid:true,coins:Number(sub.coins_per_period),baseCoins,bonusCoins};
  });
}

export async function getPublicMembershipPlan() { return publicMembershipPlan(await getConfig()); }
