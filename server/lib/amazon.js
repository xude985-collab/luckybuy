import {productUrl,fetchProduct} from './productUrl.js';
/*
 * 亚马逊商品页抓取 + 解析（自建，无第三方 API）。
 *
 * 现实提醒：亚马逊有强反爬（风控/验证码/封 IP），此为“尽力而为”解析器：
 *   - 成功：返回标题/主图/图集/价格/要点，管理员在后台确认后再入库；
 *   - 失败：抛错，前端提示手动录入。
 * 若将来要稳定量产，换成 Rainforest/Canopy 这类付费 API，只需替换本文件的 fetchAmazon。
 */

const UA_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_BOT =
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

// 从 URL 提取 ASIN（/dp/ASIN 或 /gp/product/ASIN）
export function extractAsin(url) {
  const m = url.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/i)
    || url.match(/[?&]asin=([A-Z0-9]{10})/i);
  return m ? m[1].toUpperCase() : null;
}

function decodeEntities(s = '') {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .trim();
}

function pick(re, html) { const m = html.match(re); return m ? decodeEntities(m[1]) : ''; }

function elementMarkup(html, start) {
  const tag=html.slice(start).match(/^<(div|span)\b/i)?.[1];
  if(!tag)return '';
  const re=new RegExp('<\\/?'+tag+'\\b[^>]*>','gi');re.lastIndex=start;
  let depth=0,m;
  while((m=re.exec(html))){depth+=m[0][1]==='/'?-1:1;if(depth===0)return html.slice(start,re.lastIndex);}
  return '';
}

