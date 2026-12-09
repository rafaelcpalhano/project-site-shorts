import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,verify} from 'node:crypto'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import {createCloudflareApplication} from '../server/runtime/cloudflare-application.ts'
import {restFixture} from './helpers/portable-rest-fixture.ts'

const pair=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}})
const initial=Date.parse('2026-12-09T12:00:00Z'),email='clipzone-runtime@clipzone-db02a.iam.gserviceaccount.com'
function fixture(mode,failJwt=false){
 let point=initial,phase='thumbnail',oauth=0,providers=0,jwtRequests=0
 const row={platform:'YouTube',platformVideoId:'abcdefghijk',normalizedUrl:'https://www.youtube.com/shorts/abcdefghijk',gameId:'game',moderationStatus:'published',title:'Fixture',likeCount:3,commentCount:2,createdAt:new Date(initial-86400000)}
 const f=restFixture(new Map([['shorts/s000',row],['games/game',{officialName:'Fixture',status:'active',source:'manual',createdAt:new Date(initial-86400000)}]]),()=>new Date(point))
 const config={origin:'https://www.clipzone.workers.dev',projectId:'clipzone-db02a',authProjectId:'clipzone-db02a',serviceEmail:email,servicePrivateKey:pair.privateKey,visitorSecret:'a'.repeat(64),networkSecret:'b'.repeat(64),authApiKey:'fixture',authAppId:'1:818748049569:web:0123456789abcdef',adminUids:['fixture'],twitchClientId:'fixture',twitchClientSecret:'fixture',youtubeApiKey:'fixture',...(mode?{thumbnailAuth:mode}:{})}
 const app=createCloudflareApplication(config,{assets:async()=>new Response(null,{status:404}),now:()=>new Date(point),fetcher:async(input,init)=>{
  const url=new URL(String(input)),headers=new Headers(init?.headers)
  if(url.origin==='https://oauth2.googleapis.com'){oauth++;assert.ok(mode!=='jwt'||phase==='public','no OAuth fallback from thumbnail JWT');return f.fetcher(input,init)}
  if(url.origin==='https://firestore.googleapis.com'){
   const authorization=headers.get('Authorization');assert.ok(authorization?.startsWith('Bearer '))
   if(mode==='jwt'&&phase==='thumbnail'){
    const parts=authorization.slice(7).split('.');assert.equal(parts.length,3)
    const claims=JSON.parse(Buffer.from(parts[1],'base64url'));assert.equal(claims.aud,'https://firestore.googleapis.com/');assert.equal(claims.iss,email);assert.equal(claims.sub,email)
    assert.equal(claims.exp-claims.iat,3600);assert.equal(verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),pair.publicKey,Buffer.from(parts[2],'base64url')),true)
    jwtRequests++;if(failJwt)return Response.json({error:{status:'UNAUTHENTICATED',message:'private-fixture-details'}},{status:401})
   }else assert.equal(authorization,'Bearer fixture-only')
   return f.fetcher(input,init)
  }
  if(url.origin==='https://www.googleapis.com'){
   providers++;assert.equal(headers.get('Authorization'),null)
   return Response.json({items:[{id:'abcdefghijk',snippet:{title:'Fixture',thumbnails:{high:{url:'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg'}}},status:{privacyStatus:'public',uploadStatus:'processed',embeddable:true},contentDetails:{duration:'PT30S'}}]})
  }
  throw Error('unexpected-network')
 }})
 return {app,f,row,thumbnail:()=>{phase='thumbnail';return app.thumbnailMaintenance()},advance:ms=>{point+=ms},counts:()=>({oauth,providers,jwtRequests}),public:async()=>{
  phase='public'
  const request=(endpoint,cookie)=>{
   const value=new Request(config.origin+endpoint,{method:'POST',headers:{Origin:config.origin,'Content-Type':'application/json','CF-Connecting-IP':'198.51.100.7',...(cookie?{Cookie:cookie}:{})},body:'{}'})
   Object.defineProperty(value,'cf',{value:{colo:'GRU',httpProtocol:'HTTP/2'}});return value
  }
  const session=await app(request('/api/session'));assert.equal(session.status,204)
  const cookie=session.headers.get('set-cookie')?.split(';')[0];assert.ok(cookie)
  return app(request('/api/feed',cookie))
 }}
}

