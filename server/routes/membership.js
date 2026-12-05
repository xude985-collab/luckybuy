import express from 'express';
import pool from '../db.js';
import {attachUser,requireAuth,requireAdmin,withTransaction,genId,totalCoins} from '../lib/helpers.js';
import {getPublicMembershipPlan,processVMNotification,TERMS_VERSION} from '../lib/membership.js';
import {createVMCheckout} from '../lib/vmPay.js';
import {audit,bad} from '../lib/operations.js';
import logger from '../lib/logger.js';
import {processVMRechargeNotification} from '../lib/vmRecharges.js';

const router=express.Router();
router.get('/plan',async(req,res,next)=>{try{res.json({ok:true,plan:await getPublicMembershipPlan()});}catch(e){next(e);}});
router.use(attachUser);
router.get('/me',requireAuth,async(req,res,next)=>{try{
  const {rows}=await pool.query("SELECT id,status,amount_cents,coins_per_period,base_coins_per_period,bonus_coins_per_period,terms_version,created_at,last_paid_at,cancel_requested_at,cancelled_at,CASE WHEN status='pending' THEN checkout_url END AS checkout_url FROM memberships WHERE user_id=$1 ORDER BY created_at DESC",[req.user.id]);
  res.json({ok:true,memberships:rows,balance:(await totalCoins(req.user.id)).paid});
}catch(e){next(e);}});

router.post('/checkout',requireAuth,async(req,res,next)=>{
  let id;
  try {
    const plan=await getPublicMembershipPlan();
    if (!plan.available) throw bad('会员订阅暂未开通，请稍后再来',503);
    if (req.body?.termsVersion!==TERMS_VERSION || req.body?.agreeTerms!==true || req.body?.agreeRecurring!==true)
      throw bad('请阅读用户协议，并确认每月9.99美元的订阅规则');
    if(req.body.planAmount!==plan.amount || req.body.planCoins!==plan.coins || req.body.planBaseCoins!==plan.baseCoins || req.body.planBonusCoins!==plan.bonusCoins)
      throw bad('会员套餐内容已更新，请刷新并重新确认金额和到账金币',409);
    const key=req.body?.requestKey;
    if(typeof key!=='string'||!/^[-a-f0-9]{36}$/i.test(key))throw bad('支付请求编号无效');
    const existing=await withTransaction(async client=>{
      const user=(await client.query('SELECT disabled FROM users WHERE id=$1 FOR UPDATE',[req.user.id])).rows[0];
      if(!user || user.disabled)throw bad('账号已停用',403);
      const old=(await client.query('SELECT * FROM memberships WHERE user_id=$1 AND request_key=$2',[req.user.id,key])).rows[0];
      if(old)return old;
      const active=(await client.query("SELECT id FROM memberships WHERE user_id=$1 AND status IN ('pending','active','cancel_requested')",[req.user.id])).rows[0];
      if(active)throw bad('已有订阅或待确认订单，请先查看会员记录，勿重复订阅',409);
      id=genId('mb_');const time=Date.now();
      await client.query('INSERT INTO memberships(id,user_id,request_key,amount_cents,coins_per_period,base_coins_per_period,bonus_coins_per_period,terms_version,consented_at,created_at,updated_at) VALUES($1,$2,$3,999,$4,$5,$6,$7,$8,$8,$8)',
        [id,req.user.id,key,plan.coins,plan.baseCoins,plan.bonusCoins,TERMS_VERSION,time]);
      return null;
    });
    if(existing) {
      if(existing.status!=='pending'||!existing.checkout_url)throw bad('上次支付结果待确认，请查看会员记录或联系客服，勿重复支付',409);
      return res.json({ok:true,url:existing.checkout_url,membershipId:existing.id,replayed:true});
    }
    const site=new URL(process.env.SITE_URL||'https://luckybuy.vip');
    if(site.protocol!=='https:'||site.username||site.password)throw new Error('Invalid SITE_URL');
    const front=new URL('/recharge.html',site.origin);
    front.search=new URLSearchParams({kind:'membership',result:'pending',id}).toString();
    const checkout=await createVMCheckout({orderNum:id,email:req.user.account,ip:req.ip,userAgent:req.get('user-agent'),frontUrl:front.href,coins:plan.coins});
    const saved=await pool.query('UPDATE memberships SET provider_trans_id=COALESCE(provider_trans_id,$1),checkout_url=$2,updated_at=$3 WHERE id=$4 AND (provider_trans_id IS NULL OR provider_trans_id=$1) RETURNING id',
      [checkout.transID,checkout.url,Date.now(),id]);
    if(!saved.rows.length)throw new Error('VM checkout and notification transaction mismatch');
    res.json({ok:true,url:checkout.url,membershipId:id});
  }catch(e){
    if(id&&e.definiteRejection){
      try{
        await withTransaction(async client=>{
          const changed=await client.query("UPDATE memberships SET status='payment_failed',updated_at=$1 WHERE id=$2 AND status='pending' AND last_paid_at IS NULL RETURNING id",[Date.now(),id]);
          if(changed.rows.length)await audit(client,'system:payment','vm-checkout-rejected',id,{code:e.code,httpStatus:e.httpStatus});
        });
      }catch(error){return next(error);}
      return res.status(503).json({ok:false,uncertain:false,msg:e.publicMessage});
    }
    // Keep an uncertain order for the signed callback; never create another charge automatically.
    if(id && !e.status)res.status(502).json({ok:false,uncertain:true,membershipId:id,msg:'支付订单结果待确认，请查看会员记录或联系客服，勿重复支付'});
    else next(e);
  }
});

