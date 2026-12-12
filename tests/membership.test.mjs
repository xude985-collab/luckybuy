import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
process.env.DOTENV_CONFIG_PATH='__test_no_env__';
process.env.DATABASE_URL='postgresql://invalid:invalid@127.0.0.1:1/unused';
process.env.LUCKYBUY_TEST_MODE='1';process.env.NODE_ENV='test';process.env.LOG_LEVEL='silent';
process.env.ADMIN_PASSWORD='test-admin-password';process.env.ADMIN_EMAIL='admin@test.invalid';
const db=new PGlite();
const {default:pool}=await import('../server/db.js');
let queue=Promise.resolve(),failBonusLedger=false;
async function lock(){const previous=queue;let release;queue=new Promise(resolve=>release=resolve);await previous;return release;}
async function query(sql,args){if(failBonusLedger&&sql.includes('INSERT INTO wallet_tx')&&args?.[2]==='grant')throw new Error('Simulated bonus ledger failure');return args?db.query(sql,args):(await db.exec(sql)).at(-1)||{rows:[]};}
pool.connect=async()=>{const release=await lock();return {query,release};};
pool.query=async(sql,args)=>{const release=await lock();try{return await query(sql,args);}finally{release();}};
const {app}=await import('../server/app.js');
const {vmSign,verifyVM,usdCents,cashierURL,createVMCheckout,parseVMCheckoutResponse}=await import('../server/lib/vmPay.js');
const {TERMS_VERSION,publicMembershipPlan}=await import('../server/lib/membership.js');
const paidBalance=async(client,userId)=>Number((await client.query('SELECT paid_balance FROM users WHERE id=$1',[userId])).rows[0].paid_balance);
const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
const origin='http://127.0.0.1:'+server.address().port;
let request=0;
async function api(path,body,cookie=''){
 const response=await fetch(origin+'/api'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Cookie:cookie,'X-Forwarded-For':'192.0.2.'+(++request%250+1)},body:body===undefined?undefined:JSON.stringify(body)});
 const raw=await response.text();let data;try{data=JSON.parse(raw);}catch{data=raw;}
 return {status:response.status,data,raw,cookie:response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};
}
const keys=['VM_CHANNEL_ID','VM_SECRET_KEY','VM_SIGN_ALGORITHM','VM_RENEWAL_MODE','MEMBERSHIP_COINS','MEMBERSHIP_BASE_COINS','MEMBERSHIP_BONUS_COINS','SUPPORT_EMAIL','SUPPORT_SOCIAL'];
test.before(()=>{for(const key of keys)delete process.env[key];});
test.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await db.close();await pool.end();});
function configure(){Object.assign(process.env,{VM_CHANNEL_ID:'test-channel',VM_SECRET_KEY:'test-secret-only',MEMBERSHIP_BASE_COINS:'10',MEMBERSHIP_BONUS_COINS:'3',SUPPORT_EMAIL:'support@test.invalid',SUPPORT_SOCIAL:'Test support account'});}
let cookie,admin,id;
const body=()=>({requestKey:'10000000-0000-4000-8000-000000000001',termsVersion:TERMS_VERSION,planAmount:'9.99',planCoins:13,planBaseCoins:10,planBonusCoins:3,agreeTerms:true,agreeRecurring:true});
const notification=(overrides={})=>{const fields={channelId:'test-channel',orderNum:id,transID:'txn-first',code:'00',msg:'success',orderAmount:'9.99',...overrides};fields.sign=vmSign(fields,process.env.VM_SECRET_KEY);return fields;};

test('VM compilation failure reports a safe error and preserves uncertain payment state',async()=>{
 await assert.rejects(parseVMCheckoutResponse(new Response('<html><title>编译错误</title><p>CS1026: private gateway source</p></html>',{status:500}),'rc_example'),error=>{
  assert.equal(error.code,'VM_GATEWAY_COMPILE_ERROR');
  assert.equal(error.httpStatus,500);
  assert.notEqual(error.definiteRejection,true);
  assert.match(error.publicMessage,/接口程序异常/);
  assert.doesNotMatch(error.publicMessage,/private gateway source/);
  return true;
 });
});

