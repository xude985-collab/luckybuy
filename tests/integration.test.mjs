import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {supplierProduct} from './fixtures/saleyee-product.mjs';
import {PGlite} from '@electric-sql/pglite';
// A real PostgreSQL WASM engine in memory. Never read production credentials.
process.env.DOTENV_CONFIG_PATH='__test_no_env__';
process.env.DATABASE_URL='postgresql://invalid:invalid@127.0.0.1:1/unused';
process.env.LUCKYBUY_TEST_MODE='1';
process.env.ADMIN_PASSWORD='test-admin-password';
process.env.ADMIN_EMAIL='admin@test.invalid';
process.env.NODE_ENV='test';process.env.LOG_LEVEL='silent';
delete process.env.STRIPE_SECRET_KEY;delete process.env.PAYPAL_CLIENT_ID;
const db=new PGlite();
const {default:pool}=await import('../server/db.js');
let queue=Promise.resolve();
async function lock(){const prev=queue;let release;queue=new Promise(r=>release=r);await prev;return release;}
async function query(sql,args){if(args)return db.query(sql,args);return (await db.exec(sql)).at(-1)||{rows:[]};}
pool.connect=async()=>{const release=await lock();return {query,release}};
pool.query=async(sql,args)=>{const release=await lock();try{return await query(sql,args)}finally{release()}};
const {app}=await import('../server/app.js');
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const origin='http://127.0.0.1:'+server.address().port;
async function api(path,body,cookie='',method=body?'POST':'GET'){
 const r=await fetch(origin+'/api'+path,{method,headers:{'Content-Type':'application/json',Cookie:cookie},body:body?JSON.stringify(body):undefined});
 const data=await r.json();return {status:r.status,data,cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};
}
let adminCookie,userCookie;
test.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close();await pool.end();});
test('integrated money/account/fulfillment workflows on isolated PostgreSQL',async t=>{
 const login=await api('/auth/login',{account:'admin@test.invalid',password:'test-admin-password'});assert.equal(login.data.ok,true);adminCookie=login.cookie;
 const hash=(await pool.query("SELECT pass_hash FROM users WHERE id='u_admin'")).rows[0].pass_hash;
 await pool.query("INSERT INTO users(id,account,account_type,name,pass_hash,role,invite_code,paid_balance,free_balance,created_at) VALUES ('u_test','user@test.invalid','email','测试用户',$1,'user','TEST01',20,10,1)",[hash]);
 userCookie=(await api('/auth/login',{account:'user@test.invalid',password:'test-admin-password'})).cookie;
 let product;
 await t.test('every admin endpoint rejects guests and ordinary accounts before executing',async()=>{
  const {default:adminRouter}=await import('../server/routes/admin.js');
  const routes=adminRouter.stack.filter(layer=>layer.route).flatMap(layer=>Object.keys(layer.route.methods).map(method=>({method:method.toUpperCase(),path:'/admin'+layer.route.path.replace(/:[^/]+/g,'permission-test')})));
  routes.push({method:'GET',path:'/showcase/pending'},{method:'POST',path:'/showcase/review/permission-test'});
  assert.ok(routes.length>=30);
  for(const {method,path} of routes){
   for(const [cookie,status] of [['',401],[userCookie,403]]){
    const result=await api(path,method==='GET'?undefined:{},cookie,method);
    assert.equal(result.status,status,`${method} ${path}`);
    assert.equal(result.data.ok,false);
   }
  }
  assert.equal((await api('/admin/overview',undefined,adminCookie)).status,200);
 });
 await t.test('reference price controls shares and five percent quota; missing import price is rejected',async()=>{
  const data={name:'价格联动测试',category:'cleaning',sourceUrl:'https://www.amazon.com/dp/B08KT2Z93D',pricePerShare:1,totalShares:1,freeQuota:0,pricing:{referencePrice:100,multiplier:1,freeRatio:100,priceConfirmed:true}};
  const created=await api('/admin/products',data,adminCookie);assert.equal(created.data.ok,true);
  let p=(await api('/shop/products/'+created.data.id)).data.product;
  assert.equal(p.totalShares,120);assert.equal(p.freeQuota,6);assert.equal(p.pricing.referencePrice,100);assert.equal(p.pricing.multiplier,1.2);assert.equal(p.pricing.freeRatio,5);assert.equal(p.pricing.priceConfirmed,true);
  assert.equal((await api('/admin/products',{...data,id:created.data.id,pricing:{referencePrice:66,priceConfirmed:true}},adminCookie)).data.ok,true);
  p=(await api('/shop/products/'+created.data.id)).data.product;assert.equal(p.totalShares,79);assert.equal(p.freeQuota,4);
  assert.equal((await api('/admin/products',{...data,pricing:{referencePrice:null}},adminCookie)).status,400);
  assert.equal((await api('/admin/products',{...data,pricing:{referencePrice:799.99}},adminCookie)).status,400);
  await api('/admin/products/'+created.data.id,null,adminCookie,'DELETE');
 });
 await t.test('create product and replay purchase exactly once',async()=>{
  const created=await api('/admin/products',{name:'隔离测试商品',category:'cleaning',pricePerShare:1,totalShares:10,freeQuota:3},adminCookie);assert.equal(created.data.ok,true);product=created.data.id;
  const body={productId:product,shares:2,useFree:true,requestKey:'test-purchase-request-001'};
  const [a,b]=await Promise.all([api('/wallet/buy',body,userCookie),api('/wallet/buy',body,userCookie)]);
  assert.equal(a.data.ok,true,JSON.stringify(a.data));assert.equal(b.data.orderId,a.data.orderId);assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM orders')).rows[0].n),1);
  const balance=(await pool.query("SELECT paid_balance,free_balance FROM users WHERE id='u_test'")).rows[0];assert.equal(Number(balance.paid_balance),19);assert.equal(Number(balance.free_balance),9);
  assert.equal((await api('/wallet/buy',{...body,shares:3},userCookie)).status,409);
 });
 await t.test('archiving removes catalog entries while preserving historical orders and replay receipts',async()=>{
  await pool.query('UPDATE products SET catalog_archived=true WHERE id=$1',[product]);
  for(const path of ['/shop/products','/shop/catalog','/admin/products']){
   const response=await api(path,undefined,path.startsWith('/admin')?adminCookie:'');
   assert.equal(response.status,200);assert.ok(!response.data.products.some(p=>p.id===product));
  }
  assert.equal((await api('/shop/products/'+product)).data.product.status,'archived');
  assert.equal((await api('/wallet/buy',{productId:product,shares:1,useFree:false,requestKey:'archived-new-purchase-001'},userCookie)).status,400);
  assert.equal((await api('/wallet/buy',{productId:product,shares:2,useFree:true,requestKey:'test-purchase-request-001'},userCookie)).data.ok,true);
  assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM orders')).rows[0].n),1);
  await pool.query('UPDATE products SET catalog_archived=false WHERE id=$1',[product]);
 });
 await t.test('cleared archived participation disappears without refunds or lost receipts',async()=>{
  const balance=(await pool.query("SELECT paid_balance,free_balance FROM users WHERE id='u_test'")).rows[0];
  await pool.query("UPDATE products SET catalog_archived=true,status='done' WHERE id=$1",[product]);
  await pool.query("INSERT INTO draws(product_id,round,total_shares,locked_at,drawn_at,win_number,winner_user_id) VALUES($1,42,10,1,2,1,'u_test')",[product]);
  assert.ok((await api('/wallet/orders',undefined,userCookie)).data.orders.some(o=>o.product_id===product));
  assert.ok((await api('/shop/my-wins',undefined,userCookie)).data.wins.some(o=>o.product_id===product));
  await pool.query('UPDATE orders SET deleted_at=1 WHERE product_id=$1',[product]);
  assert.ok(!(await api('/wallet/orders',undefined,userCookie)).data.orders.some(o=>o.product_id===product));
  assert.ok(!(await api('/shop/my-wins',undefined,userCookie)).data.wins.some(o=>o.product_id===product));
  assert.ok(!(await api('/shop/notifications',undefined,userCookie)).data.products.some(o=>o.id===product));
  assert.ok(!(await api('/admin/wins',undefined,adminCookie)).data.wins.some(o=>o.product_id===product));
  assert.equal((await api('/wallet/address',{productId:product,name:'Old recipient',address:'Old address'},userCookie)).status,400);
  assert.deepEqual((await pool.query("SELECT paid_balance,free_balance FROM users WHERE id='u_test'")).rows[0],balance);
  assert.equal(Number((await pool.query('SELECT SUM(shares) AS n FROM orders WHERE product_id=$1',[product])).rows[0].n),2);
  assert.equal((await api('/wallet/buy',{productId:product,shares:2,useFree:true,requestKey:'test-purchase-request-001'},userCookie)).data.ok,true);
  await pool.query('UPDATE orders SET deleted_at=NULL WHERE product_id=$1',[product]);
  await pool.query("UPDATE products SET catalog_archived=false,status='active' WHERE id=$1",[product]);
  await pool.query('DELETE FROM draws WHERE product_id=$1',[product]);
 });
 await t.test('reset refunds with ledger and preserves permanent receipt',async()=>{
  assert.equal((await api('/admin/reset-product/'+product,{confirmation:'RESET',reason:'隔离退款测试'},adminCookie)).data.ok,true);
  assert.equal(Number((await pool.query("SELECT paid_balance FROM users WHERE id='u_test'")).rows[0].paid_balance),20);
  const replay=await api('/wallet/buy',{productId:product,shares:2,useFree:true,requestKey:'test-purchase-request-001'},userCookie);assert.equal(replay.status,409);
  assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM orders')).rows[0].n),0);
  assert(Number((await pool.query('SELECT COUNT(*) AS n FROM admin_audit')).rows[0].n)>0);
 });
 await t.test('balance changes validate and create ledger',async()=>{
  assert.equal((await api('/admin/fix-balance',{userId:'u_test',paidBalance:-1,reason:'测试原因'},adminCookie)).status,400);
  assert.equal((await api('/admin/fix-balance',{userId:'u_test',paidBalance:30,reason:'测试补偿'},adminCookie)).data.ok,true);
  assert.equal(Number((await pool.query("SELECT paid_balance FROM users WHERE id='u_test'")).rows[0].paid_balance),30);
 });
 await t.test('showcase reward remains claimed after delete and resubmit',async()=>{
  const payload={productId:product,mediaType:'image',mediaUrl:'https://example.com/photo.jpg'};
  assert.equal((await api('/showcase/submit',payload,userCookie)).status,403);
  assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM showcases')).rows[0].n),0);
  await pool.query("INSERT INTO draws(product_id,round,total_shares,locked_at,drawn_at,winner_user_id) VALUES ($1,42,10,1,2,'u_test')",[product]);
  assert.equal((await api('/showcase/submit',payload,adminCookie)).status,403);
  async function submit(){const r=await api('/showcase/submit',{productId:product,mediaType:'image',mediaUrl:'https://example.com/photo.jpg',caption:'测试晒单'},userCookie);assert.equal(r.data.ok,true,JSON.stringify(r));return r.data.id;}
  const first=await submit();assert.equal((await api('/showcase/review/'+first,{action:'approve'},adminCookie)).data.ok,true);
  const before=Number((await pool.query("SELECT free_balance FROM users WHERE id='u_test'")).rows[0].free_balance);
  assert.equal((await api('/showcase/'+first,null,userCookie,'DELETE')).data.ok,true);
  const second=await submit();assert.equal((await api('/showcase/review/'+second,{action:'approve'},adminCookie)).data.ok,true);
  assert.equal(Number((await pool.query("SELECT free_balance FROM users WHERE id='u_test'")).rows[0].free_balance),before);
 });
 await t.test('shipping notes survive state change; shipped address is immutable',async()=>{
  assert.equal((await api('/wallet/address',{productId:product,name:'收件人',address:'测试地址'},userCookie)).data.ok,true);
  assert.equal((await api('/admin/wins/'+product+'/ship',{status:'shipped',note:'tracking-test'},adminCookie)).data.ok,true);
  assert.equal((await api('/admin/wins/'+product+'/ship',{status:'done'},adminCookie)).data.ok,true);
  assert.equal((await pool.query('SELECT ship_note FROM draws WHERE product_id=$1',[product])).rows[0].ship_note,'tracking-test');
  assert.equal((await api('/wallet/address',{productId:product,name:'收件人',address:'新地址'},userCookie)).status,400);
  assert.equal((await api('/admin/reset-product/'+product,{confirmation:'RESET',reason:'测试拒绝'},adminCookie)).status,400);
 });
 await t.test('unconfigured payment does not create a recharge',async()=>{
  assert.equal((await api('/wallet/recharge',{amount:10,method:'stripe'},userCookie)).status,409);
  assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM recharges')).rows[0].n),0);
 });
 await t.test('invalid settings roll back as a unit',async()=>{
  const before=(await pool.query("SELECT v FROM config WHERE k='grantRegister'")).rows[0].v;
  assert.equal((await api('/admin/config',{grantRegister:123,recharge_packages:[{amount:1,bonus:-1}]},adminCookie)).status,400);
  assert.equal((await pool.query("SELECT v FROM config WHERE k='grantRegister'")).rows[0].v,before);
 });
 await t.test('full product settles once using a verified beacon',async()=>{
  const created=await api('/admin/products',{name:'开奖测试',category:'cleaning',pricePerShare:1,totalShares:3,freeQuota:0},adminCookie);
  const pid=created.data.id;
  const buy=await api('/wallet/buy',{productId:pid,shares:3,useFree:false,requestKey:'draw-test-purchase-001'},userCookie);assert.equal(buy.data.ok,true);
  await pool.query('UPDATE draws SET round=42 WHERE product_id=$1',[pid]);
  const realFetch=globalThis.fetch;
  const fixture=JSON.parse(fs.readFileSync(new URL('./fixtures/drand-quicknet-42.json',import.meta.url)));
  globalThis.fetch=async(url,...args)=>String(url).includes('/public/42')?Response.json(fixture):realFetch(url,...args);
  try{
    const {resolveDraw}=await import('../server/lib/resolveDraw.js');
    const [first,second]=await Promise.all([resolveDraw(pid),resolveDraw(pid)]);
    assert.equal(first.winner_user_id,'u_test');assert.equal(first.drawn_at,second.drawn_at);assert.equal(first.signature,fixture.signature);
    assert.equal((await pool.query('SELECT status FROM products WHERE id=$1',[pid])).rows[0].status,'done');
  }finally{globalThis.fetch=realFetch}
 });
 await t.test('reset password revokes sessions; disable preserves orders and can be reversed',async()=>{
  assert.equal((await api('/admin/users/u_test/reset-pwd',{password:'new-test-password'},adminCookie)).data.ok,true);
  assert.equal((await api('/wallet',null,userCookie)).status,401);
  userCookie=(await api('/auth/login',{account:'user@test.invalid',password:'new-test-password'})).cookie;
  assert.equal((await api('/admin/users/u_test',null,adminCookie,'DELETE')).data.ok,true);
  assert.equal((await api('/wallet',null,userCookie)).status,401);
  assert.equal((await pool.query("SELECT disabled FROM users WHERE id='u_test'")).rows[0].disabled,true);
  assert.equal((await api('/admin/users/u_test/enable',{},adminCookie)).data.ok,true);
  const enabledLogin=await api('/auth/login',{account:'user@test.invalid',password:'new-test-password'});
  assert.equal(enabledLogin.data.ok,true);userCookie=enabledLogin.cookie;
 });
 await t.test('search finds an old user beyond first page',async()=>{
  for(let i=0;i<105;i++)await pool.query("INSERT INTO users(id,account,account_type,name,pass_hash,role,invite_code,paid_balance,created_at) VALUES ($1,$2,'email','分页测试',$3,'user',$4,0,$5)",['page'+i,'page'+i+'@test.invalid',hash,'PAGE'+String(i).padStart(2,'0'),100+i]);
  const result=await api('/admin/users?q=user%40test.invalid&page=1',null,adminCookie);assert.equal(result.data.total,1);assert.equal(result.data.users[0].id,'u_test');
 });
 await t.test('legacy category creation rename order and deletion remain available',async()=>{
  const c=await api('/admin/categories',{name:'Recovery test',prefix:'RC',icon:'📦'},adminCookie);assert.equal(c.data.ok,true);
  assert.equal((await api('/admin/categories/'+c.data.key,{name:'Renamed',icon:'🎁'},adminCookie,'PUT')).data.ok,true);
  const cats=(await api('/shop/categories')).data.categories;
  const keys=[c.data.key,...cats.filter(x=>x.key!==c.data.key).map(x=>x.key)];
  assert.equal((await api('/admin/categories/reorder',{keys},adminCookie)).data.ok,true);
  assert.equal((await api('/shop/categories')).data.categories[0].name,'Renamed');
  assert.equal((await api('/admin/categories/'+c.data.key,null,adminCookie,'DELETE')).data.ok,true);
 });
 await t.test('restored free coin audit supports account and does not alter balance',async()=>{
  const before=(await api('/wallet',null,userCookie)).data.freeBalance;
  const detail=await api('/admin/free-coin-detail?account=user%40test.invalid',null,adminCookie);assert.equal(detail.data.ok,true);assert.equal(detail.data.user.id,'u_test');
  assert.equal(Number(detail.data.user.free_balance),Number(before));assert.ok(Array.isArray(detail.data.checkins));
  assert.equal((await api('/admin/free-coin-detail?userId=u_test',null,userCookie)).status,403);
 });
 await t.test('five free coins cover five distinct products, never twice per product; paid entries remain available',async()=>{
  await pool.query("INSERT INTO users(id,account,account_type,name,pass_hash,role,invite_code,paid_balance,free_balance,created_at) VALUES ('u_free','free@test.invalid','email','Free test',$1,'user','FREE01',20,5,1)",[hash]);
  const cookie=(await api('/auth/login',{account:'free@test.invalid',password:'test-admin-password'})).cookie;
  const ids=[];
  for(let i=0;i<5;i++){
   const pid=(await api('/admin/products',{name:'Free rule '+i,category:'cleaning',pricePerShare:1,totalShares:20,freeQuota:5},adminCookie)).data.id;ids.push(pid);
   const first=await api('/wallet/buy',{productId:pid,shares:1},cookie);assert.equal(first.data.usedFree,1);
   const again=await api('/wallet/buy',{productId:pid,shares:1},cookie);assert.equal(again.data.usedFree,0);assert.equal(again.data.usedPaid,1);
  }
  assert.equal((await api('/wallet',null,cookie)).data.freeBalance,0);
  const paid=await api('/wallet/buy',{productId:ids[0],shares:3,useFree:false},cookie);assert.equal(paid.data.usedPaid,3);assert.equal(paid.data.ok,true);
 });
 await t.test('invitation grants both sides once and reports actual invitation totals',async()=>{
  const cfg=(await api('/shop/config')).data.config;
  const before=(await api('/wallet',null,userCookie)).data.freeBalance;
  await pool.query('INSERT INTO email_codes(account,code,expires_at,sent_at) VALUES ($1,$2,$3,$4)',['invite@test.invalid','123456',Date.now()+60000,Date.now()]);
  const body={account:'invite@test.invalid',password:'test-password-123',code:'123456',invite:'TEST01'};
  const registered=await api('/auth/register',body);assert.equal(registered.data.ok,true,JSON.stringify(registered.data));
  assert.equal(Number(registered.data.user.free_balance),Number(cfg.grantInvitee));
  assert.equal((await api('/wallet',null,userCookie)).data.freeBalance,Number(before)+Number(cfg.grantInviter));
  assert.equal((await api('/auth/register',body)).data.ok,false);
  const me=(await api('/auth/me',null,userCookie)).data.user;assert.equal(Number(me.invites),1);assert.equal(Number(me.invite_earned),Number(cfg.grantInviter));
 });
 await t.test('user notifications include own off-page wins and disappear after address submission',async()=>{
  const p=(await api('/admin/products',{name:'Notification test',category:'cleaning',pricePerShare:1,totalShares:1},adminCookie)).data.id;
  await pool.query("UPDATE products SET status='done' WHERE id=$1",[p]);
  await pool.query("INSERT INTO draws(product_id,round,total_shares,locked_at,drawn_at,winner_user_id,win_number) VALUES ($1,42,1,1,2,'u_test',1)",[p]);
  assert.ok((await api('/shop/notifications',null,userCookie)).data.products.some(x=>x.id===p));
  assert.ok(!(await api('/shop/notifications',null,adminCookie)).data.products.some(x=>x.id===p));
  assert.equal((await api('/shop/notifications')).status,401);
  assert.equal((await api('/wallet/address',{productId:p,name:'测试',address:'测试地址'},userCookie)).data.ok,true);
  assert.ok(!(await api('/shop/notifications',null,userCookie)).data.products.some(x=>x.id===p));
  const fd=new FormData();fd.set('productId',p);fd.set('mediaType','video');fd.set('caption','超过旧5MB限额的恢复测试');fd.set('media',new Blob([new Uint8Array(6*1024*1024)],{type:'video/mp4'}),'test.mp4');
  const uploaded=await fetch(origin+'/api/showcase/submit',{method:'POST',headers:{Cookie:userCookie},body:fd});assert.equal((await uploaded.json()).ok,true);
 });
});
test('drand verifies real signed fixture and rejects tampering',async()=>{
 const {verifyBeaconData}=await import('../server/lib/drand.js');const data=JSON.parse(fs.readFileSync(new URL('./fixtures/drand-quicknet-42.json',import.meta.url)));
 assert.equal((await verifyBeaconData(data,42)).round,42);
 await assert.rejects(verifyBeaconData({...data,randomness:'00'.repeat(32)},42));
 await assert.rejects(verifyBeaconData(data,43));
});
test('product import rejects disguised domains and unsafe redirects',async()=>{
 const {fetchAmazon}=await import('../server/lib/amazon.js');
 await assert.rejects(fetchAmazon('https://www.amazon.com/s?i=specialty-aps'),e=>e.status===400&&e.message.includes('详情'));
 const {productUrl}=await import('../server/lib/productUrl.js');
 for(const value of ['https://evil.invalid/?doba.com/product/a/b','https://doba.com.evil.invalid/product/a/b','http://doba.com/product/a/b','https://user:password@doba.com/product/a/b','https://doba.com:444/product/a/b'])assert.throws(()=>productUrl(value));
 assert.equal(productUrl('https://www.doba.com/product/a/b').provider,'doba');
 assert.equal(productUrl('amazon.com/eos-Cashmere/dp/B08KT2Z93D?ref=test').url,'https://amazon.com/eos-Cashmere/dp/B08KT2Z93D?ref=test');
 assert.throws(()=>productUrl('amazon.com.evil.invalid/dp/B08KT2Z93D'));
});

