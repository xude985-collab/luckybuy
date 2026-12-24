// Extract URLs only. Never insert or execute supplier HTML in the storefront.
export function descriptionImages(html,base='https://www.saleyee.com/'){
 const images=[];
 for(const tag of String(html||'').matchAll(/<img\b[^>]*>/gi)){
  const m=tag[0].match(/\b(?:src|data-src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>"']+))/i);if(!m)continue;
  const value=(m[1]||m[2]||m[3]).replace(/&amp;/gi,'&').replace(/&#(?:0*38|x0*26);/gi,'&');
  try{const u=new URL(value,base);if(u.protocol==='https:'&&!u.username&&!u.password)images.push(u.href);}catch{}
 }
 return [...new Set(images)];
}
