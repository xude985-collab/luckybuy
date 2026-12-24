import {createHash} from 'node:crypto';
import {genId,withTransaction} from './helpers.js';
import {audit,bad} from './operations.js';

const text=(v)=>String(v??'').trim();
const hash=v=>createHash('sha256').update(v).digest('hex');
function https(v){try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null;}catch{return null;}}

// Only an authenticated USD US-warehouse quote may enter this batch importer.
// Keep the source snapshot separately from the public product representation.
export function normalizeSaleyee(row){
 if(!row||row.provider!=='saleyee'||row.currency!=='USD'||row.country!=='US'||Number(row.warehouseId)!==123)throw bad('赛盈商品必须为美国仓123的美元报价');
 const sku=text(row.sku);if(!/^\d{6,14}$/.test(sku))throw bad('赛盈SKU格式无效');
 const sourceUrl=https(row.sourceUrl);const u=sourceUrl&&new URL(sourceUrl);
 if(!u||!['saleyee.com','www.saleyee.com'].includes(u.hostname)||u.pathname!==`/item/${sku}.html`||u.searchParams.get('warehouseId')!=='123')throw bad('赛盈商品来源与SKU不一致');
 const price=Number(row.referencePrice),cents=Math.round(price*100);
 if(!Number.isFinite(price)||cents<=15000||cents>66666600||Math.abs(price*100-cents)>0.00001)throw bad('赛盈美元价格必须严格大于150且精确到美分');
 if(!row.name||!row.nameEn||text(row.name).length>2000||text(row.nameEn).length>2000)throw bad('商品中英文名称不完整');
 if(!Array.isArray(row.categories)||!row.categories.length||row.categories.some(c=>!text(c.name)))throw bad('赛盈商品目录缺失');
 if(!Array.isArray(row.gallery)||!row.gallery.length||row.gallery.length>500)throw bad('赛盈商品图片缺失或过多');
 const gallery=[...new Set(row.gallery.map(p=>https(p.url)).filter(Boolean))].map(url=>({type:'image',url}));if(!gallery.length)throw bad('商品图片URL无效');
 const stock=Number(row.stock);if(!Number.isSafeInteger(stock)||stock<0)throw bad('商品库存无效');
 if(!row.fetchedAt||!Number.isFinite(Date.parse(row.fetchedAt)))throw bad('商品报价采集时间缺失');
 const data=row.sourceData||{};if(String(data.Sku)!==sku||Number(data.Id)!==Number(row.productId))throw bad('供应商原始商品标识不匹配');
 const regions=data.ProductDetailRegionLogisticsProductList||[];
 const quote=regions.filter(r=>r.WarehouseCountryCode==='US'&&r.CurrencyCode==='USD'&&Number(r.WarehouseId)===123).flatMap(r=>(r.ProductDetailLogisticsProductList||[]).filter(q=>!q.IsSelfPick&&!/Self[ -]?Pick|自提/i.test(q.LogisticsProductName||''))).find(q=>Number(q.LogisticsProductId)===Number(row.logisticsProductId)&&Math.round(Number(Number(q.DiscountPrice_d)>0?q.DiscountPrice_d:q.Price_d)*100)===cents);
 if(!quote)throw bad('美元价格与供应商物流报价不匹配');
 const totalShares=Math.round(price*1.5),freeQuota=Math.round(totalShares*.05);
 const root=text(row.categories[0].name),category='sy_'+hash(root).slice(0,12);
 const specs=[{k:'SKU',v:sku},{k:'SPU',v:text(row.spu)},{k:'商品目录',v:row.categories.map(c=>text(c.name)).join(' > ')},{k:'仓库',v:'美国仓'},{k:'供应商库存',v:String(stock)}];
 if(data.BrandName||data.BrandNameEn)specs.push({k:'品牌',v:text(data.BrandName||data.BrandNameEn)});
 for(const [key,label] of [['GoodsLength','商品长(cm)'],['GoodsWidth','商品宽(cm)'],['GoodsHeight','商品高(cm)'],['GoodsWeight','商品重量(g)']])if(Number(data[key])>0)specs.push({k:label,v:String(data[key])});
 for(const [i,p] of (row.packages||[]).entries())for(const [k,v] of Object.entries(p))if(v!==null&&v!==''&&typeof v!=='object')specs.push({k:`包装${i+1} ${k}`,v:String(v)});
 const available=stock>0&&!(Number(data.MinQty)>1);
 const pricing={referencePrice:price,currency:'USD',multiplier:1.5,freeRatio:5,priceConfirmed:true,confirmedAt:Date.parse(row.fetchedAt),source:'saleyee-account-quote'};
 return {sku,category,categoryName:root,name:text(row.name),desc:[text(row.nameEn),text(row.description)].filter(Boolean).join('\n\n'),sourceUrl,gallery,specs,totalShares,freeQuota,pricing,status:available?'active':'unavailable',supplier:{...row,sku,gallery,importedAt:new Date().toISOString()}};
}