test('VM canonical signing, tampering and exact decimal amounts',()=>{
 const fields={z:'中文',A:'1',a:'',sign:'ignored'};
 const expected=crypto.createHash('md5').update('A=1&a=&z=中文&key=secret').digest('hex').toUpperCase();
 assert.equal(vmSign(fields,'secret'),expected);assert.equal(verifyVM({...fields,sign:expected},'secret'),true);
 assert.equal(verifyVM({...fields,z:'changed',sign:expected},'secret'),false);
 assert.equal(verifyVM({...fields,sign:expected},''),false);
 assert.equal(usdCents('9.99'),999);assert.equal(usdCents('10'),1000);
 for(const value of ['9.990','1e2','-9.99','9.99USD',9.99])assert.throws(()=>usdCents(value));
 for(const value of ['http://cashier.allpayx.com/pay','http://www.icashhk.com/pay','https://evil.test/pay','https://www.icashhk.com.evil.test/pay','https://cashier.allpayx.com.evil.test','https://x:secret@cashier.allpayx.com','https://www.icashhk.com:8443/pay'])assert.throws(()=>cashierURL(value));
});

test('membership base plus bonus is explicit, validates quantities and preserves legacy totals',()=>{
 const plan=publicMembershipPlan({membershipBaseCoins:10,membershipBonusCoins:3});
 assert.equal(plan.baseCoins,10);assert.equal(plan.bonusCoins,3);assert.equal(plan.coins,13);assert.equal(plan.amount,'9.99');
 assert.equal(plan.validDays,null);assert.equal(plan.neverExpires,true);
 assert.equal(publicMembershipPlan({membershipCoins:13}).coins,13);
 assert.equal(publicMembershipPlan({membershipBaseCoins:10,membershipBonusCoins:-1}).coins,null);
 assert.equal(publicMembershipPlan({membershipBaseCoins:100000,membershipBonusCoins:1}).coins,null);
});

test('VM response parsing accepts JSON under HTML headers and separates paused billing from unknown results',async()=>{
 const result=await parseVMCheckoutResponse(new Response(JSON.stringify({code:'00',orderNum:'probe-order',transID:'probe-txn',busContent:'https://cashier.allpayx.com/paybylink/index.html'}),{headers:{'Content-Type':'text/html; charset=utf-8'}}),'probe-order');
 assert.equal(result.transID,'probe-txn');
 await assert.rejects(parseVMCheckoutResponse(new Response('春节期间暂停计费，不便之处敬请谅解！'),'probe-order'),error=>error.definiteRejection===true&&error.code==='VM_GATEWAY_PAUSED');
 await assert.rejects(parseVMCheckoutResponse(new Response('<html>temporary proxy error</html>',{status:502}),'probe-order'),error=>!error.definiteRejection);
 await assert.rejects(parseVMCheckoutResponse(new Response(JSON.stringify({code:'U2',msg:'signature error'})),'probe-order'),error=>error.definiteRejection===true&&error.code==='VM_CREATE_REJECTED');
});