test('Amazon USD price supports primary offer markup and structured offers, rejects unrelated prices',async()=>{
 const {extractUsdPrice}=await import('../server/lib/amazon.js');const url='https://www.amazon.com/dp/B08KT2Z93D';
 assert.equal(extractUsdPrice('<div id="corePriceDisplay_desktop_feature_div"><span class="a-price priceToPay"><span aria-hidden="true" class="a-offscreen">$1,200.50</span></span></div>',url),1200.5);
 assert.equal(extractUsdPrice('<div id="corePrice_feature_div"><span class="a-price"><span class="a-price-whole">200<span>.</span></span><span class="a-price-fraction">99</span></span></div>',url),200.99);
 assert.equal(extractUsdPrice('<script type="application/ld+json">{"@type":"Product","offers":{"price":"200","priceCurrency":"USD"}}</script>',url),200);
 assert.equal(extractUsdPrice('<span class="a-offscreen">$3.99</span><script>{"price":4.99}</script>',url),0);
 assert.equal(extractUsdPrice('<div id="corePrice_feature_div"><span class="a-price"><span class="a-offscreen">$200</span></span></div>',url.replace('.com','.ca')),0);
});

test('deleted email can register a fresh account without inheriting old wallet or session',async()=>{
 const {createSession,walletTx}=await import('../server/lib/helpers.js');
 const account='recycle@test.invalid';
 await pool.query("INSERT INTO users(id,account,account_type,name,pass_hash,role,invite_code,paid_balance,free_balance,created_at) SELECT 'u_recycle',$1,'email','old',pass_hash,'user','RECYCL',0,10,1 FROM users WHERE id='u_admin'",[account]);
 await walletTx('u_recycle','test-credit',17,'old balance');
 const oldCookie='lb_token='+await createSession('u_recycle');
 assert.equal((await api('/admin/users/u_recycle/delete',{confirmation:'DELETE'},adminCookie)).data.ok,true);
 const old=(await pool.query("SELECT * FROM users WHERE id='u_recycle'")).rows[0];
 assert.equal(old.deleted_account,account);assert.equal(old.account,'deleted:u_recycle');assert.equal(Number(old.paid_balance),17);
 assert.equal((await api('/wallet',null,oldCookie)).status,401);
 await pool.query('INSERT INTO email_codes(account,code,expires_at,sent_at) VALUES($1,$2,$3,$4)',[account,'123456',Date.now()+60000,Date.now()]);
 const registration=await api('/auth/register',{account,password:'new-recycle-password',code:'123456'});
 assert.equal(registration.data.ok,true,JSON.stringify(registration.data));assert.notEqual(registration.data.user.id,'u_recycle');assert.equal(Number(registration.data.user.paid_balance),0);
 const login=await api('/auth/login',{account,password:'new-recycle-password'});assert.equal(login.data.ok,true);assert.equal(login.data.user.id,registration.data.user.id);
 assert.equal((await api('/auth/login',{account,password:'test-admin-password'})).data.ok,false);
 assert.equal((await api('/admin/users/u_recycle/enable',{},adminCookie)).status,404);
});

