// Extract URLs only. Never insert or execute supplier HTML in the storefront.
export function descriptionImages(html,base='https://www.saleyee.com/'){
 const images=[];
 const clean=String(html||'').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'');
 for(const tag of clean.matchAll(/<img\b[^>]*>/gi))for(const m of tag[0].matchAll(/\b(?:src|data-src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>"']+))/gi)){
  const value=(m[1]||m[2]||m[3]).replace(/&amp;/gi,'&').replace(/&#(?:0*38|x0*26);/gi,'&');
  try{const u=new URL(value,base);if(u.protocol==='https:'&&!u.username&&!u.password)images.push(u.href);}catch{}
 }
 return [...new Set(images)];
}