router.post('/cancel-request',requireAuth,async(req,res,next)=>{try{
  const id=String(req.body?.membershipId||'');
  await withTransaction(async client=>{
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[req.user.id]);
    const sub=(await client.query('SELECT * FROM memberships WHERE id=$1 AND user_id=$2 FOR UPDATE',[id,req.user.id])).rows[0];
    if(!sub)throw bad('会员记录不存在',404);
    if(sub.status==='cancelled'||sub.status==='cancel_requested')return;
    await client.query("UPDATE memberships SET status='cancel_requested',cancel_requested_at=$1,updated_at=$1 WHERE id=$2",[Date.now(),id]);
    await audit(client,req.user.id,'membership-cancel-request',id,{providerCancellationPending:true});
  });
  res.json({ok:true,msg:'取消申请已记录。请通过页面客服邮箱联系处理；支付平台确认取消前，续费授权尚未解除。'});
}catch(e){next(e);}});

router.get('/admin/requests',requireAdmin,async(req,res,next)=>{try{
  const {rows}=await pool.query("SELECT m.id,m.user_id,m.status,m.cancel_requested_at,m.provider_trans_id,u.account FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.status IN ('cancel_requested','pending') ORDER BY m.updated_at DESC LIMIT 100");
  res.json({ok:true,requests:rows});
}catch(e){next(e);}});
router.post('/admin/:id/cancelled',requireAdmin,async(req,res,next)=>{try{
  const proof=String(req.body?.providerConfirmation||'').trim();
  if(proof.length<6||proof.length>1000)throw bad('请先在VM平台取消续费，并填写确认编号或处理凭据');
  await withTransaction(async client=>{
    const sub=(await client.query('SELECT * FROM memberships WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
    if(!sub)throw bad('会员记录不存在',404);
    if(sub.status==='cancelled')return;
    await client.query("UPDATE memberships SET status='cancelled',cancelled_at=$1,updated_at=$1 WHERE id=$2",[Date.now(),sub.id]);
    await audit(client,req.user.id,'membership-provider-cancelled',sub.id,{providerConfirmation:proof});
  });
  res.json({ok:true,msg:'已记录支付平台取消确认，已发金币仍永久有效'});
}catch(e){next(e);}});

export async function vmNotify(req,res,next){
  const fields=req.body&&typeof req.body==='object'&&!Array.isArray(req.body)?req.body:{};
  const safeId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value)?value:null;
  const receipt={orderId:safeId(fields.orderNum),transId:safeId(fields.transID),fieldNames:Object.keys(fields).slice(0,24),contentType:String(req.get('content-type')||'').slice(0,80)};
  logger.info({event:'vm_notification_received',...receipt},'收到VM后台支付通知');
  try{
    const result=typeof fields.orderNum==='string'&&fields.orderNum.startsWith('rc_')?await processVMRechargeNotification(req.body):await processVMNotification(req.body);
    logger.info({event:'vm_notification_accepted',orderId:receipt.orderId,transId:receipt.transId,replayed:result.replayed===true,credited:result.paid===true},'VM支付通知已处理');
    res.type('text/plain').send('200');
  }catch(e){
    logger.warn({event:'vm_notification_rejected',orderId:receipt.orderId,transId:receipt.transId,status:e.status||500,reason:e.status&&e.status<500?e.message:'internal-error'},'VM支付通知未通过处理');
    next(e);
  }
}
export default router;
