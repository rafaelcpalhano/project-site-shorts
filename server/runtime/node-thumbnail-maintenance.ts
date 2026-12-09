import {createRestStore} from '../firestore/rest-store.ts'
import {createServiceKeySigner} from '../auth/service-key.ts'
import {createServiceTokenProvider} from '../auth/service-token.ts'
import {createConfiguredVideoVerifier} from '../videos/configured.ts'
import {createTwitchClipVerifier} from '../videos/twitch.ts'
import {createTikTokBackoff} from '../videos/tiktok-availability.ts'
import {createIgdbCatalog} from '../games/igdb.ts'
import {runThumbnailMaintenance} from '../videos/thumbnail-maintenance.ts'
import {createOutboundBudget} from './outbound-budget.ts'
import {createWorkerFetch} from './worker-fetch.ts'

export interface NodeThumbnailConfiguration {
 serviceEmail:string;servicePrivateKey:string
 twitchClientId:string;twitchClientSecret:string;youtubeApiKey:string
}
/** Local preparation only. No environment/files, scheduler, default fetch or activation. */
export function createNodeThumbnailMaintenance(config:NodeThumbnailConfiguration,ports:{fetcher:typeof fetch;now:()=>Date}){
 try{
  if(typeof ports.fetcher!=='function'||typeof ports.now!=='function'||
   [config.twitchClientId,config.twitchClientSecret,config.youtubeApiKey].some(value=>typeof value!=='string'||!value||value.length>4096||/[\s\p{C}]/u.test(value)))throw Error('invalid')
  const snapshot={...config},fetcher=ports.fetcher,now=ports.now
  const sign=createServiceKeySigner(snapshot.servicePrivateKey)
  const credentials=createServiceTokenProvider({projectId:'clipzone-db02a',clientEmail:snapshot.serviceEmail,sign,now})
  const tiktokBackoff=createTikTokBackoff(()=>now().getTime())
  return async()=>{
   const signal=AbortSignal.timeout(60000),transport=createWorkerFetch(fetcher)
   const budget=createOutboundBudget({maximum:24,cleanupReserve:1,fetcher:(input,init)=>transport(input,{...init,signal:AbortSignal.any([signal,...(init?.signal?[init.signal]:[])])})})
   try{
    const store=createRestStore({projectId:'clipzone-db02a',accessToken:credentials(budget.fetch),fetcher:budget.fetch,cleanupFetcher:budget.cleanupFetch,lazyTransactions:true})
    const catalog=createIgdbCatalog({clientId:snapshot.twitchClientId,clientSecret:snapshot.twitchClientSecret},budget.fetch)
    const twitch=createTwitchClipVerifier({clientId:snapshot.twitchClientId,accessToken:catalog.accessToken,fetcher:budget.fetch})
    const verify=createConfiguredVideoVerifier({twitch,youtubeApiKey:snapshot.youtubeApiKey,fetcher:budget.fetch,tiktokBackoff})
    return {...await runThumbnailMaintenance({store,verify,now}),outbound:budget.usage().dispatched}
   }catch{return {task:'thumbnails',status:'deferred',reason:'service-unavailable',outbound:budget.usage().dispatched}}
  }
 }catch{throw Error('thumbnail-runner-configuration-unavailable')}
}
