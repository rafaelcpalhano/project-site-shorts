import {createRestStore} from '../firestore/rest-store.ts'
import {createServiceKeySigner} from '../auth/service-key.ts'
import {createServiceTokenProvider} from '../auth/service-token.ts'
import {createMetadataVerifier} from '../videos/verify.ts'
import {createYouTubeVerifier} from '../videos/youtube.ts'
import {createTwitchClipVerifier} from '../videos/twitch.ts'
import {createIgdbCatalog} from '../games/igdb.ts'
import {runThumbnailMaintenance} from '../videos/thumbnail-maintenance.ts'
import {createOutboundBudget} from './outbound-budget.ts'
import {createWorkerFetch} from './worker-fetch.ts'

export interface NodeThumbnailConfiguration {
 serviceEmail:string;servicePrivateKey:string
 twitchClientId:string;twitchClientSecret:string;youtubeApiKey:string
}
/** Dedicated YouTube/Twitch runner. No environment/files, scheduler or default fetch. */
export function createNodeThumbnailMaintenance(config:NodeThumbnailConfiguration,ports:{fetcher:typeof fetch;now:()=>Date}){
 try{
  if(typeof ports.fetcher!=='function'||typeof ports.now!=='function'||
   [config.twitchClientId,config.twitchClientSecret,config.youtubeApiKey].some(value=>typeof value!=='string'||!value||value.length>4096||/[\s\p{C}]/u.test(value)))throw Error('invalid')
  const snapshot={...config},fetcher=ports.fetcher,now=ports.now
  const sign=createServiceKeySigner(snapshot.servicePrivateKey)
  const credentials=createServiceTokenProvider({projectId:'clipzone-db02a',clientEmail:snapshot.serviceEmail,sign,now})
  return async()=>{
   const signal=AbortSignal.timeout(60000),transport=createWorkerFetch(fetcher)
   const budget=createOutboundBudget({maximum:24,cleanupReserve:1,fetcher:(input,init)=>transport(input,{...init,signal:AbortSignal.any([signal,...(init?.signal?[init.signal]:[])])})})
   try{
    const store=createRestStore({projectId:'clipzone-db02a',accessToken:credentials(budget.fetch),fetcher:budget.fetch,cleanupFetcher:budget.cleanupFetch,lazyTransactions:true})
    const catalog=createIgdbCatalog({clientId:snapshot.twitchClientId,clientSecret:snapshot.twitchClientSecret},budget.fetch)
    const twitch=createTwitchClipVerifier({clientId:snapshot.twitchClientId,accessToken:catalog.accessToken,fetcher:budget.fetch})
    const verify=createMetadataVerifier({Twitch:twitch,YouTube:createYouTubeVerifier({apiKey:snapshot.youtubeApiKey,fetcher:budget.fetch})})
    return {...await runThumbnailMaintenance({store,verify,now,platforms:['YouTube','Twitch']}),outbound:budget.usage().dispatched}
   }catch{return {task:'thumbnails',status:'deferred',reason:'service-unavailable',outbound:budget.usage().dispatched}}
  }
 }catch{throw Error('thumbnail-runner-configuration-unavailable')}
}