test('startup releases emails for accounts deleted by the previous version',async()=>{
 await pool.query("INSERT INTO users(id,account,account_type,name,pass_hash,role,invite_code,created_at,disabled,deleted_at) SELECT 'u_old_deleted','old-deleted@test.invalid','email','old',pass_hash,'user','OLDDEL',1,true,1 FROM users WHERE id='u_admin'");
 const {initDB}=await import('../server/db.js');await initDB({seed:false});await initDB({seed:false});
 const u=(await pool.query("SELECT account,deleted_account FROM users WHERE id='u_old_deleted'")).rows[0];assert.equal(u.account,'deleted:u_old_deleted');assert.equal(u.deleted_account,'old-deleted@test.invalid');
});

test('authentication failures count toward brute-force limit', async () => {
 const invalid = await api('/auth/register', {account:'rate@test.invalid',password:'test-password',code:'000000'});
 assert.equal(invalid.status,400);
 let blocked = false;
 for (let i=0;i<31;i++) {
  const result=await api('/auth/login',{account:'missing@test.invalid',password:'incorrect'});
  if(result.status===429){blocked=true;break;}
  assert.equal(result.status,401);
 }
 assert.equal(blocked,true,'Repeated failures must trigger the authentication limiter');
});

test('admin test credits self and others once, rejects ordinary users and invalid amounts',async()=>{
 const body={amount:100,account:'user@test.invalid',requestKey:'11111111-1111-4111-8111-111111111111'};
 assert.equal((await api('/admin/test-recharge',body,userCookie)).status,403);
 assert.equal((await api('/admin/test-recharge',body)).status,401);
 assert.equal((await api('/admin/test-recharge',{...body,amount:-1},adminCookie)).status,400);
 const before=Number((await pool.query("SELECT paid_balance FROM users WHERE id='u_test'")).rows[0].paid_balance);
 const results=await Promise.all([api('/admin/test-recharge',body,adminCookie),api('/admin/test-recharge',body,adminCookie)]);
 assert(results.every(r=>r.data.ok));
 assert.equal(Number((await pool.query("SELECT paid_balance FROM users WHERE id='u_test'")).rows[0].paid_balance),before+100);
 assert.equal((await api('/admin/test-recharge',{...body,amount:101},adminCookie)).status,409);
 assert.equal((await api('/admin/test-recharge',{amount:10,requestKey:'22222222-2222-4222-8222-222222222222'},adminCookie)).data.ok,true);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM admin_audit WHERE action='test-recharge'")).rows[0].n,2);
});


