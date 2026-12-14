export interface Thumbnail {url:string;obtainedAt:number;expiresAt:number}
// Legacy freshness window. It is not a provider CDN guarantee.
export const thumbnailLifetimeMs=7*86400000
export function thumbnailMaximumAgeMs(platform:string){
 return platform==='YouTube'?28*86400000:platform==='Twitch'?86400000:thumbnailLifetimeMs
}
export function thumbnailRefreshAgeMs(platform:string){
 return platform==='YouTube'?6*86400000:platform==='Twitch'?18*3600000:undefined
}
// Only metadata from a verified provider may populate this optional field.
export function thumbnailUrl(value:unknown,platform:string,identity:string):string|undefined {
 if(typeof value!=='string'||value.length>4096||[...value].some(character=>character.charCodeAt(0)<=32||character.charCodeAt(0)===127)||!identity.startsWith(platform+':'))return
 try{
  const url=new URL(value),host=url.hostname
  if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash)return
  if(platform==='YouTube'){
   if(!['i.ytimg.com','img.youtube.com'].includes(host))return
   const parts=url.pathname.split('/')
   if(!['vi','vi_webp'].includes(parts[1])||parts[2]!==identity.slice(8)||parts.length!==4||!/^[-\w]+\.(jpg|webp)$/.test(parts[3]))return
  }else if(platform==='Twitch'){
   if(!['clips-media-assets.twitch.tv','clips-media-assets2.twitch.tv','static-cdn.jtvnw.net'].includes(host))return
  }else if(platform==='TikTok'){
   if(!['tiktokcdn.com','tiktokcdn-us.com','tiktokcdn-eu.com','muscdn.com'].some(domain=>host===domain||host.endsWith('.'+domain)))return
  }else return
  return url.href
 }catch{return}
}
export function validThumbnail(value:unknown,platform:string,identity:string,now=Date.now()):Thumbnail|undefined {
 if(!Number.isSafeInteger(now)||now<0||!value||typeof value!=='object'||Array.isArray(value))return
 const data=value as Record<string,unknown>,url=thumbnailUrl(data.url,platform,identity)
 if(!url||!Number.isSafeInteger(data.obtainedAt)||!Number.isSafeInteger(data.expiresAt))return
 const obtainedAt=Number(data.obtainedAt),declaredExpiry=Number(data.expiresAt),age=declaredExpiry-obtainedAt,maximum=thumbnailMaximumAgeMs(platform)
 if(obtainedAt<0||obtainedAt>now+1000||age<=0||age>maximum&&age!==thumbnailLifetimeMs)return
 const signed=new URL(url).searchParams.get('x-expires')
 if(signed!==null&&!/^\d{1,12}$/.test(signed))return
 // Only the exact unsigned legacy YouTube policy is normalized. No new verification is invented.
 const legacyYouTube=platform==='YouTube'&&signed===null&&age===thumbnailLifetimeMs
 const expiresAt=Math.min(legacyYouTube?obtainedAt+maximum:declaredExpiry,obtainedAt+maximum,signed===null?Infinity:Number(signed)*1000)
 if(expiresAt<=now||expiresAt<=obtainedAt)return
 return {url,obtainedAt,expiresAt}
}
