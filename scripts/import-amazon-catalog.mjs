import fs from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {normalizeAmazonCatalog,amazonCategories} from '../server/lib/amazonCatalog.js';
import {importAmazonCatalog} from '../server/lib/amazonCatalogImport.js';

const args=process.argv.slice(2),file=args.find(a=>!a.startsWith('--'));
if(!file)throw Error('Usage: node scripts/import-amazon-catalog.mjs <authorized-export.json|ndjson[.gz]> [--apply]');
let buffer=await fs.readFile(file);if(file.endsWith('.gz'))buffer=gunzipSync(buffer);
const text=buffer.toString('utf8').replace(/^\uFEFF/,'').trim();let rows;
try{const doc=JSON.parse(text);rows=Array.isArray(doc)?doc:doc.products;}
catch{rows=text.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));}
// Validate the ENTIRE catalog before connecting, creating categories or changing products.
const products=normalizeAmazonCatalog(rows),summary={products:products.length,categories:amazonCategories.map(c=>({name:c.name,count:products.filter(p=>p.category===c.key).length})),available:products.filter(p=>p.status==='active').length,unavailable:products.filter(p=>p.status==='unavailable').length,applied:false};
if(args.includes('--apply')){
 let connectionString=process.env.DATABASE_URL;
 if(!connectionString){const config=JSON.parse(await fs.readFile(new URL('../本地恢复资料/new-database-private.json',import.meta.url),'utf8'));connectionString=config['External Database URL'];}
 const {default:pg}=await import('../server/node_modules/pg/lib/index.js');
 const client=new pg.Client({connectionString,ssl:{rejectUnauthorized:false},connectionTimeoutMillis:30000,query_timeout:60000});
 try{
  await client.connect();Object.assign(summary,await importAmazonCatalog(client,rows));
 }finally{await client.end();}
}
console.log(JSON.stringify(summary));