test('VM membership end-to-end with isolated PostgreSQL and a fake gateway',async t=>{
 admin=(await api('/auth/login',{account:'admin@test.invalid',password:'test-admin-password'})).cookie;
 const hash=(await pool.query("SELECT pass_hash FROM users WHERE id='u_admin'")).rows[0].pass_hash;
 await pool.query("INSERT INTO users(id,account,account_type,name,pass_hash,invite_code,paid_balance,free_balance,created_at) VALUES('u_vm','vm@test.invalid','email','VM tester',$1,'VMTEST',20,5,1)",[hash]);
 cookie=(await api('/auth/login',{account:'vm@test.invalid',password:'test-admin-password'})).cookie;
 await t.test('customer email saves without an optional social account and invalid settings do not partially save',async()=>{
  const saved=await api('/admin/config',{supportEmail:'help@test.invalid',supportSocial:'',membershipBaseCoins:10,membershipBonusCoins:3},admin);
  assert.equal(saved.data.ok,true,JSON.stringify(saved));
  assert.equal((await api('/membership/plan')).data.plan.support.email,'help@test.invalid');
  const rejected=await api('/admin/config',{supportEmail:'changed@test.invalid',supportSocial:'x'.repeat(301)},admin);
  assert.equal(rejected.status,400);
  assert.equal((await api('/membership/plan')).data.plan.support.email,'help@test.invalid');
 });
 await t.test('first recharge is enforced per account by the server, not by balance or hidden controls',async()=>{
  assert.equal((await api('/wallet/recharge-access')).status,401);
  assert.equal((await api('/wallet/recharge-access',undefined,cookie)).data.unlocked,false);
  assert.equal((await api('/wallet/recharge',{amount:100,method:'stripe'},cookie)).status,409);
  await api('/admin/test-recharge',{account:'vm@test.invalid',amount:100,requestKey:'20000000-0000-4000-8000-000000000001'},admin);
  assert.equal((await api('/wallet/recharge-access',undefined,cookie)).data.unlocked,false);
  // Remove only this test fixture's credit so subsequent balance assertions stay meaningful.
  await pool.query("UPDATE users SET paid_balance=20 WHERE id='u_vm'");
 });
 await t.test('missing merchant setup disables checkout without creating any payment',async()=>{
  assert.equal(publicMembershipPlan().available,false);
  assert.equal((await api('/membership/checkout',body(),cookie)).status,503);
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM memberships')).rows[0].n),0);
  configure();
 });
 await t.test('checkout requires explicit versioned consent and own authenticated account',async()=>{
  process.env.VM_SIGN_ALGORITHM='SHA256';
  assert.equal((await api('/membership/checkout',body(),cookie)).status,503);
  delete process.env.VM_SIGN_ALGORITHM;
  process.env.VM_RENEWAL_MODE='unsupported';
  assert.equal((await api('/membership/checkout',body(),cookie)).status,503);
  delete process.env.VM_RENEWAL_MODE;
  assert.equal((await api('/membership/checkout',body())).status,401);
  assert.equal((await api('/membership/checkout',{...body(),agreeRecurring:false},cookie)).status,400);
  assert.equal((await api('/membership/checkout',{...body(),termsVersion:'old'},cookie)).status,400);
  assert.equal((await api('/membership/checkout',{...body(),planCoins:10},cookie)).status,409);
  assert.equal((await api('/membership/checkout',{...body(),planBaseCoins:11,planBonusCoins:2},cookie)).status,409);
 });
 await t.test('checkout signs the actual 9.99 charge and same-order retries never create a second charge',async()=>{
  const original=globalThis.fetch;let calls=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
   if(String(url).startsWith(origin))return original(url,options);
   calls++;const fields=JSON.parse(options.body);
   assert.equal(String(url),'https://www.icashhk.com/v1/payments/pay/vmpay.aspx');
   assert.equal(fields.orderAmount,'9.99');assert.equal(fields.price,'9.99');assert.equal(fields.userEmail,'vm@test.invalid');
   assert.equal(fields.goodsName,'Lucky Buy Monthly Coin Recharge');assert.equal(verifyVM(fields,'test-secret-only'),true);
   assert.equal(new URL(fields.frontUrl).hostname,'luckybuy.vip');
   assert.equal(/[#+&]/.test(fields.detailInfo),false);
   return Response.json({code:'00',orderNum:fields.orderNum,transID:'txn-first',busContent:'https://www.icashhk.com/paybylink/index.html?test=1'});
  });
  const result=await api('/membership/checkout',body(),cookie);assert.equal(result.status,200,JSON.stringify(result));id=result.data.membershipId;
  assert.ok(result.data.url.startsWith('https://www.icashhk.com/'));
  assert.equal((await api('/membership/checkout',body(),cookie)).data.replayed,true);
  assert.equal((await api('/membership/checkout',{...body(),requestKey:'10000000-0000-4000-8000-000000000002'},cookie)).status,409);
  assert.equal(calls,1);
  assert.equal((await api('/wallet/recharge-access',undefined,cookie)).data.unlocked,false);
  t.mock.restoreAll();
 });
 await t.test('forged callbacks, wrong merchant/amount/initial transaction cannot credit',async()=>{
  for(const payload of [ {...notification(),sign:'0'.repeat(32)},notification({channelId:'other'}),notification({orderAmount:'0.99'}),notification({transID:'wrong-first'}) ])
   assert.equal((await api('/wallet/vm-notify',payload)).status,400);
  assert.equal(await paidBalance(pool,'u_vm'),20);
 });
 await t.test('concurrent duplicate notifications credit once and acknowledge exact text 200',async()=>{
  failBonusLedger=true;
  try{assert.equal((await api('/wallet/vm-notify',notification())).status,500);}finally{failBonusLedger=false;}
  assert.equal(await paidBalance(pool,'u_vm'),20);
  assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,5);
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM membership_payment_events')).rows[0].n),0);
  // A later plan change with the same total must not change this order's agreed split.
  process.env.MEMBERSHIP_BASE_COINS='11';process.env.MEMBERSHIP_BONUS_COINS='2';
  const replies=await Promise.all([api('/wallet/vm-notify',notification()),api('/wallet/vm-notify',notification())]);
  process.env.MEMBERSHIP_BASE_COINS='10';process.env.MEMBERSHIP_BONUS_COINS='3';
  for(const reply of replies){assert.equal(reply.status,200);assert.equal(reply.raw,'200');}
  assert.equal(await paidBalance(pool,'u_vm'),30);
  assert.equal((await api('/wallet/recharge-access',undefined,cookie)).data.unlocked,true);
  assert.equal((await api('/wallet/recharge-access',undefined,admin)).data.unlocked,false);
  assert.equal((await api('/wallet',undefined,cookie)).data.paidBalance,30);
  assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,8);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM membership_coin_lots")).rows[0].n),0);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM wallet_tx WHERE kind='recharge' AND ref LIKE '%txn-first%'")).rows[0].n),1);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM wallet_tx WHERE kind='grant' AND ref LIKE '%txn-first%'")).rows[0].n),1);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM admin_audit WHERE action='vm-notification-paid' AND target_id=$1",[id])).rows[0].n),1);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM admin_audit WHERE action='vm-notification-replayed' AND target_id=$1",[id])).rows[0].n),1);
 });
 let product;
 await t.test('first recharge uses the ordinary wallet for spending and permanent refunds',async()=>{
  const p=await api('/admin/products',{name:'VM spend test',category:'cleaning',pricePerShare:1,totalShares:100,freeQuota:5},admin);product=p.data.id;
  const bought=await api('/wallet/buy',{productId:product,shares:3,useFree:false,requestKey:'vm-buy-request-001'},cookie);
  assert.equal(bought.data.ok,true,JSON.stringify(bought));
  assert.equal(await paidBalance(pool,'u_vm'),27);
  const order=(await pool.query('SELECT * FROM orders WHERE id=$1',[bought.data.orderId])).rows[0];assert.equal(order.membership_coins,0);
  assert.equal((await api('/wallet/buy',{productId:product,shares:1,useFree:true,requestKey:'vm-free-request-001'},cookie)).data.ok,true);
  assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,7);
  assert.equal(await paidBalance(pool,'u_vm'),27);
  assert.equal((await api('/wallet/buy',{productId:product,shares:1,useFree:true,requestKey:'vm-free-request-002'},cookie)).data.ok,true);
  assert.equal(await paidBalance(pool,'u_vm'),26);
  assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,7);
  const reset=await api('/admin/reset-product/'+product,{confirmation:'RESET',reason:'VM refund test'},admin);assert.equal(reset.data.ok,true);
  assert.equal(await paidBalance(pool,'u_vm'),30);
  assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,8);
 });
 await t.test('a distinct renewal credits the same wallet; duplicate and failed renewals do not',async()=>{
  assert.equal((await api('/wallet/vm-notify',notification({transID:'txn-renew-1'}))).raw,'200');
  assert.equal((await api('/wallet/vm-notify',notification({transID:'txn-renew-1'}))).raw,'200');
  assert.equal((await api('/wallet/vm-notify',notification({transID:'txn-failed',code:'U2',msg:'failed'}))).raw,'200');
  assert.equal(await paidBalance(pool,'u_vm'),40);
  assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,11);
  const sub=(await api('/membership/me',undefined,cookie)).data.memberships[0];assert.equal(sub.status,'active');
 });
 await t.test('all coin balances remain available across legacy expiry dates; refunds and migration preserve balances',async()=>{
  const bought=await api('/wallet/buy',{productId:product,shares:3,useFree:false,requestKey:'vm-buy-request-002'},cookie);assert.equal(bought.data.ok,true);
  const wallet=(await api('/wallet',undefined,cookie)).data;assert.equal(wallet.paidBalance,37);assert.equal(wallet.freeBalance,11);
  const reset=await api('/admin/reset-product/'+product,{confirmation:'RESET',reason:'VM expired refund test'},admin);assert.equal(reset.data.ok,true);
  assert.equal((await api('/wallet',undefined,cookie)).data.paidBalance,40);
  await pool.query("INSERT INTO membership_coin_lots(id,user_id,membership_id,payment_trans_id,amount,remaining,issued_at,expires_at) VALUES('legacy-lot','u_vm',$1,'legacy-payment',5,5,1,2)",[id]);
  await pool.query('ALTER TABLE memberships DROP COLUMN base_coins_per_period');
  await pool.query('ALTER TABLE memberships DROP COLUMN bonus_coins_per_period');
  const {initDB}=await import('../server/db.js');await initDB({seed:false});await initDB({seed:false});
  const migrated=(await api('/membership/me',undefined,cookie)).data.memberships[0];
  assert.equal(migrated.base_coins_per_period,10);assert.equal(migrated.bonus_coins_per_period,3);
  assert.equal((await pool.query('SELECT count(*) AS n FROM membership_coin_lots WHERE expires_at IS NOT NULL')).rows[0].n,0);
  assert.equal(await paidBalance(pool,'u_vm'),45);
  assert.equal(Number((await pool.query('SELECT SUM(remaining) AS n FROM membership_coin_lots')).rows[0].n),0);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM wallet_tx WHERE ref='历史金币余额合并，永久有效'")).rows[0].n),1);
  assert.equal((await pool.query("SELECT count(*) AS n FROM wallet_tx WHERE kind='membership-expire'")).rows[0].n,0);
  const after=(await api('/wallet',undefined,cookie)).data;assert.equal(after.paidBalance,45);assert.equal(after.freeBalance,11);
  assert.equal(Object.hasOwn(after,'membershipBalance'),false);
  assert.equal((await api('/membership/me',undefined,cookie)).data.balance,45);
 });
 await t.test('users cancel only their own subscription; only admin records provider cancellation',async()=>{
  assert.equal((await api('/membership/admin/requests',undefined,cookie)).status,403);
  assert.equal((await api('/membership/cancel-request',{membershipId:'missing'},cookie)).status,404);
  assert.equal((await api('/membership/cancel-request',{membershipId:id},cookie)).data.ok,true);
  assert.equal((await api('/membership/me',undefined,cookie)).data.memberships[0].status,'cancel_requested');
  assert.equal((await api('/membership/admin/'+id+'/cancelled',{providerConfirmation:'provider confirmed'},cookie)).status,403);
  assert.equal((await api('/membership/admin/'+id+'/cancelled',{providerConfirmation:'provider confirmed'},admin)).data.ok,true);
  // Already charged money is honored even if its signed notification arrives after cancellation.
  assert.equal((await api('/wallet/vm-notify',notification({transID:'txn-delayed-renewal'}))).raw,'200');
  assert.equal((await api('/membership/me',undefined,cookie)).data.memberships[0].status,'cancelled');
  assert.equal((await api('/wallet/recharge-access',undefined,cookie)).data.unlocked,true);
  assert.equal(await paidBalance(pool,'u_vm'),55);
  assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,14);
 });
 await t.test('explicit gateway suspension closes an unpaid order without credit or automatic retry',async()=>{
  const original=globalThis.fetch;let calls=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
   if(String(url).startsWith(origin))return original(url,options);
   calls++;return new Response('春节期间暂停计费，不便之处敬请谅解！',{headers:{'Content-Type':'text/html; charset=utf-8'}});
  });
  const key='10000000-0000-4000-8000-000000000004';
  const result=await api('/membership/checkout',{...body(),requestKey:key},cookie);
  assert.equal(result.status,503);assert.equal(result.data.uncertain,false);
  assert.match(result.data.msg,/暂停受理/);assert.equal(calls,1);
  assert.equal((await pool.query('SELECT status FROM memberships WHERE user_id=$1 AND request_key=$2',['u_vm',key])).rows[0].status,'payment_failed');
  assert.equal(await paidBalance(pool,'u_vm'),55);
  const audit=(await pool.query("SELECT detail FROM admin_audit WHERE action='vm-checkout-rejected'")).rows;
  assert.equal(audit.at(-1).detail.code,'VM_GATEWAY_PAUSED');
  const status=await api('/admin/system-status',undefined,admin);
  assert.deepEqual(status.data.vmConfiguration,{credentialsConfigured:true,signatureConfigured:true,renewalCallbackConfigured:true});
  assert.equal(JSON.stringify(status.data).includes('test-secret-only'),false);
  t.mock.restoreAll();
 });
 await t.test('unknown creation result is never retried automatically',async()=>{
  const original=globalThis.fetch;let calls=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
   if(String(url).startsWith(origin))return original(url,options);
   calls++;throw new Error('simulated timeout after provider accepted order');
  });
  const retryBody={...body(),requestKey:'10000000-0000-4000-8000-000000000003'};
  const first=await api('/membership/checkout',retryBody,cookie);assert.equal(first.status,502);
  assert.equal((await api('/membership/checkout',retryBody,cookie)).status,409);
  assert.equal(calls,1);t.mock.restoreAll();
 });
});

