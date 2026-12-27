import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {PGlite} from '@electric-sql/pglite';
import {amazonCategories,normalizeAmazonProduct,normalizeAmazonCatalog} from '../server/lib/amazonCatalog.js';
import {importAmazonCatalog} from '../server/lib/amazonCatalogImport.js';
import {parseHtml} from '../server/lib/amazon.js';
const now=Date.UTC(2026,11,26,11),run=promisify(execFile);
function fixture(index=0,category=amazonCategories[0].key){
 const asin='T'+String(index).padStart(9,'0');
 return {provider:'amazon',marketplace:'US',currency:'USD',asin,category,name:'Synthetic test fixture only',description:'Offline test data, never uploaded.',sourceUrl:`https://www.amazon.com/dp/${asin}`,referencePrice:250.01,availability:'in_stock',gallery:['https://m.media-amazon.com/images/I/test-only.jpg'],specs:[{k:'Model',v:'TEST'}],priceEvidence:{source:'authorized-catalog-api',providerName:'offline test fixture',asin,selectedAsin:asin,currency:'USD',amount:250.01,offerType:'current-buy-price',condition:'new',observedAt:new Date(now).toISOString()}};
}
test('Amazon current USD offer preserves ASIN, 1.2 multiplier and 5% free quota',()=>{
 const p=normalizeAmazonProduct(fixture(),{now});
 assert.equal(p.sku,'T000000000');assert.equal(p.pricing.referencePrice,250.01);assert.equal(p.totalShares,300);assert.equal(p.freeQuota,15);assert.equal(p.pricing.multiplier,1.2);assert.equal(p.status,'active');
});
test('Existing link importer keeps complete selected gallery, technical specs and stock without recommendations',()=>{
 const asin='B08K3V5XRL',images=Array.from({length:12},(_,i)=>({hiRes:`https://m.media-amazon.com/images/I/selected${i}._AC_SL1500_.jpg`,large:`https://m.media-amazon.com/images/I/selected${i}._AC_SL500_.jpg`}));
 const html=`<input id="ASIN" value="${asin}"><span id="productTitle">Test rice cooker</span><img id="landingImage" data-old-hires="${images[0].hiRes}"><script>{'colorImages':{'initial':${JSON.stringify(images)}},"recommendations":[{"hiRes":"https://m.media-amazon.com/images/I/unrelated.jpg"}]}</script><span class="apex-pricetopay-accessibility-label">$308.97</span><div id="availability"><span>Only 2 left in stock - order soon.</span></div><table id="productDetails_techSpec_section_1"><tr><th>Brand</th><td>TIGER</td></tr><tr><th>Model</th><td>JKT-D10U</td></tr></table>`;
 const p=parseHtml(html,'https://www.amazon.com/dp/'+asin,asin);
 assert.equal(p.gallery.length,12);assert.ok(p.gallery.every(g=>g.url.includes('/selected')));assert.ok(p.specs.some(s=>s.k==='Model'&&s.v==='JKT-D10U'));assert.equal(p.refPrice,308.97);assert.equal(p.availability,'in_stock');
 assert.equal(parseHtml(html.replace('Only 2 left in stock - order soon.','Currently unavailable.'),'https://www.amazon.com/dp/'+asin,asin).availability,'out_of_stock');
 assert.equal(parseHtml(html,'https://www.amazon.com/dp/B000000000','B000000000').availability,'unknown');
 const wrapped=JSON.stringify(images).replaceAll('\\','\\\\').replaceAll("'","\\'");
 const current=html.replace(JSON.stringify(images),`A.$.parseJSON('${wrapped}')`).replace('id="productDetails_techSpec_section_1"','class="a-keyvalue prodDetTable"');
 const parsed=parseHtml(current,'https://www.amazon.com/dp/'+asin,asin);assert.equal(parsed.gallery.length,12);assert.ok(parsed.specs.some(s=>s.k==='Brand'&&s.v==='TIGER'));
});
test('Amazon rejects threshold, foreign currency and installment/list prices',()=>{
 for(const amount of [0,120,119.99,NaN,250.001]){const row=fixture();row.referencePrice=amount;row.priceEvidence.amount=amount;assert.throws(()=>normalizeAmazonProduct(row,{now}),/价格/);}
 const row=fixture();row.currency='GBP';assert.throws(()=>normalizeAmazonProduct(row,{now}),/美元/);
 for(const type of ['list-price','installment','recommendation']){const r=fixture();r.priceEvidence.offerType=type;assert.throws(()=>normalizeAmazonProduct(r,{now}),/当前美元售价/);}
});
test('Amazon rejects selected-variant mismatch, unsupported source and stale/future price',()=>{
 const row=fixture();row.priceEvidence.selectedAsin='T999999999';assert.throws(()=>normalizeAmazonProduct(row,{now}),/ASIN/);
 const source=fixture();source.priceEvidence.source='search-snippet';assert.throws(()=>normalizeAmazonProduct(source,{now}),/来源/);
 for(const time of [now-86400001,now+300001]){const r=fixture();r.priceEvidence.observedAt=new Date(time).toISOString();assert.throws(()=>normalizeAmazonProduct(r,{now}),/24小时/);}
});
test('Amazon unavailable or unknown stock never becomes purchasable',()=>{
 for(const availability of ['out_of_stock','unknown'])assert.equal(normalizeAmazonProduct({...fixture(),availability},{now}).status,'unavailable');
 assert.throws(()=>normalizeAmazonProduct({...fixture(),availability:undefined},{now}),/库存/);
});
test('Amazon incomplete pictures, model and offer amount cannot enter catalog',()=>{
 assert.throws(()=>normalizeAmazonProduct({...fixture(),gallery:[]},{now}),/图片/);
 assert.throws(()=>normalizeAmazonProduct({...fixture(),gallery:['https://example.com/wrong.jpg']},{now}),/图片/);
 assert.throws(()=>normalizeAmazonProduct({...fixture(),specs:[]},{now}),/规格/);
 const row=fixture();row.priceEvidence.amount=251;assert.throws(()=>normalizeAmazonProduct(row,{now}),/售价/);
});
test('Complete Amazon catalog requires exactly 100 unique ASINs in each of six categories',()=>{
 const rows=amazonCategories.flatMap((c,n)=>Array.from({length:100},(_,i)=>fixture(n*100+i,c.key)));
 assert.equal(normalizeAmazonCatalog(rows,{now}).length,600);
 assert.throws(()=>normalizeAmazonCatalog(rows.slice(1),{now}),/600款/);
 const duplicate=structuredClone(rows);duplicate[599]=structuredClone(rows[0]);assert.throws(()=>normalizeAmazonCatalog(duplicate,{now}),/重复ASIN/);
 const wrong=structuredClone(rows);wrong[599].category=amazonCategories[0].key;assert.throws(()=>normalizeAmazonCatalog(wrong,{now}),/恰好100款/);
});
test('Import apply rejects incomplete export before opening any database connection',async()=>{
 const folder=await mkdtemp(join(tmpdir(),'luckybuy-amazon-validation-'));
 try{
  const file=join(folder,'incomplete-test-only.json');await writeFile(file,JSON.stringify([fixture()]));
  await assert.rejects(run(process.execPath,['scripts/import-amazon-catalog.mjs',file,'--apply'],{cwd:new URL('..',import.meta.url),env:{...process.env,DATABASE_URL:'postgresql://invalid:invalid@127.0.0.1:1/unused'}}),error=>/600款/.test(error.stderr)&&!/ECONNREFUSED/.test(error.stderr));
 }finally{await rm(folder,{recursive:true,force:true});}
});

