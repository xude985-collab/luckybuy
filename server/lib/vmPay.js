import crypto from 'node:crypto';
import { isIP } from 'node:net';
import logger from './logger.js';

// MD5 was accepted by the live gateway. Use the supported protocol by default;
// explicit, unsupported overrides must still prevent checkout.
export function vmConfigured() {
  const status=vmConfigurationStatus();
  return status.credentialsConfigured && status.signatureConfigured && status.renewalCallbackConfigured;
}

export function vmConfigurationStatus(){
  return {credentialsConfigured:!!(process.env.VM_CHANNEL_ID&&process.env.VM_SECRET_KEY),
    signatureConfigured:(process.env.VM_SIGN_ALGORITHM||'MD5')==='MD5',
    renewalCallbackConfigured:(process.env.VM_RENEWAL_MODE||'original-order-new-transid')==='original-order-new-transid'};
}

function rejectedCheckout(code,httpStatus,publicMessage){
  return Object.assign(new Error('VM checkout rejected'),{code,httpStatus,definiteRejection:true,publicMessage});
}

export async function parseVMCheckoutResponse(response,orderNum){
  const text=await response.text();
  let result;
  try{result=JSON.parse(text.replace(/^\uFEFF/,'').trim());}catch{
    if(/^春节期间暂停计费/.test(text.trim()))
      throw rejectedCheckout('VM_GATEWAY_PAUSED',response.status,'收款渠道暂时暂停受理，请稍后再试');
    if(response.status>=500&&/<title>\s*(?:编译错误|Compilation Error)\s*<\/title>/i.test(text))
      throw Object.assign(new Error('VM gateway compilation error'),{code:'VM_GATEWAY_COMPILE_ERROR',httpStatus:response.status,publicMessage:'收款接口程序异常，支付订单状态待确认，请联系客服，勿重复支付'});
    throw new Error('VM returned an unrecognized checkout response');
  }
  if(!response.ok)throw new Error('VM checkout request failed');
  if(result && typeof result.code==='string' && result.code!=='00')
    throw rejectedCheckout('VM_CREATE_REJECTED',response.status,'收款渠道暂时无法创建订单，请稍后重试或联系客服');
  if(result?.code!=='00'||result.orderNum!==orderNum||typeof result.transID!=='string'
    || !/^[A-Za-z0-9_-]{1,128}$/.test(result.transID))throw new Error('VM checkout response mismatch');
  return {transID:result.transID,url:cashierURL(result.busContent)};
}

export function vmSign(fields, secret) {
  if (!secret || !fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('Invalid VM signing input');
  const pairs = Object.keys(fields).filter(key => key !== 'sign').sort().map(key => {
    if (typeof fields[key] !== 'string') throw new Error('VM fields must be strings');
    return key + '=' + fields[key];
  });
  return crypto.createHash('md5').update(pairs.join('&') + '&key=' + secret, 'utf8').digest('hex').toUpperCase();
}

export function verifyVM(fields, secret) {
  try {
    return /^[a-f\d]{32}$/i.test(fields?.sign || '')
      && crypto.timingSafeEqual(Buffer.from(vmSign(fields, secret), 'hex'), Buffer.from(fields.sign, 'hex'));
  } catch { return false; }
}

export function usdCents(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value)) throw new Error('Invalid USD amount');
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

export function validateVMNotification(fields){
  if(!vmConfigured())throw Object.assign(new Error('VM not configured'),{status:503});
  if(!verifyVM(fields,process.env.VM_SECRET_KEY)||fields.channelId!==process.env.VM_CHANNEL_ID)
    throw Object.assign(new Error('VM signature verification failed'),{status:400});
  for(const key of ['orderNum','transID','code','msg','orderAmount'])
    if(typeof fields[key]!=='string'||(key!=='msg'&&!fields[key]))throw Object.assign(new Error('Invalid VM callback fields'),{status:400});
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(fields.transID))throw Object.assign(new Error('Invalid VM transaction ID'),{status:400});
  try{return usdCents(fields.orderAmount);}catch{throw Object.assign(new Error('Invalid VM amount'),{status:400});}
}

export function cashierURL(value) {
  const url = new URL(value);
  const hosts = (process.env.VM_CASHIER_HOSTS || 'cashier.allpayx.com').split(',').map(s => s.trim());
  // The current gateway also serves its cashier from its own official HTTPS host.
  hosts.push('www.icashhk.com');
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.includes(url.hostname)) throw new Error('Untrusted VM cashier URL');
  return url.href;
}

export function vmOS(userAgent = '') {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'IOS';
  if (/Android/i.test(userAgent)) return 'ANDROID';
  if (/Windows/i.test(userAgent)) return 'WINDOWS';
  if (/Macintosh|Mac OS/i.test(userAgent)) return 'MAC';
  return 'OTHER';
}

export async function createVMCheckout({orderNum, email, ip, userAgent, frontUrl, coins,kind='membership',amountCents=999}) {
  if (!vmConfigured()) throw new Error('VM merchant configuration is incomplete');
  if(!['membership','recharge'].includes(kind)||!Number.isSafeInteger(amountCents)||amountCents<1||amountCents>500000||(kind==='membership'&&amountCents!==999))throw new Error('Invalid VM checkout amount');
  const url = new URL(process.env.VM_API_URL || 'https://www.icashhk.com/v1/payments/pay/vmpay.aspx');
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('VM API requires HTTPS');
  const userIP = String(ip || '').replace(/^::ffff:/, '');
  if (!isIP(userIP)) throw new Error('Invalid buyer IP');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '')) throw new Error('VM requires a buyer email');
  const fields = {
    channelId:process.env.VM_CHANNEL_ID, orderNum, orderAmount:(amountCents/100).toFixed(2), price:kind==='recharge'?'0.00':'9.99', frontUrl,
    goodsName:kind==='recharge'?'Lucky Buy Coin Recharge':'Lucky Buy Monthly Coin Recharge', detailInfo:`${kind==='recharge'?'One time':'Monthly'} recharge ${coins} permanent coins`,
    osType:vmOS(userAgent), userIP, userID:email, userEmail:email,
  };
  fields.sign = vmSign(fields, process.env.VM_SECRET_KEY);
  // Never retry a payment-creation POST: a timeout can mean the provider created it.
  const started=Date.now();
  logger.info({event:'vm_checkout_requested',orderId:orderNum,kind,amountCents,host:url.hostname},'向VM发起支付下单');
  try{
    const response = await fetch(url, {
      method:'POST', headers:{'Content-Type':'application/json; charset=UTF-8'}, body:JSON.stringify(fields),
      signal:AbortSignal.timeout(20000), redirect:'error',
    });
    logger.info({event:'vm_checkout_response',orderId:orderNum,httpStatus:response.status,ms:Date.now()-started},'VM下单响应');
    const checkout=await parseVMCheckoutResponse(response,orderNum);
    logger.info({event:'vm_checkout_created',orderId:orderNum,transId:checkout.transID,ms:Date.now()-started},'VM收银台已创建');
    return checkout;
  }catch(error){
    const safeCode=value=>typeof value==='string'&&/^[A-Z0-9_]{1,64}$/.test(value)?value:undefined;
    logger.warn({event:'vm_checkout_failed',orderId:orderNum,code:safeCode(error.code),networkCode:safeCode(error.cause?.code),httpStatus:error.httpStatus,ms:Date.now()-started},'VM下单未完成');
    throw error;
  }
}
