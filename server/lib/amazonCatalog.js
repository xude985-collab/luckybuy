// Pure validation for an authorized Amazon US catalog export. No network or database access.
const clean=value=>String(value??'').trim();
export const amazonCategories=Object.freeze([
 {key:'am_digital',name:'通讯数码',prefix:'AMDG',icon:'📱',sort:0},
 {key:'am_smart',name:'智能产品',prefix:'AMSM',icon:'⌚',sort:1},
 {key:'am_appliances',name:'家用电器',prefix:'AMHA',icon:'🏠',sort:2},
 {key:'am_beauty',name:'高端化妆品',prefix:'AMBE',icon:'💄',sort:3},
 {key:'am_pets',name:'宠物用品',prefix:'AMPE',icon:'🐾',sort:4},
 {key:'am_outdoor',name:'户外旅游',prefix:'AMOT',icon:'🏕️',sort:5}
]);
function fail(message){throw new Error(message);}
function https(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u:null;}catch{return null;}}
function cents(value){const n=Number(value),c=Math.round(n*100);return Number.isFinite(n)&&Math.abs(n*100-c)<.00001?c:NaN;}

export function normalizeAmazonProduct(row,{now=Date.now()}={}){
 if(!row||row.provider!=='amazon'||row.marketplace!=='US'||row.currency!=='USD')fail('必须提供亚马逊美国站的美元商品记录');
 const asin=clean(row.asin).toUpperCase();if(!/^[A-Z0-9]{10}$/.test(asin))fail('ASIN无效');
 const category=amazonCategories.find(c=>c.key===row.category||c.name===row.category);if(!category)fail('商品不属于指定的六个品类');
 const source=https(row.sourceUrl);
 if(!source||!['amazon.com','www.amazon.com'].includes(source.hostname)||source.pathname!==`/dp/${asin}`)fail('来源链接与ASIN不一致');
 const amount=cents(row.referencePrice);if(!Number.isSafeInteger(amount)||amount<=12000||amount>66666600)fail('实际美元价格必须严格高于120，且精确到美分');
 const evidence=row.priceEvidence||{},observed=Date.parse(evidence.observedAt);
 if(!['amazon-creators-api','authorized-catalog-api','amazon-product-page'].includes(evidence.source)||!clean(evidence.providerName))fail('缺少商品数据来源');
 if(clean(evidence.asin).toUpperCase()!==asin||clean(evidence.selectedAsin).toUpperCase()!==asin)fail('报价与选中商品ASIN不一致');
 if(evidence.currency!=='USD'||cents(evidence.amount)!==amount||evidence.offerType!=='current-buy-price'||evidence.condition!=='new')fail('缺少对应新品的当前美元售价，不能使用划线价或分期价');
 if(!Number.isFinite(observed)||observed>now+300000||now-observed>86400000)fail('需要24小时内核实的报价');
 if(!['in_stock','out_of_stock','unknown'].includes(row.availability))fail('库存状态缺失');
 const name=clean(row.name),description=clean(row.description);
 if(!name||name.length>2000||!description)fail('商品名称或说明缺失');
 if(!Array.isArray(row.gallery)||!row.gallery.length||row.gallery.length>500)fail('商品图片缺失或过多');
 const gallery=[...new Set(row.gallery.map(image=>{
  const u=https(typeof image==='string'?image:image?.url);
  if(!u||!['m.media-amazon.com','images-na.ssl-images-amazon.com','images-eu.ssl-images-amazon.com'].includes(u.hostname))fail('商品图片必须为对应亚马逊图片地址');
  return u.href;
 }))].map(url=>({type:'image',url}));
 if(!Array.isArray(row.specs)||!row.specs.length||row.specs.some(s=>!clean(s.k)||!clean(s.v)))fail('商品规格缺失');
 const totalShares=Math.round(amount*1.2/100),freeQuota=Math.round(totalShares*.05);
 return {sku:asin,name,category:category.key,categoryName:category.name,emoji:category.icon,sourceUrl:source.href,
  desc:description,gallery,specs:[{k:'ASIN',v:asin},...row.specs.map(s=>({k:clean(s.k),v:clean(s.v)}))],
  totalShares,freeQuota,status:row.availability==='in_stock'?'active':'unavailable',
  pricing:{referencePrice:amount/100,currency:'USD',multiplier:1.2,freeRatio:5,priceConfirmed:true,confirmedAt:observed,source:evidence.source},
  supplier:{...row,asin,priceEvidence:{...evidence},importedAt:new Date(now).toISOString()}};
}

export function normalizeAmazonCatalog(rows,options={}){
 if(!Array.isArray(rows)||rows.length!==600)fail('完整商品目录必须为六个品类各100款，共600款');
 const products=rows.map(row=>normalizeAmazonProduct(row,options)),asins=new Set(),counts=new Map(amazonCategories.map(c=>[c.key,0]));
 for(const p of products){if(asins.has(p.sku))fail('目录包含重复ASIN：'+p.sku);asins.add(p.sku);counts.set(p.category,counts.get(p.category)+1);}
 if([...counts.values()].some(count=>count!==100))fail('每个品类必须恰好100款');
 return products;
}
