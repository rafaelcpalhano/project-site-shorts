import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createProviderProbe,providerProbeSamples,validateProviderProbeContext} from '../scripts/probe-thumbnail-providers.mjs'
import {parseVideoUrl} from '../src/lib/validation/video-url.ts'
import {validateThumbnailActionsContext} from '../scripts/run-thumbnail-maintenance.mjs'
const config={twitchClientId:'fixture-client',twitchClientSecret:'fixture-secret'},now=()=>new Date('2026-12-11T22:00:00Z')
function fixture(mode='ok'){
 const calls=[]
 const run=createProviderProbe(config,{now,fetcher:async(input,init)=>{
  const url=new URL(input);calls.push(url.origin);assert.equal(init.redirect,'manual');assert.ok(init.signal)
  if(mode==='throw')throw Error('never-print-fixture-secret')
  if(url.origin==='https://id.twitch.tv')return mode==='auth-fails'?new Response(null,{status:401}):Response.json({access_token:'fixture-only',expires_in:3600})
  if(url.origin==='https://api.twitch.tv')return Response.json({data:mode==='missing'?[]:[{id:parseVideoUrl(providerProbeSamples.Twitch).identity.slice(7),duration:30,thumbnail_url:'https://clips-media-assets2.twitch.tv/clip-preview-480x272.jpg'}]})
  if(url.origin==='https://www.tiktok.com')return mode==='429'?new Response(null,{status:429,headers:{'Retry-After':'7200'}}):Response.json({type:'video',version:'1.0',provider_name:'TikTok',provider_url:'https://www.tiktok.com',embed_product_id:mode==='wrong-id'?'1':parseVideoUrl(providerProbeSamples.TikTok).identity.slice(7),thumbnail_url:'https://p16-sign-va.tiktokcdn.com/fixture.jpeg?x-expires='+Math.floor(now().getTime()/1000+3600),title:'never-print-fixture-secret'})
  assert.fail('unexpected host')
 }})
 return {calls,run}
}
test('sonda consulta uma vez Twitch e TikTok, valida miniaturas sem Firestore nem respostas privadas',async()=>{
 const f=fixture();assert.deepEqual(f.calls,[]);const result=await f.run()
 assert.equal(result.status,'complete');assert.equal(result.outbound,3);assert.equal(result.writes,0)
 assert.deepEqual(result.results.map(r=>[r.platform,r.thumbnailValid,r.httpStatus]),[['Twitch',true,200],['TikTok',true,200]])
 assert.equal(result.results[1].lifetimeSeconds,3600);assert.doesNotMatch(JSON.stringify(result),/fixture|thumbnail_url|https:|access_token/)
 await assert.rejects(f.run(),/already-consumed/);assert.equal(f.calls.length,3)
})
test('429 encerra TikTok sem repetição e informa a espera da fonte',async()=>{
 const f=fixture('429'),result=await f.run();assert.equal(result.status,'inconclusive')
 assert.deepEqual(result.results[1],{platform:'TikTok',existence:'unknown',thumbnailValid:false,rateLimited:true,retryAfterSeconds:7200,httpStatus:429});assert.equal(f.calls.length,3)
})
test('ausência, identidade divergente e falhas são inconclusivas sem vazamento ou fallback de rede',async()=>{
 for(const mode of ['auth-fails','missing','wrong-id','throw']){
  const f=fixture(mode),result=await f.run();assert.equal(result.status,'inconclusive');assert.ok(f.calls.length<=3)
  assert.doesNotMatch(JSON.stringify(result),/never-print|fixture-secret|stack|https:/)
 }
})
test('sonda rejeita contexto não autorizado e configuração incompleta antes de usar rede',()=>{
 const env={GITHUB_ACTIONS:'true',CI:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REPOSITORY:'rafaelcpalhano/project-site-shorts',GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_REF:'rafaelcpalhano/project-site-shorts/.github/workflows/thumbnail-provider-probe.yml@refs/heads/main',CLIPZONE_PROVIDER_PROBE_ENABLED:'true'}
 assert.doesNotThrow(()=>validateProviderProbeContext(env,['--probe-once']))
 for(const key of Object.keys(env))assert.throws(()=>validateProviderProbeContext({...env,[key]:undefined},['--probe-once']))
 assert.throws(()=>validateProviderProbeContext({...env,GITHUB_EVENT_NAME:'schedule'},['--probe-once']))
 let io=0;assert.throws(()=>createProviderProbe({...config,twitchClientSecret:''},{now,fetcher:async()=>{io++}}));assert.equal(io,0)
})
test('agenda preparada requer opt-in separado, evento e cron exatos; manual continua compatível',()=>{
 const env={GITHUB_ACTIONS:'true',CI:'true',GITHUB_EVENT_NAME:'schedule',GITHUB_REPOSITORY:'rafaelcpalhano/project-site-shorts',GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_REF:'rafaelcpalhano/project-site-shorts/.github/workflows/thumbnail-maintenance.yml@refs/heads/main',CLIPZONE_THUMBNAILS_ACTIONS_ENABLED:'true',CLIPZONE_THUMBNAILS_SCHEDULE_ENABLED:'true',CLIPZONE_THUMBNAILS_SCHEDULE_CRON:'8,23,38,53 * * * *'}
 assert.doesNotThrow(()=>validateThumbnailActionsContext(env,['--run-once']))
 for(const patch of [{CLIPZONE_THUMBNAILS_SCHEDULE_ENABLED:undefined},{CLIPZONE_THUMBNAILS_SCHEDULE_ENABLED:'false'},{CLIPZONE_THUMBNAILS_SCHEDULE_CRON:'7,22,37,52 * * * *'},{CLIPZONE_THUMBNAILS_SCHEDULE_CRON:'* * * * *'},{GITHUB_EVENT_NAME:'push'},{GITHUB_REF:'refs/heads/other'}])assert.throws(()=>validateThumbnailActionsContext({...env,...patch},['--run-once']))
})
test('sonda continua manual; agenda de manutenção fica separada e modelo em docs desativado',()=>{
 const probe=readFileSync(new URL('../.github/workflows/thumbnail-provider-probe.yml',import.meta.url),'utf8')
 assert.doesNotMatch(probe,/^\s*(schedule|push|pull_request|pull_request_target):|SERVICE_PRIVATE_KEY|YOUTUBE_API_KEY|npm (ci|install)|wrangler|upload-artifact/m)
 assert.match(probe,/default: false/);assert.match(probe,/inputs.confirm_platform_probes == true/);assert.equal((probe.match(/secrets\./g)||[]).length,1)
 assert.match(probe,/ref: \$\{\{ github.sha \}\}/);assert.match(probe,/contents: read/)
 const schedule=readFileSync(new URL('../docs/miniaturas-automaticas.example.yml',import.meta.url),'utf8'),active=readFileSync(new URL('../.github/workflows/thumbnail-maintenance.yml',import.meta.url),'utf8')
 assert.match(schedule,/if: \$\{\{ false &&/);assert.match(schedule,/CLIPZONE_THUMBNAILS_ACTIONS_ENABLED: 'false'/);assert.match(schedule,/CLIPZONE_THUMBNAILS_SCHEDULE_ENABLED: 'false'/)
 assert.match(schedule,/7,22,37,52 \* \* \* \*/);assert.match(active,/^\s*schedule:/m);assert.match(active,/cron: '8,23,38,53 \* \* \* \*'/)
})
