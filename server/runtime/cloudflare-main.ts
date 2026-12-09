import {thumbnailPilotOpen} from '../videos/thumbnail-pilot.ts'
import {workerApiHeaders} from './worker-api-headers.ts'
import {createCloudflareApplication} from './cloudflare-application.ts'
import type {CloudflareApplicationConfiguration} from './cloudflare-application.ts'
import {serveStaticGameCover} from './static-game-cover.ts'

interface Environment {
 ASSETS:{fetch:(request:Request)=>Promise<Response>}
 CLIPZONE_ORIGIN:string;FIREBASE_PROJECT_ID:string;FIREBASE_AUTH_PROJECT_ID:string
 FIREBASE_SERVICE_EMAIL:string;FIREBASE_SERVICE_PRIVATE_KEY:string
 CLIPZONE_VISITOR_SECRET:string;CLIPZONE_NETWORK_SECRET:string
 FIREBASE_AUTH_API_KEY:string;FIREBASE_AUTH_APP_ID:string;CLIPZONE_ADMIN_UIDS:string
 TWITCH_CLIENT_ID:string;TWITCH_CLIENT_SECRET:string;YOUTUBE_API_KEY:string
 CLIPZONE_TRANSLATION_ENABLED?:string
 CLOUDFLARE_ACCOUNT_ID?:string;CLOUDFLARE_AI_TOKEN?:string
 CLIPZONE_THUMBNAILS_ENABLED?:string
 CLIPZONE_THUMBNAILS_AUTH?:string
 CLIPZONE_THUMBNAILS_PILOT?:string
 CLIPZONE_JOBS_ENABLED?:string
 CLIPZONE_RANKING_ENABLED?:string
 CLIPZONE_RANKING_RETENTION_ENABLED?:string
 CLIPZONE_RANKING_PILOT?:string
 CLIPZONE_PROVIDER_DIAGNOSTICS?:string
 CLIPZONE_HOMOLOGATION_OBSERVABILITY?:string
}
const observedRoutes=new Set(['/api/admin/config','/api/admin/session','/api/admin/games/catalog','/api/admin/queue','/api/admin/comments/queue','/api/session','/api/feed','/api/feed/ordered','/api/games/list','/api/games/search','/api/games/manual','/api/games/confirm','/api/shorts','/api/shorts/detail','/api/shorts/preview','/api/comments','/api/comments/list','/api/likes/state','/api/likes/set','/api/reports','/api/playback/failure'])
let observationId:string|undefined,observationSequence=0
const seenObservationRoutes=new Set<string>()
const applications=new WeakMap<Environment,{signature:string;app:ReturnType<typeof createCloudflareApplication>}>()
function application(env:Environment){
 const config:CloudflareApplicationConfiguration={origin:env.CLIPZONE_ORIGIN,projectId:env.FIREBASE_PROJECT_ID,authProjectId:env.FIREBASE_AUTH_PROJECT_ID,
  serviceEmail:env.FIREBASE_SERVICE_EMAIL,servicePrivateKey:env.FIREBASE_SERVICE_PRIVATE_KEY,visitorSecret:env.CLIPZONE_VISITOR_SECRET,networkSecret:env.CLIPZONE_NETWORK_SECRET,
  authApiKey:env.FIREBASE_AUTH_API_KEY,authAppId:env.FIREBASE_AUTH_APP_ID,adminUids:env.CLIPZONE_ADMIN_UIDS.split(',').map(value=>value.trim()).filter(Boolean),
  twitchClientId:env.TWITCH_CLIENT_ID,twitchClientSecret:env.TWITCH_CLIENT_SECRET,youtubeApiKey:env.YOUTUBE_API_KEY,
  ...(env.CLIPZONE_THUMBNAILS_AUTH==='jwt'?{thumbnailAuth:'jwt' as const}:{}),
  ...(env.CLIPZONE_TRANSLATION_ENABLED==='true'?{translation:{accountId:env.CLOUDFLARE_ACCOUNT_ID??'',token:env.CLOUDFLARE_AI_TOKEN??''}}:{})}
 // Private memory only. Compare bindings to invalidate caches on secret rotation,
 // including when a local host reuses and mutates the same env object.
 const signature=JSON.stringify(config),cached=applications.get(env)
 if(cached?.signature===signature)return cached.app
 const app=createCloudflareApplication(config,{assets:request=>env.ASSETS.fetch(request),fetcher:(input,init)=>fetch(input,init),now:()=>new Date(),observeTikTok:env.CLIPZONE_PROVIDER_DIAGNOSTICS==='true'?event=>console.info('clipzone-tiktok',JSON.stringify(event)):undefined})
 applications.set(env,{signature,app});return app
}
/** Prepared entry only. No manifest, bindings, cron, resources or deploy enabled. */
export default {
 async fetch(request:Request,env:Environment):Promise<Response>{
  try{
   const url=new URL(request.url),api=url.pathname==='/api'||url.pathname.startsWith('/api/')
   if(!api){if(url.origin!==env.CLIPZONE_ORIGIN)return Response.json({error:'invalid-origin'},{status:403,headers:workerApiHeaders(request)});return url.pathname.startsWith('/images/games/')?serveStaticGameCover(request,r=>env.ASSETS.fetch(r)):env.ASSETS.fetch(request)}
   const observe=env.CLIPZONE_HOMOLOGATION_OBSERVABILITY==='true'
   const previous=observe?applications.get(env)?.app:undefined,app=application(env)
   const route=observedRoutes.has(url.pathname)?url.pathname:'other'
   const observation=observe?{isolate:observationId??=(crypto.randomUUID()),sequence:++observationSequence,firstApiInIsolate:observationSequence===1,applicationCreated:previous!==app,firstRouteInIsolate:!seenObservationRoutes.has(route),route,method:['GET','POST','HEAD','OPTIONS'].includes(request.method)?request.method:'other'}:undefined
   if(observe)seenObservationRoutes.add(route)
   const response=await app(request)
   if(observation)try{console.info('clipzone-homologation',JSON.stringify({...observation,status:response.status}))}catch{ /* Observation must not change the response. */ }
   return response
  }catch{return Response.json({error:'service-unavailable'},{status:503,headers:workerApiHeaders(request)})}
 },
 async scheduled(_event:unknown,env:Environment){
  const allJobs=env.CLIPZONE_JOBS_ENABLED==='true'
  if(env.CLIPZONE_THUMBNAILS_PILOT!==undefined&&env.CLIPZONE_THUMBNAILS_ENABLED!=='true')return {status:'disabled',reason:'thumbnail-pilot-not-enabled'}
  if(env.CLIPZONE_THUMBNAILS_ENABLED==='true'){
   if(env.CLIPZONE_THUMBNAILS_AUTH!==undefined&&!['oauth','jwt'].includes(env.CLIPZONE_THUMBNAILS_AUTH))return {task:'thumbnails',status:'disabled',reason:'invalid-thumbnail-auth-mode'}
   // The dedicated thumbnail mode must never start the retired ranking or broad jobs.
   if(allJobs||env.CLIPZONE_RANKING_ENABLED==='true'||env.CLIPZONE_RANKING_PILOT!==undefined)return {status:'disabled',reason:'conflicting-maintenance-mode'}
   if(env.CLIPZONE_THUMBNAILS_PILOT!==undefined){
    try{if(!thumbnailPilotOpen(env.CLIPZONE_THUMBNAILS_PILOT,_event,Date.now()))return {task:'thumbnails',status:'disabled',reason:'pilot-outside-window'}}
    catch{return {task:'thumbnails',status:'disabled',reason:'invalid-pilot'}}
   }
   try{const result=await application(env).thumbnailMaintenance();console.info('clipzone-thumbnails',JSON.stringify(result));return result}
   catch{return {task:'thumbnails',status:'deferred',reason:'configuration-unavailable'}}
  }
  if(!allJobs&&env.CLIPZONE_RANKING_ENABLED!=='true')return {status:'disabled'}
  if(env.CLIPZONE_RANKING_PILOT!==undefined&&(allJobs||env.CLIPZONE_RANKING_RETENTION_ENABLED!=='true'))return {status:'disabled'}
  try{const result=await application(env).maintenance(allJobs?undefined:env.CLIPZONE_RANKING_RETENTION_ENABLED==='true'?'ranking-with-retention':'ranking-only',env.CLIPZONE_RANKING_PILOT!==undefined?{configuration:env.CLIPZONE_RANKING_PILOT,event:_event}:undefined);console.info('clipzone-maintenance',JSON.stringify(result));return result}catch{console.warn('clipzone-maintenance: configuration-unavailable');return {status:'deferred',reason:'configuration-unavailable'}}
 },
}