test('ordinary VM topups use one-time pricing and the same verified callback',async tt=>{
 const original=globalThis.fetch,created=[];
 tt.mock.method(globalThis,'fetch',async(url,options)=>{
  if(String(url).startsWith(origin))return original(url,options);
  assert.equal(String(url),'https://www.icashhk.com/v1/payments/pay/vmpay.aspx');
  const fields=JSON.parse(options.body);created.push(fields);
  assert.equal(fields.price,'0.00');assert.equal(fields.goodsName,'Lucky Buy Coin Recharge');assert.equal(verifyVM(fields,'test-secret-only'),true);
  assert.ok(fields.orderNum.startsWith('rc_'));assert.equal(new URL(fields.frontUrl).searchParams.get('id'),fields.orderNum);
  return Response.json({code:'00',orderNum:fields.orderNum,transID:'topup-'+created.length,busContent:'https://www.icashhk.com/topup/'+created.length});
 });
 const key='30000000-0000-4000-8000-000000000001';
 const subBefore=(await pool.query('SELECT status,amount_cents,base_coins_per_period,bonus_coins_per_period FROM memberships WHERE id=$1',[id])).rows[0];
 const countBefore=Number((await pool.query('SELECT count(*) AS n FROM memberships')).rows[0].n);
 await api('/admin/config',{recharge_packages:[{amount:20,bonus:1},{amount:50,bonus:3}]},admin);
 assert.equal((await api('/wallet/recharge',{amount:20,method:'vm',requestKey:key},admin)).status,409);
 const first=await api('/wallet/recharge',{amount:20,method:'vm',requestKey:key,bonus:9999},cookie);
 assert.equal(first.status,200,JSON.stringify(first));const topupId=first.data.rechargeId;
 assert.equal(created[0].orderAmount,'20.00');assert.equal(created.length,1);
 assert.equal((await api('/wallet/recharge',{amount:20,method:'vm',requestKey:key},cookie)).data.url,first.data.url);assert.equal(created.length,1);
 assert.equal((await api('/wallet/recharge',{amount:50,method:'vm',requestKey:key},cookie)).status,409);
 assert.equal((await api('/wallet/recharges/'+topupId,undefined,admin)).status,404);
 assert.equal((await api('/wallet/recharges/'+topupId+'/refresh',{respCode:'00'},cookie)).data.recharge.status,'pending');
 assert.equal(await paidBalance(pool,'u_vm'),55);
 const notify=overrides=>notification({orderNum:topupId,transID:'topup-1',orderAmount:'20.00',...overrides});
 assert.equal((await api('/wallet/vm-notify',notify({orderAmount:'19.99'}))).status,400);
 assert.equal((await api('/wallet/vm-notify',notify({transID:'wrong-topup'}))).status,400);
 assert.equal((await api('/wallet/vm-notify',notify({transID:'txn-first'}))).status,409);
 assert.equal((await api('/wallet/vm-notify',{...notify(),sign:'0'.repeat(32)})).status,400);
 failBonusLedger=true;
 try{assert.equal((await api('/wallet/vm-notify',notify())).status,500);}finally{failBonusLedger=false;}
 assert.equal(await paidBalance(pool,'u_vm'),55);assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,14);
 assert.equal((await api('/wallet/recharges/'+topupId,undefined,cookie)).data.recharge.status,'pending');
 await api('/admin/config',{recharge_packages:[{amount:20,bonus:9},{amount:50,bonus:3}]},admin);
 const replies=await Promise.all([api('/wallet/vm-notify',notify()),api('/wallet/vm-notify',notify())]);
 for(const reply of replies){assert.equal(reply.status,200);assert.equal(reply.raw,'200');}
 assert.equal(await paidBalance(pool,'u_vm'),75);assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,15);
 assert.equal((await api('/wallet/recharges/'+topupId,undefined,cookie)).data.recharge.status,'paid');
 assert.equal((await api('/wallet/recharge',{amount:20,method:'vm',requestKey:key},cookie)).data.paymentStatus,'paid');
 assert.equal((await api('/wallet/vm-notify',notify({transID:'topup-extra-charge'}))).status,400);
 assert.deepEqual((await pool.query('SELECT status,amount_cents,base_coins_per_period,bonus_coins_per_period FROM memberships WHERE id=$1',[id])).rows[0],subBefore);
 assert.equal(Number((await pool.query('SELECT count(*) AS n FROM memberships')).rows[0].n),countBefore);
 const custom=await api('/wallet/recharge',{amount:37,method:'vm',requestKey:'30000000-0000-4000-8000-000000000002',bonus:1000},cookie);
 assert.equal(custom.status,200);assert.equal(created[1].orderAmount,'37.00');
 assert.equal((await api('/wallet/recharges/'+custom.data.rechargeId,undefined,cookie)).data.recharge.bonus,0);
 assert.equal((await api('/wallet/vm-notify',notification({orderNum:custom.data.rechargeId,transID:'topup-2',orderAmount:'37.00'}))).raw,'200');
 assert.equal(await paidBalance(pool,'u_vm'),112);assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,15);
 assert.equal((await api('/wallet/recharge',{amount:1.5,method:'vm',requestKey:key},cookie)).status,400);
});

