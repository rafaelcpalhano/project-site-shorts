import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createIgdbCatalog} from '../server/games/igdb.ts'
import {createTwitchClipVerifier} from '../server/videos/twitch.ts'
import {createTikTokVerifier} from '../server/videos/tiktok.ts'
import {createThumbnail} from '../server/videos/thumbnail.ts'
import {thumbnailUrl} from '../src/lib/validation/thumbnail.ts'
import {createWorkerFetch} from '../server/runtime/worker-fetch.ts'
import {parseVideoUrl} from '../src/lib/validation/video-url.ts'

// Public examples previously selected by the owner. No arbitrary URL or Firestore access.
export const providerProbeSamples=Object.freeze({
 Twitch:'https://clips.twitch.tv/HardRockyCarrotShadyLulu-gjG9Vv9aB6r15Uag',
 TikTok:'https://www.tiktok.com/@revistaarkade/video/7701828211558108434',
})
function classifyTikTokThumbnail(value,point){
 const time=point.getTime(),video=parseVideoUrl(providerProbeSamples.TikTok)
 if(!Number.isSafeInteger(time)||time<0)return 'clock-invalid'
 if(value===undefined||value===null||value==='')return 'thumbnail-missing'
 const safe=thumbnailUrl(value,'TikTok',video.identity)
 if(!safe)return 'url-rejected'
 const expiry=new URL(safe).searchParams.get('x-expires')
 if(expiry!==null){
  if(!/^\d{1,12}$/.test(expiry))return 'expiry-invalid'
  if(Number(expiry)*1000<=time)return 'expiry-expired'
 }
 return createThumbnail(safe,'TikTok',video.identity,point)?'thumbnail-valid':'thumbnail-rejected'
}
export function validateProviderProbeContext(env,args){
 if(args.length!==1||args[0]!=='--probe-once'||env.CLIPZONE_PROVIDER_PROBE_ENABLED!=='true'||
  env.GITHUB_ACTIONS!=='true'||env.CI!=='true'||env.GITHUB_EVENT_NAME!=='workflow_dispatch'||
  !['both','tiktok-diagnostic'].includes(env.CLIPZONE_PROVIDER_PROBE_MODE??'both')||
  env.GITHUB_REPOSITORY!=='rafaelcpalhano/project-site-shorts'||env.GITHUB_REF!=='refs/heads/main'||
  env.GITHUB_WORKFLOW_REF!=='rafaelcpalhano/project-site-shorts/.github/workflows/thumbnail-provider-probe.yml@refs/heads/main')throw Error('provider-probe-not-authorized')
}
export function createProviderProbe(config,{fetcher,now,mode='both'}){
 if(!['both','tiktok-diagnostic'].includes(mode)||typeof fetcher!=='function'||typeof now!=='function'||mode==='both'&&[config?.twitchClientId,config?.twitchClientSecret].some(v=>typeof v!=='string'||!v||v.length>4096||/[\s\p{C}]/u.test(v)))throw Error('provider-probe-configuration-unavailable')
 const credentials=mode==='both'?{clientId:config.twitchClientId,clientSecret:config.twitchClientSecret}:undefined
 let claimed=false
 return async()=>{
  if(claimed)throw Error('provider-probe-already-consumed')
  claimed=true
  const signal=AbortSignal.timeout(40000),calls={token:0,Twitch:0,TikTok:0},statuses={}
  const transport=createWorkerFetch(fetcher)
  let diagnosticReason='transport-unavailable'
  const limitedFetch=async(input,init)=>{
   const url=new URL(String(input)),method=init?.method??'GET'
   const kind=url.origin==='https://id.twitch.tv'&&url.pathname==='/oauth2/token'&&method==='POST'&&!url.search?'token':
    url.origin==='https://api.twitch.tv'&&url.pathname==='/helix/clips'&&method==='GET'&&url.searchParams.size===1&&url.searchParams.get('id')===parseVideoUrl(providerProbeSamples.Twitch).identity.slice(7)?'Twitch':
    url.origin==='https://www.tiktok.com'&&url.pathname==='/oembed'&&method==='GET'&&url.searchParams.size===1&&url.searchParams.get('url')===providerProbeSamples.TikTok?'TikTok':null
   if(!kind||mode==='tiktok-diagnostic'&&kind!=='TikTok'||url.username||url.password||calls[kind]>=1)throw Error('provider-probe-network-refused')
   calls[kind]++
   const response=await transport(input,{...init,signal:AbortSignal.any([signal,...(init?.signal?[init.signal]:[])])})
   statuses[kind]=response.status
   if(mode==='tiktok-diagnostic'&&kind==='TikTok'){
    diagnosticReason=response.status===429?'rate-limited':'http-unavailable'
    if(response.ok){
     // Observe the same JSON read once by the existing adapter; retain only a fixed reason.
     const parse=response.json.bind(response)
     response.json=async()=>{
      try{const body=await parse();diagnosticReason=classifyTikTokThumbnail(body?.thumbnail_url,now());return body}
      catch(error){diagnosticReason='response-unreadable';throw error}
     }
    }
   }
   return response
  }
  const adapters={TikTok:createTikTokVerifier(limitedFetch)}
  if(credentials){const catalog=createIgdbCatalog(credentials,limitedFetch);adapters.Twitch=createTwitchClipVerifier({clientId:credentials.clientId,accessToken:catalog.accessToken,fetcher:limitedFetch})}
  const results=[]
  for(const platform of mode==='both'?['Twitch','TikTok']:['TikTok']){
   const video=parseVideoUrl(providerProbeSamples[platform])
   const evidence=await adapters[platform]({url:video.url,gameId:'provider-probe'})
   if(mode==='tiktok-diagnostic'&&statuses.TikTok>=200&&statuses.TikTok<300&&evidence.existence!=='confirmed'&&diagnosticReason!=='response-unreadable')diagnosticReason='provider-unconfirmed'
   const point=now()
   const thumbnail=evidence.existence==='confirmed'?createThumbnail(evidence.thumbnailUrl,platform,video.identity,point):undefined
   results.push({platform,existence:evidence.existence,thumbnailValid:!!thumbnail,
    ...(thumbnail?{lifetimeSeconds:Math.floor((thumbnail.expiresAt-thumbnail.obtainedAt)/1000)}:{}),
    ...(evidence.unavailableReason==='provider-rate-limited'?{rateLimited:true,retryAfterSeconds:evidence.retryAfterSeconds}:{}),
    httpStatus:statuses[platform]??null,
    ...(mode==='tiktok-diagnostic'?{diagnosticReason}: {})})
  }
  return {task:'thumbnail-provider-probe',status:results.every(r=>r.thumbnailValid)?'complete':'inconclusive',results,outbound:Object.values(calls).reduce((sum,n)=>sum+n,0),writes:0}
 }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 let watchdog
 try{
  validateProviderProbeContext(process.env,process.argv.slice(2))
  const run=createProviderProbe({twitchClientId:process.env.TWITCH_CLIENT_ID,twitchClientSecret:process.env.TWITCH_CLIENT_SECRET},{fetcher:fetch,now:()=>new Date(),mode:process.env.CLIPZONE_PROVIDER_PROBE_MODE??'both'})
  watchdog=setTimeout(()=>{console.error('provider-probe-deadline');process.exit(1)},60000);watchdog.unref()
  const result=await run();console.log(JSON.stringify(result));process.exitCode=result.status==='complete'?0:1
 }catch{console.error('provider-probe-unavailable');process.exitCode=1}
 finally{clearTimeout(watchdog)}
}
