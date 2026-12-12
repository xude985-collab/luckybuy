import pool from '../db.js';
import {genId,withTransaction,walletTx} from './helpers.js';
import {audit,bad} from './operations.js';
import {createVMCheckout,validateVMNotification,vmConfigured} from './vmPay.js';

export async function createVMRecharge({userId,email,amount,bonus,requestKey,ip,userAgent}){
  if(!vmConfigured())throw bad('此支付方式暂未开通',503);
  if(typeof requestKey!=='string'||!/^[-a-f0-9]{36}$/i.test(requestKey))throw bad('支付请求编号无效');
  if(!Number.isSafeInteger(amount)||amount<1||amount>5000||!Number.isSafeInteger(bonus)||bonus<0||bonus>100000)throw bad('充值金额或赠送数量无效');
  const order=await withTransaction(async client=>{
    const user=(await client.query('SELECT disabled FROM users WHERE id=$1 FOR UPDATE',[userId])).rows[0];
    if(!user||user.disabled)throw bad('账号已停用',403);
    const old=(await client.query('SELECT * FROM recharges WHERE user_id=$1 AND request_key=$2',[userId,requestKey])).rows[0];
    if(old){
      if(old.method!=='vm'||Number(old.amount)!==amount)throw bad('支付请求编号已用于其他充值',409);
      return {...old,replayed:true};
    }
    const id=genId('rc_');
    await client.query("INSERT INTO recharges(id,user_id,amount,bonus,method,status,created_at,request_key) VALUES($1,$2,$3,$4,'vm','pending',$5,$6)",[id,userId,amount,bonus,Date.now(),requestKey]);
    return {id,amount,bonus,status:'pending',replayed:false};
  });
  if(order.replayed){
    if(order.status==='paid')return {ok:true,rechargeId:order.id,paymentStatus:'paid',replayed:true};
    if(order.status==='pending'&&order.checkout_url)return {ok:true,rechargeId:order.id,url:order.checkout_url,replayed:true};
    const error=bad(order.status==='pending'?'原订单结果待确认，请查询充值记录，勿重复支付':'原订单已结束，请重新发起充值',409);
    error.rechargeId=order.id;error.uncertain=order.status==='pending';throw error;
  }
  try{
    const site=new URL(process.env.SITE_URL||'https://luckybuy.vip');
    if(site.protocol!=='https:'||site.username||site.password)throw new Error('Invalid SITE_URL');
    const front=new URL('/recharge.html',site.origin);
    front.search=new URLSearchParams({result:'pending',id:order.id}).toString();
    const checkout=await createVMCheckout({kind:'recharge',amountCents:amount*100,orderNum:order.id,email,ip,userAgent,frontUrl:front.href,coins:amount+bonus});
    const saved=await pool.query('UPDATE recharges SET provider_trans_id=COALESCE(provider_trans_id,$1),checkout_url=$2 WHERE id=$3 AND (provider_trans_id IS NULL OR provider_trans_id=$1) RETURNING id',[checkout.transID,checkout.url,order.id]);
    if(!saved.rows.length)throw new Error('VM checkout transaction mismatch');
    return {ok:true,rechargeId:order.id,url:checkout.url};
  }catch(cause){
    if(cause.definiteRejection)await withTransaction(async client=>{
      const changed=await client.query("UPDATE recharges SET status='failed' WHERE id=$1 AND status='pending' RETURNING id",[order.id]);
      if(changed.rows.length)await audit(client,'system:payment','vm-recharge-create-rejected',order.id,{code:cause.code,httpStatus:cause.httpStatus});
    });
    if(cause.code==='VM_GATEWAY_COMPILE_ERROR')await withTransaction(client=>audit(client,'system:payment','vm-recharge-create-unconfirmed',order.id,{code:cause.code,httpStatus:cause.httpStatus,credited:false}));
    const error=bad(cause.publicMessage||'支付订单结果待确认，请查询充值记录，勿重复支付',cause.definiteRejection?503:502);
    error.rechargeId=order.id;error.uncertain=!cause.definiteRejection;throw error;
  }
}

export async function processVMRechargeNotification(fields){
  const amountCents=validateVMNotification(fields);
  const user=(await pool.query("SELECT user_id FROM recharges WHERE id=$1 AND method='vm'",[fields.orderNum])).rows[0];
  if(!user)throw bad('Unknown VM recharge order',404);
  return withTransaction(async client=>{
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[user.user_id]);
    const order=(await client.query("SELECT * FROM recharges WHERE id=$1 AND method='vm' FOR UPDATE",[fields.orderNum])).rows[0];
    if(Number(order.amount)*100!==amountCents)throw bad('VM payment amount mismatch');
    // Keep the shared VM transaction receipt namespace (the table name is historical).
    const old=(await client.query('SELECT * FROM membership_payment_events WHERE channel_id=$1 AND trans_id=$2',[fields.channelId,fields.transID])).rows[0];
    if(old){
      if(old.membership_id!==order.id||Number(old.amount_cents)!==amountCents||old.code!==fields.code)throw bad('VM transaction conflict',409);
      await audit(client,'system:payment','vm-recharge-notification-replayed',order.id,{transId:fields.transID,credited:false});
      return {replayed:true};
    }
    if(order.provider_trans_id&&order.provider_trans_id!==fields.transID)throw bad('VM recharge transaction mismatch');
    if(order.status==='paid')throw bad('VM recharge already settled',409);
    const time=Date.now();
    await client.query('INSERT INTO membership_payment_events(channel_id,trans_id,membership_id,amount_cents,code,created_at) VALUES($1,$2,$3,$4,$5,$6)',[fields.channelId,fields.transID,order.id,amountCents,fields.code,time]);
    if(fields.code!=='00'){
      await client.query("UPDATE recharges SET status='failed' WHERE id=$1",[order.id]);
      await audit(client,'system:payment','vm-recharge-notification-failed',order.id,{transId:fields.transID,code:fields.code,credited:false});
      return {paid:false};
    }
    await walletTx(order.user_id,'recharge',Number(order.amount),`VM 单次充值 $${order.amount}；订单:${order.id}；交易:${fields.transID}`,client);
    if(Number(order.bonus)>0)await walletTx(order.user_id,'grant',Number(order.bonus),`充值赠送免费金币；订单:${order.id}；交易:${fields.transID}`,client);
    await client.query("UPDATE recharges SET status='paid',paid_at=$1,provider_trans_id=COALESCE(provider_trans_id,$2) WHERE id=$3",[time,fields.transID,order.id]);
    await audit(client,'system:payment','vm-recharge-notification-paid',order.id,{transId:fields.transID,amountCents,baseCoins:Number(order.amount),bonusCoins:Number(order.bonus),credited:true});
    return {paid:true,baseCoins:Number(order.amount),bonusCoins:Number(order.bonus)};
  });
}
