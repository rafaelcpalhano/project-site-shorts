// Server-only, opt-in credential for Firestore. No transport or credential loading.
const audience='https://firestore.googleapis.com/'
const unavailable=()=>new Error('server-credential-unavailable')
interface Options {
 projectId:string;clientEmail:string
 sign:(content:Uint8Array)=>Promise<Uint8Array>
 now:()=>Date
}
interface Issued {token:string;issuedAt:number;expiresAt:number}
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64url')

export function createFirestoreJwtProvider(options:Options){
 if(typeof options.projectId!=='string'||typeof options.clientEmail!=='string'||
  /[\s\p{C}]/u.test(options.projectId+options.clientEmail)||
  !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(options.projectId)||
  !new RegExp('^[a-z][a-z0-9-]{4,28}[a-z0-9]@'+options.projectId.replaceAll('-','\\-')+'\\.iam\\.gserviceaccount\\.com$').test(options.clientEmail)||
  typeof options.sign!=='function'||typeof options.now!=='function')throw unavailable()
 // Capture configuration without exposing a transport or a configurable audience.
 const email=options.clientEmail,sign=options.sign,now=options.now
 let cached:Issued|undefined,pending:Promise<Issued>|undefined
 const clock=()=>{
  try{const value=now().getTime();if(!Number.isSafeInteger(value)||value<0)throw unavailable();return value}
  catch{throw unavailable()}
 }
 return async():Promise<string>=>{
  const started=clock()
  if(cached&&started<cached.issuedAt){cached=undefined;throw unavailable()}
  if(cached&&started<cached.expiresAt-60000)return cached.token
  cached=undefined
  const signing=pending??=(async()=>{
   const issued=Math.floor(started/1000),expiresAt=(issued+3600)*1000
   if(!Number.isSafeInteger(expiresAt))throw unavailable()
   const content=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iss:email,sub:email,aud:audience,iat:issued,exp:issued+3600})
   const signature=await sign(new TextEncoder().encode(content))
   if(!(signature instanceof Uint8Array)||signature.byteLength<256||signature.byteLength>512)throw unavailable()
   return {token:content+'.'+Buffer.from(signature).toString('base64url'),issuedAt:started,expiresAt}
  })()
  try{
   const result=await signing,finished=clock()
   if(started<result.issuedAt||finished<started||finished>=result.expiresAt-60000)throw unavailable()
   cached=result;return result.token
  }catch{cached=undefined;throw unavailable()}
  finally{if(pending===signing)pending=undefined}
 }
}
