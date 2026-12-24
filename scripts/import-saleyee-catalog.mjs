import fs from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
const args=process.argv.slice(2),file=args.find(a=>!a.startsWith('--'));
if(!file)throw Error('Usage: node scripts/import-saleyee-catalog.mjs <JSON or NDJSON[.gz]> [--apply]');
let input=await fs.readFile(file);if(file.endsWith('.gz'))input=gunzipSync(input);
const text=input.toString('utf8').replace(/^\uFEFF/,'').trim();let products;
try{const doc=JSON.parse(text);products=Array.isArray(doc)?doc:doc.products;}catch{products=text.split(/\r?\n/).map(s=>JSON.parse(s)).filter(r=>r.type==='product');}
if(!Array.isArray(products)||!products.length)throw Error('Product rows missing');
if(args.includes('--apply')){
 const config=JSON.parse(await fs.readFile(new URL('../本地恢复资料/new-database-private.json',import.meta.url),'utf8'));
 process.env.DATABASE_URL=config['External Database URL'];
}
const {normalizeSaleyee,importSaleyeeBatch}=await import('../server/lib/saleyeeCatalog.js');
const {default:pool}=await import('../server/db.js');
try{
 const unique=new Set();const counts={products:products.length,available:0,unavailable:0,categories:new Set(),created:0,updated:0,protected:0};
 for(const row of products){const p=normalizeSaleyee(row);if(unique.has(p.sku))throw Error('Duplicate SKU '+p.sku);unique.add(p.sku);counts[p.status==='active'?'available':'unavailable']++;counts.categories.add(p.categoryName);}
 if(args.includes('--apply'))for(let i=0;i<products.length;i+=50){const r=await importSaleyeeBatch(products.slice(i,i+50),'system:saleyee-catalog-import');for(const k of ['created','updated','protected'])counts[k]+=r[k];}
 console.log(JSON.stringify({...counts,categories:[...counts.categories],applied:args.includes('--apply')}));
}finally{await pool.end();}