test('uncertain ordinary checkout stays pending and cannot create a second supplier order',async tt=>{
 const original=globalThis.fetch;let calls=0;
 tt.mock.method(globalThis,'fetch',async(url,options)=>{if(String(url).startsWith(origin))return original(url,options);calls++;throw new Error('unknown provider result');});
 const payload={amount:25,method:'vm',requestKey:'30000000-0000-4000-8000-000000000003'};
 const result=await api('/wallet/recharge',payload,cookie);assert.equal(result.status,502);assert.equal(result.data.uncertain,true);assert.ok(result.data.rechargeId);
 const replay=await api('/wallet/recharge',payload,cookie);assert.equal(replay.status,409);assert.equal(replay.data.uncertain,true);assert.equal(replay.data.rechargeId,result.data.rechargeId);assert.equal(calls,1);
 assert.equal((await api('/wallet/recharges/'+result.data.rechargeId,undefined,cookie)).data.recharge.status,'pending');
});

test('ordinary gateway compilation failure is recorded without credit or retry',async tt=>{
 const original=globalThis.fetch;let calls=0;
 tt.mock.method(globalThis,'fetch',async(url,options)=>{
  if(String(url).startsWith(origin))return original(url,options);
  calls++;return new Response('<html><title>编译错误</title>CS1026</html>',{status:500});
 });
 const payload={amount:27,method:'vm',requestKey:'30000000-0000-4000-8000-000000000005'};
 const result=await api('/wallet/recharge',payload,cookie);
 assert.equal(result.status,502);assert.equal(result.data.uncertain,true);
 assert.match(result.data.msg,/收款接口程序异常/);
 const replay=await api('/wallet/recharge',payload,cookie);
 assert.equal(replay.data.rechargeId,result.data.rechargeId);assert.equal(calls,1);
 const order=(await api('/wallet/recharges/'+result.data.rechargeId,undefined,cookie)).data.recharge;
 assert.equal(order.status,'pending');assert.equal(order.checkout_url,null);
 const audit=(await pool.query("SELECT detail FROM admin_audit WHERE target_id=$1 AND action='vm-recharge-create-unconfirmed'",[result.data.rechargeId])).rows;
 assert.equal(audit.length,1);assert.equal(audit[0].detail.code,'VM_GATEWAY_COMPILE_ERROR');
 assert.equal(await paidBalance(pool,'u_vm'),112);assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,15);
});

test('ordinary supplier rejection closes the order without credit',async tt=>{
 const original=globalThis.fetch;
 tt.mock.method(globalThis,'fetch',async(url,options)=>String(url).startsWith(origin)?original(url,options):Response.json({code:'U2',msg:'signature error'}));
 const result=await api('/wallet/recharge',{amount:26,method:'vm',requestKey:'30000000-0000-4000-8000-000000000004'},cookie);
 assert.equal(result.status,503);assert.equal(result.data.uncertain,false);
 assert.equal((await api('/wallet/recharges/'+result.data.rechargeId,undefined,cookie)).data.recharge.status,'failed');
 assert.equal(await paidBalance(pool,'u_vm'),112);assert.equal((await api('/wallet',undefined,cookie)).data.freeBalance,15);
});