export async function importSaleyeeBatch(rows,actor){
 if(!Array.isArray(rows)||!rows.length||rows.length>100)throw bad('每批需提供1至100个赛盈商品');
 const normalized=rows.map(normalizeSaleyee);if(new Set(normalized.map(p=>p.sku)).size!==rows.length)throw bad('批次包含重复SKU');
 return withTransaction(async c=>{
  await c.query("SELECT pg_advisory_xact_lock(73519123)");
  const result={created:0,updated:0,protected:0,unavailable:0,ids:[]};
  for(const p of normalized){
   await c.query('INSERT INTO categories(key,name,prefix,icon,sort) VALUES($1,$2,$3,$4,$5) ON CONFLICT(key) DO NOTHING',[p.category,p.categoryName,'SY'+hash(p.categoryName).slice(0,8).toUpperCase(),'📦',100]);
   const current=(await c.query('SELECT id,status,catalog_archived,source_url FROM products WHERE sku=$1 FOR UPDATE',[p.sku])).rows[0];
   if(current&&(!/https:\/\/(?:www\.)?saleyee\.com\/item\//.test(current.source_url||'')||current.catalog_archived))throw bad('SKU与已有商品或历史归档冲突，请先核对：'+p.sku,409);
   const id=current?.id||genId('p_');
   const protectedRound=!!current&&((await c.query('SELECT 1 FROM orders WHERE product_id=$1 UNION ALL SELECT 1 FROM draws WHERE product_id=$1 UNION ALL SELECT 1 FROM purchase_receipts WHERE product_id=$1 LIMIT 1',[id])).rows.length>0||!['active','unavailable'].includes(current.status));
   if(!current){
    await c.query(`INSERT INTO products(id,sku,name,category,emoji,price_per_share,total_shares,free_quota,free_used,"desc",gallery,specs,source_url,status,created_at,pricing,supplier_data) VALUES($1,$2,$3,$4,'📦',1,$5,$6,0,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb)`,[id,p.sku,p.name,p.category,p.totalShares,p.freeQuota,p.desc,JSON.stringify(p.gallery),JSON.stringify(p.specs),p.sourceUrl,p.status,Date.now(),JSON.stringify(p.pricing),JSON.stringify(p.supplier)]);result.created++;
   }else{
    await c.query(`UPDATE products SET name=$2,category=$3,"desc"=$4,gallery=$5,specs=$6,source_url=$7,supplier_data=$8::jsonb${protectedRound?'':',total_shares=$9,free_quota=$10,pricing=$11::jsonb,status=$12'} WHERE id=$1`,[id,p.name,p.category,p.desc,JSON.stringify(p.gallery),JSON.stringify(p.specs),p.sourceUrl,JSON.stringify(p.supplier),...protectedRound?[]:[p.totalShares,p.freeQuota,JSON.stringify(p.pricing),p.status]]);result.updated++;if(protectedRound)result.protected++;
   }
   if(p.status==='unavailable')result.unavailable++;result.ids.push(id);
  }
  await audit(c,actor,'import-saleyee-catalog',null,{skus:normalized.map(p=>p.sku),...result});
  return result;
 });
}