test('default maintenance retains OAuth and seven bounded dispatches',async()=>{
 const d=fixture(),result=await d.app.thumbnailMaintenance()
 assert.equal(result.refreshed,1);assert.equal(result.outbound,7);assert.deepEqual(d.counts(),{oauth:1,providers:1,jwtRequests:0})
})

test('JWT maintenance keeps real signatures, one renewal, six dispatches, lease and primary data',async()=>{
 const d=fixture('jwt'),result=await d.app.thumbnailMaintenance()
 assert.equal(result.refreshed,1);assert.equal(result.attempted,1);assert.equal(result.outbound,6)
 assert.deepEqual(d.counts(),{oauth:0,providers:1,jwtRequests:5})
 const {thumbnail,...remaining}=d.f.docs.get('shorts/s000');assert.ok(thumbnail);assert.deepEqual(remaining,d.row)
 assert.equal(d.f.docs.get('maintenanceState/thumbnails').runs,1)
 const counts=d.counts();assert.equal((await d.app.thumbnailMaintenance()).status,'not-due');assert.equal(d.counts().providers,counts.providers)
})

test('public feed still uses OAuth after JWT thumbnail maintenance',async()=>{
 const d=fixture('jwt');await d.app.thumbnailMaintenance()
 const response=await d.public();assert.equal(response.status,200);assert.equal(d.counts().oauth,1)
})

test('Firestore JWT rejection fails closed without OAuth fallback or metadata writes',async()=>{
 const d=fixture('jwt',true),before=structuredClone([...d.f.docs]),result=await d.app.thumbnailMaintenance()
 assert.equal(result.status,'deferred');assert.equal(JSON.stringify(result).includes('private-fixture-details'),false)
 assert.deepEqual([...d.f.docs],before);assert.deepEqual(d.counts(),{oauth:0,providers:0,jwtRequests:1})
})

test('invalid auth configuration is rejected rather than broadening its meaning',()=>{
 assert.throws(()=>fixture('JWT'),/^Error: worker-configuration-unavailable$/)
})

test('environment JWT mode is opt-in, invalid values disable only maintenance and mode changes invalidate cache',async()=>{
 const source=readFileSync(new URL('../server/runtime/cloudflare-main.ts',import.meta.url),'utf8'),exports={},seen=[]
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText
 vm.runInNewContext(compiled,{exports,require:name=>name.includes('cloudflare-application')?{createCloudflareApplication:config=>{seen.push(config);return Object.assign(async()=>Response.json({ok:true}),{thumbnailMaintenance:async()=>({task:'thumbnails'})})}}:name.includes('worker-api-headers')?{workerApiHeaders:()=>({})}:{},URL,Request,Response,WeakMap,Set,crypto,console:{info(){},warn(){}}})
 const entry=exports.default,env={CLIPZONE_ORIGIN:'https://www.clipzone.workers.dev',CLIPZONE_ADMIN_UIDS:'fixture',CLIPZONE_THUMBNAILS_AUTH:'jwt'}
 assert.equal((await entry.scheduled({},env)).status,'disabled');assert.equal(seen.length,0)
 delete env.CLIPZONE_THUMBNAILS_AUTH;env.CLIPZONE_THUMBNAILS_ENABLED='true'
 await entry.scheduled({},env);assert.equal(seen.at(-1).thumbnailAuth,undefined)
 env.CLIPZONE_THUMBNAILS_AUTH='oauth';await entry.scheduled({},env);assert.equal(seen.length,1)
 env.CLIPZONE_THUMBNAILS_AUTH='jwt';await entry.scheduled({},env);assert.equal(seen.at(-1).thumbnailAuth,'jwt');assert.equal(seen.length,2)
 for(const mode of ['JWT','true','',true]){env.CLIPZONE_THUMBNAILS_AUTH=mode;assert.equal((await entry.scheduled({},env)).reason,'invalid-thumbnail-auth-mode')}
 assert.equal(seen.length,2)
 const response=await entry.fetch(new Request(env.CLIPZONE_ORIGIN+'/api/feed'),env);assert.equal(response.status,200);assert.equal(seen.at(-1).thumbnailAuth,undefined)
})


test('JWT rejection never falls back even when public OAuth is already cached',async()=>{
 const d=fixture('jwt',true);assert.equal((await d.public()).status,200);assert.equal(d.counts().oauth,1)
 const before=structuredClone([...d.f.docs]),result=await d.thumbnail()
 assert.equal(result.status,'deferred');assert.equal(d.counts().oauth,1);assert.equal(d.counts().providers,0)
 assert.deepEqual([...d.f.docs],before)
})