test('150 shares permit only eight free coins total and one per person, then sell out and draw',async()=>{
 const created=await api('/admin/products',{name:'150份额度测试',category:'cleaning',pricing:{referencePrice:125}},adminCookie);
 assert.equal(created.data.ok,true);const id=created.data.id;
 const {createSession}=await import('../server/lib/helpers.js');const cookies=[];
 for(let i=0;i<9;i++){
  await pool.query("INSERT INTO users(id,account,account_type,name,pass_hash,role,invite_code,paid_balance,free_balance,created_at) VALUES($1,$2,'email','quota','unused','user',$3,500,10,1)",['quota'+i,'quota'+i+'@test.invalid','QUOTA'+i]);
  cookies.push('lb_token='+await createSession('quota'+i));
 }
 const results=await Promise.all(cookies.map(cookie=>api('/wallet/buy',{productId:id,shares:1},cookie)));
 assert.equal(results.filter(r=>r.data.usedFree===1).length,8);assert.equal(results.filter(r=>r.data.usedPaid===1).length,1);
 const repeat=await api('/wallet/buy',{productId:id,shares:1},cookies[0]);assert.equal(repeat.data.usedFree,0);assert.equal(repeat.data.usedPaid,1);
 const finish=await api('/wallet/buy',{productId:id,shares:140,useFree:false},cookies[0]);assert.equal(finish.data.ok,true);
 const p=(await api('/shop/products/'+id)).data.product;assert.equal(p.status,'drawing');assert.equal(p.sold,150);assert.equal(p.freeUsed,8);
 assert.equal((await api('/wallet/buy',{productId:id,shares:1},cookies[1])).status,400);
});


