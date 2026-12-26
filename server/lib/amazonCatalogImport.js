import {randomUUID} from 'node:crypto';
import {normalizeAmazonCatalog,amazonCategories} from './amazonCatalog.js';

export async function importAmazonCatalog(client,rows,options={}){
 const products=normalizeAmazonCatalog(rows,options);
 const summary={products:products.length,categories:amazonCategories.map(c=>({name:c.name,count:products.filter(p=>p.category===c.key).length})),available:products.filter(p=>p.status==='active').length,unavailable:products.filter(p=>p.status==='unavailable').length,applied:false};
 try{
  await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='15s'");
  await client.query('LOCK TABLE products,orders,draws,showcases,purchase_receipts,showcase_rewards IN SHARE ROW EXCLUSIVE MODE');
  const existing=(await client.query('SELECT count(*)::int AS n FROM products WHERE NOT catalog_archived')).rows[0].n;
  if(existing)throw Error('请先备份并清理现有商品；批量导入不能覆盖现有轮次');
  const conflicts=(await client.query('SELECT sku FROM products WHERE sku=ANY($1::text[])',[products.map(p=>p.sku)])).rows;
  if(conflicts.length)throw Error('ASIN与保留的历史商品冲突：'+conflicts.map(p=>p.sku).join(','));
  await client.query(`INSERT INTO categories(key,name,prefix,icon,sort) SELECT key,name,prefix,icon,sort FROM jsonb_to_recordset($1::jsonb) AS x(key text,name text,prefix text,icon text,sort integer) ON CONFLICT(key) DO UPDATE SET name=EXCLUDED.name,icon=EXCLUDED.icon,sort=EXCLUDED.sort`,[JSON.stringify(amazonCategories.map(c=>({...c,prefix:c.key.toUpperCase()})))]);
  for(const p of products)await client.query(`INSERT INTO products(id,sku,name,category,emoji,price_per_share,total_shares,free_quota,free_used,"desc",gallery,specs,source_url,status,created_at,pricing,supplier_data) VALUES($1,$2,$3,$4,$5,1,$6,$7,0,$8,$9,$10,$11,$12,$13,$14,$15)`,['p_'+randomUUID().replaceAll('-','').slice(0,18),p.sku,p.name,p.category,p.emoji,p.totalShares,p.freeQuota,p.desc,JSON.stringify(p.gallery),JSON.stringify(p.specs),p.sourceUrl,p.status,Date.now(),p.pricing,p.supplier]);
  await client.query('INSERT INTO admin_audit(id,actor_id,action,target_id,detail,created_at) VALUES($1,$2,$3,$4,$5,$6)',['a_'+randomUUID(),'system:amazon-catalog-import','import-amazon-catalog','*',JSON.stringify({...summary,applied:true,asins:products.map(p=>p.sku)}),Date.now()]);
  await client.query('COMMIT');summary.applied=true;return summary;
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
}
