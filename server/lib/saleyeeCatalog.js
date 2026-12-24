import {createHash} from 'node:crypto';
import {genId,withTransaction} from './helpers.js';
import {audit,bad} from './operations.js';
import {descriptionImages} from './saleyeeImages.js';

const text=(v)=>String(v??'').trim();
const hash=v=>createHash('sha256').update(v).digest('hex');
const roots=['家居和家具','庭院和园艺','音乐艺术','户外、娱乐和运动','电器类','工商业设备','健康和美容','办公、教育与安全','宠物用品','玩具/婴童用品','汽摩配件','服饰箱包','消费电子/器材'];
const icons=['🛋️','🌿','🎸','🏕️','🔌','🛠️','💆','📚','🐾','🧸','🚗','👗','📱'];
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
 const gallery=[...new Set([...row.gallery.map(p=>https(p.url)).filter(Boolean),...descriptionImages(row.descriptionHtml,sourceUrl)])].map(url=>({type:'image',url}));if(!gallery.length)throw bad('商品图片URL无效');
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
 const packageLabels={SpecLength:'长(cm)',SpecWidth:'宽(cm)',SpecHeight:'高(cm)',SpecWeight:'重量(g)'};
 for(const [i,p] of (row.packages||[]).entries())for(const [k,v] of Object.entries(p))if(k!=='PackageNo'&&v!==null&&v!==''&&typeof v!=='object')specs.push({k:`包装${i+1} ${packageLabels[k]||k}`,v:String(v)});
 const available=stock>0&&!(Number(data.MinQty)>1);
 const pricing={referencePrice:price,currency:'USD',multiplier:1.5,freeRatio:5,priceConfirmed:true,confirmedAt:Date.parse(row.fetchedAt),source:'saleyee-account-quote'};
 return {sku,category,categoryName:root,name:text(row.name),desc:[text(row.nameEn),text(row.description)].filter(Boolean).join('\n\n'),sourceUrl,gallery,specs,totalShares,freeQuota,pricing,status:available?'active':'unavailable',supplier:{...row,sku,gallery,importedAt:new Date().toISOString()}};
}

export async function importSaleyeeBatch(rows,actor){
 if(!Array.isArray(rows)||!rows.length||rows.length>100)throw bad('每批需提供1至100个赛盈商品');
 const normalized=rows.map(normalizeSaleyee);if(new Set(normalized.map(p=>p.sku)).size!==rows.length)throw bad('批次包含重复SKU');
 return withTransaction(async c=>{
  await c.query("SELECT pg_advisory_xact_lock(73519123)");
  const existing=(await c.query('SELECT id,sku,status,catalog_archived,source_url FROM products WHERE sku=ANY($1) ORDER BY sku FOR UPDATE',[normalized.map(p=>p.sku)])).rows;
  for(const p of existing)if(!/https:\/\/(?:www\.)?saleyee\.com\/item\//.test(p.source_url||'')||p.catalog_archived)throw bad('SKU与已有商品或历史归档冲突，请先核对：'+p.sku,409);
  const bySku=new Map(existing.map(p=>[p.sku,p])),ids=existing.map(p=>p.id);
  const refs=ids.length?(await c.query('SELECT product_id FROM orders WHERE product_id=ANY($1) UNION SELECT product_id FROM draws WHERE product_id=ANY($1) UNION SELECT product_id FROM purchase_receipts WHERE product_id=ANY($1)',[ids])).rows:[];
  const protectedIds=[...new Set([...refs.map(r=>r.product_id),...existing.filter(p=>!['active','unavailable'].includes(p.status)).map(p=>p.id)])];
  const cats=[...new Map(normalized.map(p=>{const n=roots.indexOf(p.categoryName);return [p.category,{key:p.category,name:p.categoryName,prefix:'SY'+hash(p.categoryName).slice(0,8).toUpperCase(),icon:icons[n]||'📦',sort:n<0?900:100+n}]})).values()];
  await c.query(`INSERT INTO categories(key,name,prefix,icon,sort) SELECT key,name,prefix,icon,sort FROM jsonb_to_recordset($1::jsonb) AS x(key text,name text,prefix text,icon text,sort integer) ON CONFLICT(key) DO UPDATE SET name=EXCLUDED.name,icon=EXCLUDED.icon,sort=EXCLUDED.sort`,[JSON.stringify(cats)]);
  const records=normalized.map(p=>({id:bySku.get(p.sku)?.id||genId('p_'),sku:p.sku,name:p.name,category:p.category,total_shares:p.totalShares,free_quota:p.freeQuota,description:p.desc,gallery:JSON.stringify(p.gallery),specs:JSON.stringify(p.specs),source_url:p.sourceUrl,status:p.status,created_at:Date.now(),pricing:p.pricing,supplier_data:p.supplier}));
  await c.query(`INSERT INTO products AS p(id,sku,name,category,emoji,price_per_share,total_shares,free_quota,free_used,"desc",gallery,specs,source_url,status,created_at,pricing,supplier_data)
   SELECT id,sku,name,category,'📦',1,total_shares,free_quota,0,description,gallery,specs,source_url,status,created_at,pricing,supplier_data
   FROM jsonb_to_recordset($1::jsonb) AS x(id text,sku text,name text,category text,total_shares integer,free_quota integer,description text,gallery text,specs text,source_url text,status text,created_at bigint,pricing jsonb,supplier_data jsonb)
   ON CONFLICT(sku) DO UPDATE SET name=EXCLUDED.name,category=EXCLUDED.category,"desc"=EXCLUDED."desc",gallery=EXCLUDED.gallery,specs=EXCLUDED.specs,source_url=EXCLUDED.source_url,supplier_data=EXCLUDED.supplier_data,
   total_shares=CASE WHEN p.id=ANY($2::text[]) THEN p.total_shares ELSE EXCLUDED.total_shares END,
   free_quota=CASE WHEN p.id=ANY($2::text[]) THEN p.free_quota ELSE EXCLUDED.free_quota END,
   pricing=CASE WHEN p.id=ANY($2::text[]) THEN p.pricing ELSE EXCLUDED.pricing END,
   status=CASE WHEN p.id=ANY($2::text[]) THEN p.status ELSE EXCLUDED.status END`,[JSON.stringify(records),protectedIds]);
  const result={created:records.length-existing.length,updated:existing.length,protected:protectedIds.length,unavailable:normalized.filter(p=>p.status==='unavailable').length,ids:records.map(p=>p.id)};
  await audit(c,actor,'import-saleyee-catalog',null,{skus:normalized.map(p=>p.sku),...result});
  return result;
 });
}