test('Amazon current main offer excludes per-ounce and per-piece unit prices',async()=>{
 const {extractUsdPrice}=await import('../server/lib/amazon.js');const url='https://www.amazon.com/dp/B08KT2Z93D';
 const html='<span class="aok-offscreen apex-pricetopay-accessibility-label">$8.47 with 23 percent savings</span><span class="apex-priceperunit-accessibility-label">$0.53 per fluid ounce</span>';
 assert.equal(extractUsdPrice(html,url),8.47);
 assert.equal(extractUsdPrice('<div id="corePrice_feature_div"><span class="a-price"><span class="a-offscreen"></span><span class="a-price-whole">8<span>.</span></span><span class="a-price-fraction">47</span></span><span class="a-price a-text-price"><span class="a-offscreen">$0.53</span></span></div>',url),8.47);
});

test('Amazon import falls back to rendered HTML when static page omits the price',async t=>{
 const {fetchAmazon}=await import('../server/lib/amazon.js');
 const basic='<input id="ASIN" value="B08SY7TLT9"><span id="productTitle">Test B08SY7TLT9</span><meta property="og:image" content="https://example.com/product.jpg">'+' '.repeat(6000);
 let fallback=0;
 t.mock.method(globalThis,'fetch',async url=>{
  if(String(url).startsWith('https://r.jina.ai/')){assert(String(url).includes('?th=1&psc=1'));fallback++;return new Response(basic+'<span class="apex-pricetopay-accessibility-label">$399.99</span>');}
  return new Response(basic);
 });
 const d=await fetchAmazon('https://www.amazon.com/dp/B08SY7TLT9?th=1&psc=1');assert.equal(d.refPrice,399.99);assert.equal(fallback,1);
});

