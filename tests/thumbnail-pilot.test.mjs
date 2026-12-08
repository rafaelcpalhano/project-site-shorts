import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import {thumbnailPilotOpen} from '../server/videos/thumbnail-pilot.ts'
import {runThumbnailMaintenance} from '../server/videos/thumbnail-maintenance.ts'
import {restFixture} from './helpers/portable-rest-fixture.ts'
import {createRestStore} from '../server/firestore/rest-store.ts'
const start=Date.parse('2026-12-08T23:59:00.000Z')
const config={id:'a'.repeat(32),startsAt:new Date(start).toISOString(),endsAt:new Date(start+10*60000).toISOString(),maximumStarts:1}
const event=point=>({cron:'* * * * *',scheduledTime:point})
const raw=value=>JSON.stringify(value)

test('pilot permits only the canonical ten-minute window, current minute and a single start',()=>{
 assert.equal(thumbnailPilotOpen(raw(config),event(start),start),true)
 for(const point of [start-1,start+10*60000])assert.equal(thumbnailPilotOpen(raw(config),event(point),point),false)
 assert.equal(thumbnailPilotOpen(raw(config),event(start+1),start),false)
 assert.equal(thumbnailPilotOpen(raw(config),event(start),start+90001),false)
})
test('invalid or expanded pilot configurations fail closed before any transport exists',()=>{
 for(const patch of [{maximumStarts:2},{endsAt:new Date(start+10*60000+1).toISOString()},{endsAt:config.startsAt},{id:'bad'},{extra:true},{startsAt:'2026-12-08'},{startsAt:null}])assert.throws(()=>thumbnailPilotOpen(raw({...config,...patch}),event(start),start),/invalid-pilot/)
 for(const value of [undefined,'{','x'.repeat(513),'null','[]'])assert.throws(()=>thumbnailPilotOpen(value,event(start),start),/invalid-pilot/)
 for(const metadata of [null,{},[],{cron:'*/15 * * * *',scheduledTime:start},{cron:'* * * * *',scheduledTime:NaN}])assert.throws(()=>thumbnailPilotOpen(raw(config),metadata,start),/invalid-pilot/)
})
test('durable interval admits at most one attempt across midnight, duplicate events and application restarts',async()=>{
 let point=start,calls=0
 const now=()=>new Date(point),row={platform:'YouTube',platformVideoId:'abcdefghijk',normalizedUrl:'https://www.youtube.com/shorts/abcdefghijk',gameId:'game',moderationStatus:'published'}
 const fixture=restFixture(new Map([['shorts/s000',row],['shorts/s001',row]]),now)
 for(let minute=0;minute<12;minute++)for(let delivery=0;delivery<2;delivery++){
  point=start+minute*60000
  if(!thumbnailPilotOpen(raw(config),event(point),point))continue
  const store=createRestStore({projectId:'clipzone-db02a',accessToken:async()=>'fixture',lazyTransactions:true,fetcher:fixture.fetcher})
  await runThumbnailMaintenance({store,now,verify:async()=>{calls++;return {existence:'unknown',shortFormat:'unknown',gameMatch:'unknown',moderation:'unavailable',flags:[]}}})
 }
 assert.equal(calls,1);assert.equal(fixture.docs.get('maintenanceState/thumbnails').runs,1)
 assert.equal(fixture.docs.get('maintenanceState/thumbnails').day,'2026-12-08')
 assert.equal(fixture.docs.get('shorts/s000').thumbnail,undefined)
})
test('expired/invalid/unenabled pilot never constructs the application; valid pilot dispatches only thumbnails',async()=>{
 let point=start-1,constructed=0,thumbnails=0,otherJobs=0
 const source=readFileSync(new URL('../server/runtime/cloudflare-main.ts',import.meta.url),'utf8'),exports={}
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText
 vm.runInNewContext(compiled,{exports,require:name=>name.includes('thumbnail-pilot')?{thumbnailPilotOpen}:name.includes('cloudflare-application')?{createCloudflareApplication:()=>{constructed++;return {thumbnailMaintenance:async()=>{thumbnails++;return {task:'thumbnails'}},maintenance:async()=>{otherJobs++}}}}:name.includes('worker-api-headers')?{workerApiHeaders:()=>({})}:{},URL,Request,Response,WeakMap,Set,crypto,Date:{now:()=>point},console:{info(){},warn(){}}})
 const entry=exports.default,env={CLIPZONE_ADMIN_UIDS:'fixture',CLIPZONE_THUMBNAILS_ENABLED:'true',CLIPZONE_THUMBNAILS_PILOT:raw(config)}
 assert.equal((await entry.scheduled(event(start-1),env)).reason,'pilot-outside-window');assert.equal(constructed,0)
 point=start+10*60000;assert.equal((await entry.scheduled(event(point),env)).reason,'pilot-outside-window');assert.equal(constructed,0)
 point=start;env.CLIPZONE_THUMBNAILS_PILOT='bad';assert.equal((await entry.scheduled(event(point),env)).reason,'invalid-pilot');assert.equal(constructed,0)
 env.CLIPZONE_THUMBNAILS_PILOT=raw(config);env.CLIPZONE_THUMBNAILS_ENABLED='false';env.CLIPZONE_JOBS_ENABLED='true';assert.equal((await entry.scheduled(event(point),env)).reason,'thumbnail-pilot-not-enabled');assert.equal(otherJobs,0)
 env.CLIPZONE_THUMBNAILS_ENABLED='true';delete env.CLIPZONE_JOBS_ENABLED
 assert.equal((await entry.scheduled(event(start),env)).task,'thumbnails');assert.equal(thumbnails,1);assert.equal(otherJobs,0)
})
