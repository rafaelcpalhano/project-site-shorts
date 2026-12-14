import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import {runThumbnailMaintenance,thumbnailMaintenanceLimits as limits} from '../server/videos/thumbnail-maintenance.ts'
import {thumbnailNeedsRenewal,refreshThumbnails} from '../server/videos/refresh-thumbnails.ts'
import {createThumbnail,readThumbnail} from '../server/videos/thumbnail.ts'
import {publicShort} from '../server/public/read-content.ts'
import {cardArtwork} from '../src/features/shorts/services/card-artwork.ts'
import {restFixture} from './helpers/portable-rest-fixture.ts'
import {createRestStore} from '../server/firestore/rest-store.ts'
import {createCloudflareApplication} from '../server/runtime/cloudflare-application.ts'

const yt='https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',tt='https://p16-sign-va.tiktokcdn.com/image.jpeg'
const evidence={existence:'confirmed',shortFormat:'confirmed',gameMatch:'unknown',moderation:'unavailable',flags:[],thumbnailUrl:yt}
const row=()=>({normalizedUrl:'https://www.youtube.com/shorts/abcdefghijk',platform:'YouTube',platformVideoId:'abcdefghijk',gameId:'game',moderationStatus:'published',title:'Original',channelName:'Canal',createdAt:new Date('2026-11-01T00:00:00Z'),likeCount:3,commentCount:2,reviewVersion:7})
function memory(count=1){
 let clock=Date.parse('2026-12-08T12:00:00Z'),calls=0,tail=Promise.resolve()
 const docs=new Map(Array.from({length:count},(_,i)=>['shorts/s'+String(i).padStart(3,'0'),row()]))
 const store={scanShorts:async(after,maximum=30)=>[...docs].filter(([p])=>p.startsWith('shorts/')&&(!after||p.slice(7)>after)).sort(([a],[b])=>a<b?-1:a>b?1:0).slice(0,maximum).map(([p,data])=>({id:p.slice(7),data:structuredClone(data)})),transact(work){
  const result=tail.then(async()=>{const writes=[];const value=await work({get:async p=>{assert.equal(writes.length,0);return structuredClone(docs.get(p)??null)},set:(p,d)=>writes.push([p,structuredClone(d)])});for(const[p,d]of writes)docs.set(p,d);return value});tail=result.catch(()=>{});return result
 }}
 store.scanThumbnailCandidates=after=>store.scanShorts(after,5)
 return {docs,store,now:()=>new Date(clock),advance:ms=>{clock+=ms},verify:async()=>{calls++;return evidence},calls:()=>calls}
}
const run=d=>runThumbnailMaintenance(d)
test('renewal restores expired image through public projection and card without editing content',async()=>{
 const d=memory(),original=d.docs.get('shorts/s000')
 original.thumbnail=createThumbnail(yt,'YouTube','YouTube:abcdefghijk',new Date(d.now()-29*86400000))
 const before=structuredClone(original),game={officialName:'Jogo',source:'manual',imageUrl:'/images/games/test.png'}
 assert.equal(cardArtwork(publicShort('s000',before,game),d.now().getTime(),()=>false).kind,'cover')
 const result=await run(d);assert.equal(result.refreshed,1);assert.equal(result.attempted,1)
 const current=d.docs.get('shorts/s000'),{thumbnail:ignored,...oldRest}=before,{thumbnail,...newRest}=current
 assert.deepEqual(newRest,oldRest);assert.ok(readThumbnail(thumbnail,'YouTube','YouTube:abcdefghijk',d.now().getTime()))
 assert.equal(cardArtwork(publicShort('s000',current,game),d.now().getTime(),()=>false).kind,'thumbnail')
 assert.deepEqual([...d.docs.keys()].sort(),['maintenanceState/thumbnails','shorts/s000'])
})
test('one candidate per run; bounded scan and durable cursor do not skip eligible videos',async()=>{
 const d=memory(7)
 for(let i=0;i<7;i++){const result=await run(d);assert.equal(result.refreshed,1);assert.ok(result.examined<=5);assert.equal(d.calls(),i+1);d.advance(limits.intervalMs)}
 for(let i=0;i<7;i++)assert.ok(d.docs.get('shorts/s'+String(i).padStart(3,'0')).thumbnail)
 assert.equal(d.docs.get('maintenanceState/thumbnails').after,null)
})
test('fresh images avoid provider and short writes; renewal after six days precedes the YouTube display limit',async()=>{
 const d=memory(),data=d.docs.get('shorts/s000');data.thumbnail=createThumbnail(yt,'YouTube','YouTube:abcdefghijk',d.now())
 const before=structuredClone(data);assert.equal((await run(d)).attempted,0);assert.deepEqual(data,before)
 d.advance(6*86400000);assert.equal(thumbnailNeedsRenewal(data,d.now()),true);assert.equal((await run(d)).refreshed,1)
})
test('signed TikTok lifetime determines renewal horizon and expired replacement is refused',async()=>{
 const d=memory(),data=d.docs.get('shorts/s000')
 Object.assign(data,{platform:'TikTok',platformVideoId:'123456789',normalizedUrl:'https://www.tiktok.com/@gamer/video/123456789'})
 const signed=tt+'?x-expires='+Math.floor((d.now().getTime()+3600000)/1000)
 data.thumbnail=createThumbnail(signed,'TikTok','TikTok:123456789',d.now())
 assert.equal(thumbnailNeedsRenewal(data,d.now()),false);d.advance(45*60000);assert.equal(thumbnailNeedsRenewal(data,d.now()),true)
 const before=structuredClone(data.thumbnail);d.verify=async()=>({...evidence,thumbnailUrl:tt+'?x-expires=1'})
 assert.equal((await run(d)).unavailable,1);assert.deepEqual(data.thumbnail,before)
})
test('temporary provider failure preserves still-valid image and backs off this video six hours',async()=>{
 const d=memory(),data=d.docs.get('shorts/s000');data.thumbnail=createThumbnail(yt,'YouTube','YouTube:abcdefghijk',new Date(d.now()-6*86400000))
 const before=structuredClone(data);d.verify=async()=>{throw Error('private-provider-details')}
 assert.equal((await run(d)).unavailable,1);assert.deepEqual(d.docs.get('shorts/s000'),before)
 d.advance(limits.intervalMs);assert.equal((await run(d)).attempted,0)
 d.advance(limits.cooldownMs);d.verify=async()=>evidence;assert.equal((await run(d)).refreshed,1)
})
test('TikTok429 honors longer Retry-After across invocations and other videos',async()=>{
 const d=memory(2)
 for(const data of d.docs.values())Object.assign(data,{platform:'TikTok',platformVideoId:'123456789',normalizedUrl:'https://www.tiktok.com/@gamer/video/123456789'})
 let calls=0;d.verify=async()=>{calls++;return {...evidence,existence:'unknown',unavailableReason:'provider-rate-limited',retryAfterSeconds:7200}}
 assert.equal((await run(d)).unavailable,1);d.advance(limits.intervalMs);assert.equal((await run(d)).attempted,0);assert.equal(calls,1)
 assert.equal(d.docs.get('maintenanceState/thumbnails').tiktokRetryAt.getTime(),Date.parse('2026-12-08T14:00:00Z'))
})
test('concurrent invocations claim a single lease and repeated delivery does not repeat verification',async()=>{
 const d=memory(),results=await Promise.all([run(d),run(d),run(d)])
 assert.equal(d.calls(),1);assert.equal(results.filter(r=>r.status==='not-due').length,2)
 assert.equal((await run(d)).status,'not-due')
})
test('removed video, changed identity or replaced thumbnail cannot be overwritten by stale verification',async()=>{
 for(const mutate of [data=>data.moderationStatus='removed',data=>data.platformVideoId='different',data=>data.thumbnail=createThumbnail(yt,'YouTube','YouTube:abcdefghijk',new Date('2026-12-08T12:00:00Z')) ]){
  const d=memory();d.verify=async()=>{mutate(d.docs.get('shorts/s000'));return evidence}
  assert.equal((await run(d)).conflicts,1)
 }
})
test('lease expiry during provider wait refuses the image write',async()=>{
 const d=memory();d.verify=async()=>{d.advance(limits.leaseMs);return evidence}
 await assert.rejects(run(d),/lost-lease/);assert.equal(d.docs.get('shorts/s000').thumbnail,undefined)
})
test('transport loss after claim leaves cooldown intact and does not retry',async()=>{
 const d=memory();d.store.scanShorts=async()=>{throw Error('network')}
 await assert.rejects(run(d),/network/);assert.equal((await run(d)).status,'not-due');assert.equal(d.calls(),0)
})
test('invalid state fails closed; future day and exhausted daily admission cannot reset budget',async()=>{
 const d=memory();await run(d);const state=d.docs.get('maintenanceState/thumbnails')
 d.advance(limits.intervalMs);state.runs=96;assert.equal((await run(d)).status,'not-due')
 state.day='2026-12-09';assert.equal((await run(d)).status,'not-due')
 state.runs=NaN;await assert.rejects(run(d),/invalid-state/)
})
test('sixth row, unsorted or duplicate cursor is refused without provider calls',async()=>{
 for(const ids of [['a','b','c','d','e','f'],['b','a'],['a','a']]){
  const d=memory();d.store.scanShorts=async()=>ids.map(id=>({id,data:row()}))
  await assert.rejects(run(d),/invalid-page/);assert.equal(d.calls(),0)
 }
})
test('manual maintenance remains inspect-only by default and accepts proactive opt-in only',async()=>{
 const d=memory();assert.equal((await refreshThumbnails(d)).eligible,1);assert.equal(d.calls(),0)
 assert.equal((await refreshThumbnails({...d,apply:true})).refreshed,1)
})
test('thumbnail query projects six fields and five candidates without changing legacy scan',async()=>{
 const d=memory(8),fixture=restFixture(d.docs,d.now),queries=[]
 const store=createRestStore({projectId:'clipzone-db02a',accessToken:async()=>'fixture',lazyTransactions:true,fetcher:async(input,init)=>{queries.push(JSON.parse(init.body));return fixture.fetcher(input,init)}})
 assert.equal((await store.scanThumbnailCandidates()).length,5);assert.equal(queries[0].structuredQuery.limit,5)
 assert.deepEqual(queries[0].structuredQuery.select.fields.map(row=>row.fieldPath),['normalizedUrl','platform','platformVideoId','gameId','moderationStatus','thumbnail'])
 await store.scanShorts();assert.equal(queries[1].structuredQuery.limit,30)
 for(const after of ['', 'bad/path', 'x'.repeat(129)])await assert.rejects(store.scanThumbnailCandidates(after))
 assert.equal(queries.length,2)
})
test('Cloudflare composition uses real REST protocols and verifier but fixtures intercept all transport',async()=>{
 const d=memory(),fixture=restFixture(d.docs,d.now);let providerCalls=0
 const key=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}}).privateKey
 const config={origin:'https://www.clipzone.workers.dev',projectId:'clipzone-db02a',authProjectId:'clipzone-db02a',authAppId:'1:818748049569:web:0123456789abcdef',authApiKey:'fixture',adminUids:['fixture'],serviceEmail:'clipzone-runtime@clipzone-db02a.iam.gserviceaccount.com',servicePrivateKey:key,visitorSecret:'a'.repeat(64),networkSecret:'b'.repeat(64),youtubeApiKey:'fixture',twitchClientId:'fixture',twitchClientSecret:'fixture'}
 const app=createCloudflareApplication(config,{now:d.now,assets:async()=>new Response('fixture'),fetcher:async(input,init)=>{
  if(new URL(String(input)).origin==='https://www.googleapis.com'){providerCalls++;return Response.json({items:[{id:'abcdefghijk',snippet:{title:'Fixture',thumbnails:{high:{url:yt}}},status:{privacyStatus:'public',uploadStatus:'processed',embeddable:true},contentDetails:{duration:'PT30S'}}]})}
  return fixture.fetcher(input,init)
 }})
 const result=await app.thumbnailMaintenance();assert.equal(result.refreshed,1);assert.equal(providerCalls,1);assert.ok(result.outbound<=24)
 assert.ok(fixture.docs.get('shorts/s000').thumbnail);assert.equal((await app.thumbnailMaintenance()).status,'not-due');assert.equal(providerCalls,1)
 const before=row(),{thumbnail:ignored,...current}=fixture.docs.get('shorts/s000');assert.deepEqual(current,before)
 assert.ok([...fixture.docs.keys()].every(p=>p.startsWith('shorts/')||p==='maintenanceState/thumbnails'))
})
test('scheduled thumbnail mode is explicit, independent and rejects broad-job or ranking overlap',async()=>{
 const source=readFileSync(new URL('../server/runtime/cloudflare-main.ts',import.meta.url),'utf8'),exports={};let thumbnailCalls=0,otherCalls=0
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText
 vm.runInNewContext(compiled,{exports,require:name=>name.includes('cloudflare-application')?{createCloudflareApplication:()=>({thumbnailMaintenance:async()=>{thumbnailCalls++;return {task:'thumbnails'}},maintenance:async()=>{otherCalls++}})}:name.includes('worker-api-headers')?{workerApiHeaders:()=>({})}:{},URL,Request,Response,WeakMap,Set,crypto,console:{info(){},warn(){}}})
 const entry=exports.default,env={CLIPZONE_ADMIN_UIDS:'fixture'}
 for(const value of [undefined,'false','TRUE','1']){env.CLIPZONE_THUMBNAILS_ENABLED=value;assert.equal((await entry.scheduled({},env)).status,'disabled')}
 env.CLIPZONE_THUMBNAILS_ENABLED='true';assert.equal((await entry.scheduled({},env)).task,'thumbnails');assert.equal(thumbnailCalls,1);assert.equal(otherCalls,0)
 for(const key of ['CLIPZONE_JOBS_ENABLED','CLIPZONE_RANKING_ENABLED','CLIPZONE_RANKING_PILOT']){env[key]='true';assert.equal((await entry.scheduled({},env)).reason,'conflicting-maintenance-mode');delete env[key]}
 assert.equal(thumbnailCalls,1);assert.equal(otherCalls,0)
})