test('delete user hides account, revokes sessions, preserves history and cannot be re-enabled',async()=>{
 const id='u_test',body={confirmation:'DELETE'};
 assert.equal((await api('/admin/users/'+id+'/delete',body,userCookie)).status,403);
 assert.equal((await api('/admin/users/'+id+'/delete',{},adminCookie)).status,400);
 assert.equal((await api('/admin/users/u_admin/delete',body,adminCookie)).status,400);
 const before=Number((await pool.query('SELECT count(*) AS n FROM orders WHERE user_id=$1',[id])).rows[0].n);
 assert.equal((await api('/admin/users/'+id+'/delete',body,adminCookie)).data.ok,true);
 assert.equal((await api('/wallet',null,userCookie)).status,401);
 assert.equal((await api('/admin/users?q=user%40test.invalid',null,adminCookie)).data.total,0);
 assert.equal((await api('/admin/users/'+id+'/enable',{},adminCookie)).status,404);
 assert.equal(Number((await pool.query('SELECT count(*) AS n FROM orders WHERE user_id=$1',[id])).rows[0].n),before);
 assert.equal((await api('/admin/users/'+id+'/delete',body,adminCookie)).data.ok,true);
 assert.equal(Number((await pool.query("SELECT count(*) AS n FROM admin_audit WHERE action='delete-user' AND target_id=$1",[id])).rows[0].n),1);
});