test('Amazon catalog import commits all 600 products or rolls back, preserving historical conflicts',async()=>{
 const db=new PGlite(),rows=amazonCategories.flatMap((c,n)=>Array.from({length:100},(_,i)=>fixture(n*100+i,c.key)));
 rows[599].availability='out_of_stock';
 try{
  await db.exec(`CREATE TABLE products(id text PRIMARY KEY,sku text UNIQUE,name text,category text,emoji text,price_per_share int,total_shares int,free_quota int,free_used int,"desc" text,gallery text,specs text,source_url text,status text,created_at bigint,pricing jsonb,supplier_data jsonb,catalog_archived boolean DEFAULT false);
   CREATE TABLE categories(key text PRIMARY KEY,name text,prefix text UNIQUE,icon text,sort int);
   CREATE TABLE admin_audit(id text PRIMARY KEY,actor_id text,action text,target_id text,detail text,created_at bigint);
   CREATE TABLE orders(id text);CREATE TABLE draws(id text);CREATE TABLE showcases(id text);CREATE TABLE purchase_receipts(id text);CREATE TABLE showcase_rewards(id text);`);
  let insertions=0;
  const failing={query:async(sql,args)=>{if(sql.startsWith('INSERT INTO products')&&++insertions===50)throw Error('Injected write failure');return db.query(sql,args);}};
  await assert.rejects(importAmazonCatalog(failing,rows,{now}),/Injected write failure/);
  for(const table of ['products','categories','admin_audit'])assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,0);
  await db.query('INSERT INTO products(id,sku,catalog_archived) VALUES($1,$2,true)',['historic',rows[0].asin]);
  await assert.rejects(importAmazonCatalog(db,rows,{now}),/历史商品冲突/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM products')).rows[0].n,1);
  await db.query("DELETE FROM products WHERE id='historic'");
  const result=await importAmazonCatalog(db,rows,{now});assert.equal(result.products,600);assert.equal(result.unavailable,1);assert.equal(result.applied,true);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM categories')).rows[0].n,6);
  assert.ok((await db.query('SELECT prefix FROM categories')).rows.every(c=>/^[A-Z0-9]{2,4}$/.test(c.prefix)));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM products WHERE price_per_share=1 AND total_shares=300 AND free_quota=15')).rows[0].n,600);
  await assert.rejects(importAmazonCatalog(db,rows,{now}),/不能覆盖现有轮次/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM products')).rows[0].n,600);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM admin_audit')).rows[0].n,1);
  assert.equal(JSON.parse((await db.query('SELECT detail FROM admin_audit')).rows[0].detail).applied,true);
 }finally{await db.close();}
});