test('failed renewal discards only expired thumbnail and persists the bounded failure cooldown',async()=>{
 const d=memory(),data=d.docs.get('shorts/s000')
 data.thumbnail=createThumbnail(yt,'YouTube','YouTube:abcdefghijk',new Date(d.now()-29*86400000))
 const {thumbnail:ignored,...before}=structuredClone(data)
 d.verify=async()=>({...evidence,thumbnailUrl:'https://evil.test/image.jpg'})
 const result=await run(d);assert.equal(result.unavailable,1)
 assert.deepEqual(d.docs.get('shorts/s000'),before)
 assert.equal(d.docs.get('maintenanceState/thumbnails').cooldowns[0].id,'s000')
 d.advance(limits.intervalMs);assert.equal((await run(d)).attempted,0)
})


test('Firestore map key order does not cause a false concurrent-thumbnail conflict',async()=>{
 const d=memory(),data=d.docs.get('shorts/s000')
 data.thumbnail=createThumbnail(yt,'YouTube','YouTube:abcdefghijk',new Date(d.now()-6*86400000))
 d.verify=async()=>{const old=d.docs.get('shorts/s000').thumbnail;d.docs.get('shorts/s000').thumbnail={expiresAt:old.expiresAt,obtainedAt:old.obtainedAt,url:old.url};return evidence}
 assert.equal((await run(d)).refreshed,1)
})


test('REST transaction abort followed by concurrent removal releases only the committed lease',async()=>{
 const d=memory(),fixture=restFixture(d.docs,d.now);let collided=false
 const store=createRestStore({projectId:'clipzone-db02a',accessToken:async()=>'fixture',lazyTransactions:true,fetcher:async(input,init)=>{
  const body=JSON.parse(init.body)
  if(!collided&&String(input).endsWith(':commit')&&body.writes.some(write=>write.update?.name.endsWith('/shorts/s000'))){collided=true;fixture.docs.get('shorts/s000').moderationStatus='removed'}
  return fixture.fetcher(input,init)
 }})
 const result=await runThumbnailMaintenance({store,now:d.now,verify:d.verify})
 assert.equal(collided,true);assert.equal(result.conflicts,1);assert.equal(d.calls(),1)
 assert.equal(fixture.docs.get('shorts/s000').moderationStatus,'removed');assert.equal(fixture.docs.get('shorts/s000').thumbnail,undefined)
 assert.equal(fixture.docs.get('maintenanceState/thumbnails').leaseUntil.getTime(),d.now().getTime())
})