test('Amazon price requires selected ASIN match, not recommendation text, and retains selected variant',async()=>{
 const {inspectAmazonIdentity}=await import('../server/lib/amazon.js');
 const html='<input name="ASIN" value="B0DPNKVFVW" id="ASIN"><script>{"dimensionValuesDisplayData":{"B0DPNKVFVW":["Charcoal Gray"],"B0DWG2XQXF":["Black"]}}</script><a href="/dp/B0DWG2XQXF">G185 $799.99</a>';
 const a=inspectAmazonIdentity(html,'B0DPNKVFVW');assert.equal(a.matched,true);assert.equal(a.specs[1].v,'Charcoal Gray');
 assert.equal(inspectAmazonIdentity(html,'B0DWG2XQXF').matched,false);
 assert.equal(inspectAmazonIdentity('<a href="/dp/B0DPNKVFVW">Recommendation</a>','B0DPNKVFVW').matched,false);
});

test('SaleYee batch keeps complete supplier data, exact thresholds, stock gates, pagination and paid-round prices',async()=>{
 const {normalizeSaleyee}=await import('../server/lib/saleyeeCatalog.js');
 for(const row of [supplierProduct('67778771',150),{...supplierProduct(),currency:'CNY'},{...supplierProduct(),sourceUrl:'https://example.com/item/67778771.html?warehouseId=123'},{...supplierProduct(),referencePrice:200}])assert.throws(()=>normalizeSaleyee(row));
 const p=normalizeSaleyee(supplierProduct());assert.equal(p.totalShares,261);assert.equal(p.freeQuota,13);assert.equal(p.gallery.length,33);assert.ok(p.desc.length>2000);
 const rich=normalizeSaleyee({...supplierProduct(),descriptionHtml:'<img src="https://example.com/detail.jpg?a=1&amp;b=2"><img src=data:image/png;base64,a data-src=https://example.com/other.png><img src=javascript:alert(1)><script>let s="<img src=https://example.com/ignored.jpg>";</script>'});assert.equal(rich.gallery.length,35);assert.equal(rich.gallery[33].url,'https://example.com/detail.jpg?a=1&b=2');
 const rows=Array.from({length:65},(_,i)=>supplierProduct(String(90000000+i),200+i));rows[0].stock=0;
 const created=await api('/admin/import-saleyee-catalog',{products:rows},adminCookie);assert.equal(created.data.ok,true,JSON.stringify(created.data));assert.equal(created.data.created,65);assert.equal(created.data.unavailable,1);
 const digitalRows=Array.from({length:3},(_,i)=>({...supplierProduct(String(91000000+i),300+i),categories:[{name:'消费电子/器材'},{name:'摄影摄像'},{name:'照相机/摄像机'}],stock:i===0?0:10}));
 const digital=await api('/admin/import-saleyee-catalog',{products:digitalRows},adminCookie);assert.equal(digital.data.created,3);
 for(const [path,cookie] of [['/shop/catalog?limit=2',''],['/shop/products?limit=2',''],['/admin/products?limit=2',adminCookie]]){const top=(await api(path,undefined,cookie)).data.products;assert.equal(top.length,2);assert.ok(top.every(p=>digital.data.ids.slice(1).includes(p.id)));}
 assert.equal((await api('/shop/categories')).data.categories[0].name,'消费电子/器材');
 const id=created.data.ids[1],category=normalizeSaleyee(rows[0]).category;
 const first=(await api('/admin/products?category='+category+'&limit=30&page=1',undefined,adminCookie)).data;
 const last=(await api('/admin/products?category='+category+'&limit=30&page=3',undefined,adminCookie)).data;
 assert.equal(first.total,65);assert.equal(first.products.length,30);assert.equal(last.products.length,5);assert.ok(!first.products.some(p=>last.products.some(q=>q.id===p.id)));assert.ok(!('supplier_data' in first.products[0]));
 assert.ok(first.products.every(p=>p.status!=='unavailable'));assert.equal(last.products.at(-1).id,created.data.ids[0]);
 const found=(await api('/admin/products?search=90000001',undefined,adminCookie)).data;assert.equal(found.total,1);assert.equal(found.products[0].id,id);
 const catalog=(await api('/shop/catalog?category='+category+'&limit=50')).data;assert.equal(catalog.total,65);assert.ok(!catalog.products.some(p=>p.id===created.data.ids[0]));
 const catalogLast=(await api('/shop/catalog?category='+category+'&limit=50&page=2')).data;assert.equal(catalogLast.products.length,15);assert.equal(catalogLast.products.at(-1).id,created.data.ids[0]);assert.equal(catalogLast.products.at(-1).status,'unavailable');
 const legacyLast=(await api('/shop/products?category='+category+'&limit=50&page=2')).data;assert.equal(legacyLast.products.at(-1).id,created.data.ids[0]);
 const unavailableSearch=(await api('/shop/catalog?category='+category+'&search=90000000')).data;assert.equal(unavailableSearch.total,1);assert.equal(unavailableSearch.products[0].status,'unavailable');
 const search=(await api('/shop/catalog?search=90000001&category='+category)).data;assert.equal(search.total,1);assert.equal(search.products[0].id,id);
 assert.equal((await api('/shop/catalog?search=does-not-exist')).data.total,0);
 const categoryRow=(await api('/shop/categories')).data.categories.find(c=>c.key===category);assert.equal(categoryRow.product_count,65);
 assert.equal((await api('/wallet/buy',{productId:created.data.ids[0],shares:1,requestKey:'unavailable-supplier-product'},adminCookie)).status,400);
 const detail=(await api('/shop/products/'+id)).data.product;assert.equal(detail.sku,'90000001');assert.equal(detail.gallery.length,33);assert.ok(detail.desc.length>2000);assert.equal(detail.totalShares,241);
 await pool.query("INSERT INTO orders(id,user_id,product_id,shares,numbers,paid_coins,free_coins,created_at) VALUES ('o_supplier_protected','u_test',$1,1,'[1]',1,0,1)",[id]);
 const changed=supplierProduct('90000001',400);const update=await api('/admin/import-saleyee-catalog',{products:[changed]},adminCookie);assert.equal(update.data.updated,1);assert.equal(update.data.protected,1);
 const preserved=(await api('/shop/products/'+id)).data.product;assert.equal(preserved.totalShares,241);assert.equal(preserved.pricing.referencePrice,201);
 const stored=(await pool.query('SELECT supplier_data FROM products WHERE id=$1',[id])).rows[0];assert.equal(stored.supplier_data.referencePrice,400);
 const repeat=await api('/admin/import-saleyee-catalog',{products:rows.slice(2)},adminCookie);assert.equal(repeat.data.created,0);assert.equal(repeat.data.updated,63);
 await pool.query("DELETE FROM orders WHERE id='o_supplier_protected'");await pool.query('DELETE FROM products WHERE id=ANY($1)',[created.data.ids]);
 await pool.query('DELETE FROM products WHERE id=ANY($1)',[digital.data.ids]);
});