export function extractUsdPrice(html, url) {
  const usSite = /^(www\.)?amazon\.com$/.test(new URL(url).hostname);
  // Restrict HTML prices to the main offer, not recommendations, list prices or installments.
  if (usSite) {
    // Amazon's current main-offer markup. Never confuse per-unit labels with the product price.
    const main = pick(/<span[^>]*class=["'][^"']*\bapex-pricetopay-accessibility-label\b[^"']*["'][^>]*>\s*\$\s*([\d,]+(?:\.\d{1,2})?)/i, html);
    if (main && Number(main.replace(/,/g,''))>0) return Number(main.replace(/,/g,''));
    const blocks = [...html.matchAll(/<(?:div|span)[^>]*id=["'](?:corePriceDisplay_desktop_feature_div|corePrice_feature_div|apex_desktop|corePrice_mobile_feature_div)["'][^>]*>/gi)];
    for (const block of blocks) {
      const section = elementMarkup(html, block.index);
      const offer = [...section.matchAll(/<span[^>]*class=["']([^"']*)["'][^>]*>/gi)]
        .filter(m=>m[1].split(/\s+/).includes('a-price')&&!/a-text-price|priceperunit/i.test(m[1]));
      for (const match of offer) {
        const item=elementMarkup(section,match.index);
        const text = pick(/class=["'][^"']*a-offscreen[^"']*["'][^>]*>\s*\$\s*([\d,]+(?:\.\d{1,2})?)/i,item);
        const whole = pick(/class=["'][^"']*a-price-whole[^"']*["'][^>]*>\s*([\d,]+)/i,item);
        const fraction = pick(/class=["'][^"']*a-price-fraction[^"']*["'][^>]*>\s*(\d{2})/i,item);
        const price = Number(((whole && fraction ? whole+'.'+fraction : '') || text).replace(/,/g,''));
        if (price > 0) return price;
      }
    }
    const legacy=pick(/id=["']priceblock_(?:ourprice|dealprice)["'][^>]*>\s*\$\s*([\d,]+(?:\.\d{1,2})?)/i,html);
    if (legacy) return Number(legacy.replace(/,/g,''));
  }
  for (const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data=JSON.parse(match[1]);
      const nodes=Array.isArray(data)?data:(data['@graph']||[data]);
      for(const node of nodes){
        if(![node['@type']].flat().includes('Product'))continue;
        for(const offer of [node.offers].flat()){
          if(offer?.priceCurrency==='USD'&&Number(offer.price)>0)return Number(offer.price);
        }
      }
    } catch {}
  }
  return 0;
}

export function inspectAmazonIdentity(html, requestedAsin) {
  const ids=new Set();
  for(const m of html.matchAll(/<input\b[^>]*>/gi)){
    const attrs=Object.fromEntries([...m[0].matchAll(/([\w-]+)=["']([^"']*)["']/g)].map(a=>[a[1].toLowerCase(),a[2]]));
    if(attrs.id==='ASIN' && attrs.value)ids.add(attrs.value.toUpperCase());
  }
  const matched=ids.size===1 && ids.has(requestedAsin);
  const specs=[{k:'ASIN',v:requestedAsin}];
  if(matched){
    try {
      const values=JSON.parse(html.match(/"dimensionValuesDisplayData"\s*:\s*(\{[\s\S]*?\})/)?.[1]||'{}');
      const selected=values[requestedAsin];
      if(Array.isArray(selected)&&selected.length)specs.push({k:'所选规格',v:selected.join(' / ')});
    }catch{}
  }
  return {matched,requestedAsin,selectedAsin:ids.size===1?[...ids][0]:null,specs};
}

function jsonArrayAt(html,start){
  let depth=0,quoted=false,escaped=false;
  for(let i=start;i<html.length;i++){
    const ch=html[i];
    if(quoted){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;continue;}
    if(ch==='"'){quoted=true;continue;}if(ch==='[')depth++;else if(ch===']'&&--depth===0){try{return JSON.parse(html.slice(start,i+1));}catch{return null;}}
  }
  return null;
}
const plain=s=>decodeEntities(s.replace(/<[^>]+>/g,' ').replace(/[\u200e\u200f]/g,'').replace(/\s+/g,' '));
function quotedJson(html,start){
  const quote=html[start];if(!['"',"'"].includes(quote))return null;
  let value='';
  for(let i=start+1;i<html.length;i++){
    const ch=html[i];if(ch===quote){try{return JSON.parse(value);}catch{return null;}}
    if(ch!=='\\'){value+=ch;continue;}
    const next=html[++i];
    if(next==='u'&&/^[\da-f]{4}$/i.test(html.slice(i+1,i+5))){value+=String.fromCharCode(parseInt(html.slice(i+1,i+5),16));i+=4;}
    else if(next==='x'&&/^[\da-f]{2}$/i.test(html.slice(i+1,i+3))){value+=String.fromCharCode(parseInt(html.slice(i+1,i+3),16));i+=2;}
    else value+=({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f',v:'\v'}[next]??next);
  }
  return null;
}

export function parseHtml(html, url, asin) {
  // 标题：优先 productTitle，其次 og:title
  const title =
    pick(/<span[^>]*id="productTitle"[^>]*>([\s\S]*?)<\/span>/i, html) ||
    pick(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i, html) ||
    pick(/<title>([^<]+)<\/title>/i, html).replace(/\s*:\s*Amazon.*$/i, '');

  // 主图：og:image 或 landingImage 的 data-old-hires / src
  const mainImg =
    pick(/id="landingImage"[^>]*data-old-hires="([^"]+)"/i, html) ||
    pick(/id="landingImage"[^>]*src="([^"]+)"/i, html) ||
    pick(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i, html);

  // Retain all selected-variant images, one best URL per photograph. Never collect recommendation images.
  const gallery = new Map();
  function addImage(value){
    if(typeof value!=='string'||!/^https:\/\//i.test(value))return;
    const imagePath=value.match(/\/images\/I\/([^/?]+?)(?:\._[^/]+_)?\.(jpe?g|png|webp)(?:\?|$)/i);
    const key=imagePath?imagePath[1]+'.'+imagePath[2]:value.replace(/\._[^/]+_\.(jpe?g|png|webp)(?:\?.*)?$/i,'.$1');
    const score=Number(value.match(/(?:SL|UL|SX|SY)(\d+)/)?.[1]||10000),old=gallery.get(key);
    if(!old||score>old.score)gallery.set(key,{url:value,score});
  }
  addImage(mainImg);
  const initial=html.match(/["']colorImages["']\s*:\s*\{\s*["']initial["']\s*:\s*/);
  let selectedImages=null;
  if(initial){
    const start=initial.index+initial[0].length;
    if(html[start]==='[')selectedImages=jsonArrayAt(html,start);
    else {const wrapper=html.slice(start).match(/^(?:[\w$]+\.)*parseJSON\(\s*/);if(wrapper)selectedImages=quotedJson(html,start+wrapper[0].length);}
  }
  if(Array.isArray(selectedImages))for(const image of selectedImages)addImage(image.hiRes||image.large);
  const landing=html.match(/<img\b[^>]*\bid=["']landingImage["'][^>]*>/i)?.[0];
  const dynamic=landing&&pick(/data-a-dynamic-image=["']([^"']*(?:&quot;[^"']*)*)["']/i,landing);
  if(!selectedImages&&dynamic){try{for(const image of Object.keys(JSON.parse(dynamic)))addImage(image);}catch{}}

  // 价格：多种位置兜底
  const identity=inspectAmazonIdentity(html,asin);
  const price = identity.matched ? extractUsdPrice(html,url) : 0;
  const availabilityMatch=html.match(/<(?:div|span)\b[^>]*\bid=["']availability["'][^>]*>/i);
  const availabilityText=availabilityMatch?plain(elementMarkup(html,availabilityMatch.index)):'';
  const unavailable=/currently unavailable|temporarily out of stock|out of stock|cannot (?:be shipped|ship)|not deliverable/i.test(availabilityText);
  const available=!unavailable&&(/in stock|only \d+ left/i.test(availabilityText)||/id=["']add-to-cart-button["']/.test(html));
  const availability=identity.matched?(unavailable?'out_of_stock':available?'in_stock':'unknown'):'unknown';
  const specs=[...identity.specs];
  const technical=[...html.matchAll(/<table\b(?=[^>]*(?:id=["'](?:productDetails_techSpec_section_\d+|productDetails_detailBullets_sections\d+)["']|class=["'][^"']*\bprodDetTable\b))[^>]*>([\s\S]*?)<\/table>/gi)].filter(t=>!t[0].includes('productDetails_feedback_sections')).map(t=>t[1]);
  const overview=html.match(/<div\b[^>]*id=["']productOverview_feature_div["'][^>]*>/i);if(overview)technical.push(elementMarkup(html,overview.index));
  for(const table of technical){
    for(const row of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
      const cells=[...row[1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)].map(c=>plain(c[1]));
      if(cells.length>=2&&cells[0]&&cells.at(-1))specs.push({k:cells[0].replace(/\s*:\s*$/,''),v:cells.at(-1)});
    }
  }

  // 要点（feature bullets）→ 规格/描述
  const bullets = [];
  const flSection = html.match(/id="feature-bullets"[\s\S]*?<\/ul>/i);
  if (flSection) {
    for (const m of flSection[0].matchAll(/<span[^>]*class="a-list-item"[^>]*>([\s\S]*?)<\/span>/gi)) {
      const t = decodeEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
      if (t && t.length > 2) bullets.push(t);
    }
  }

  // 清理品牌名:去掉 "Amazon Basics"/"AmazonBasics" 前缀
  let cleanName = title || `Amazon 商品 ${asin || ''}`.trim();
  cleanName = cleanName.replace(/^Amazon\s*Basics?\s*/i, '').trim();

  return {
    name: cleanName,
    extractionVersion:'20261227-details-2',
    emoji: '📦',
    sourceUrl: url,
    asin,
    refPrice: price,                       // 参考价（美元），管理员据此定份数
    priceNote: price > 0 ? `抓取参考价 $${price}（未核实）。请核对原站实际可购买价格、规格和地区；不同会话价格可能不同` : '页面未提供可确认的美元售价，请手动补填参考价，系统会自动计算总份数及免费份数。',
    gallery: [...gallery.values()].map(image => ({ type: 'image', url: image.url })),
    specs:[...new Map(specs.map(s=>[s.k+'\u0000'+s.v,s])).values()],
    availability,availabilityText,
    condition:/\brenewed\b|refurbished/i.test(title)?'used':'new',
    priceEvidence: {requestedAsin:asin,selectedAsin:identity.selectedAsin,matched:identity.matched,sourceUrl:url,observedAt:Date.now()},
    desc: bullets.join('\n'),
    bullets,
  };
}

export async function fetchAmazon(rawUrl) {
  let url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  url=productUrl(url,'amazon').url;
  const asin = extractAsin(url);
  if (!asin) throw Object.assign(new Error('这是亚马逊列表页或非商品详情链接。请先点开具体商品，再复制含 /dp/商品编号 的详情页链接。'), { status: 400 });

  const UAs = [UA_CHROME, UA_BOT];
  let lastErr;
  let unpricedDraft;
  for (const ua of UAs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const resp = await fetchProduct(url, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': ua,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      clearTimeout(timer);
      if (!resp.ok) { lastErr = new Error(`HTTP ${resp.status}`); continue; }
      const html = await resp.text();
      if (html.length < 5000) { lastErr = new Error('页面过短，可能被拦截'); continue; }
      if (/api-services-support@amazon|Enter the characters you see below|To discuss automated access/i.test(html)) {
        lastErr = new Error('被亚马逊反爬拦截（验证码墙）'); continue;
      }
      const draft = parseHtml(html, url, asin);
      if (!draft.name || draft.gallery.length === 0) {
        lastErr = new Error('页面结构未识别'); continue;
      }
      if(draft.refPrice>0)return draft;
      unpricedDraft=draft;
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
    }
  }
  // A rendered public page supplies prices omitted from bot/static responses.
  try {
    const source=new URL(url); // Preserve every parameter from the user's original product link.
    const response=await fetch('https://r.jina.ai/'+source.href,{
      headers:{'X-Return-Format':'html'},signal:AbortSignal.timeout(25000)
    });
    if(response.ok){
      const html=await response.text();
      const draft=parseHtml(html,url,asin);
      if(draft.refPrice>0 && draft.gallery.length && draft.priceEvidence.matched)return draft;
      if(!unpricedDraft && draft.gallery.length)unpricedDraft=draft;
    }
  } catch(e){lastErr=e;}
  if(unpricedDraft)return unpricedDraft;
  throw lastErr || new Error('抓取失败');
}