test('New Amazon digital and smart categories lead active products while unavailable products stay last',async()=>{
 const ids=['am_sort_digital','am_sort_smart','am_sort_home','am_sort_no_stock'];
 try{
  await pool.query("INSERT INTO categories(key,name,prefix,sort) VALUES('am_test_digital','通讯数码','AMTESTD',0),('am_test_smart','智能产品','AMTESTS',1)");
  for(const [i,id] of ids.entries())await pool.query('INSERT INTO products(id,sku,name,category,price_per_share,total_shares,free_quota,status,created_at) VALUES($1,$2,$3,$4,1,400,20,$5,$6)',[id,'test-'+id,'amazon-priority-test '+id,i===0||i===3?'am_test_digital':i===1?'am_test_smart':'cleaning',i===3?'unavailable':'active',i===2?9999999999999:i]);
  const first=(await api('/shop/catalog?search=amazon-priority-test&limit=2')).data;
  assert.equal(first.total,4);assert.deepEqual(new Set(first.products.map(p=>p.id)),new Set(ids.slice(0,2)));
  assert.equal(first.products[0].id,ids[0]);
  const last=(await api('/shop/catalog?search=amazon-priority-test&limit=2&page=2')).data;
  assert.deepEqual(last.products.map(p=>p.id),ids.slice(2));
  for(const [path,cookie] of [['/shop/products?limit=2',''],['/admin/products?limit=2',adminCookie]]){
   const top=(await api(path,undefined,cookie)).data.products;
   assert.deepEqual(new Set(top.map(p=>p.id)),new Set(ids.slice(0,2)));
  }
  assert.equal((await api('/wallet/buy',{productId:ids[3],shares:1,requestKey:'amazon-unavailable-test'},adminCookie)).status,400);
 }finally{await pool.query('DELETE FROM products WHERE id=ANY($1)',[ids]);await pool.query("DELETE FROM categories WHERE key IN ('am_test_digital','am_test_smart')");}
});
