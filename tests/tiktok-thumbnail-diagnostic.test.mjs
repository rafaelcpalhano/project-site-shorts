import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createProviderProbe,providerProbeSamples,validateProviderProbeContext} from '../scripts/probe-thumbnail-providers.mjs'
const point=new Date('2026-12-11T23:54:00Z'),seconds=point.getTime()/1000
function fixture(image,mode='ok'){
 let calls=0,reads=0
 const run=createProviderProbe(undefined,{mode:'tiktok-diagnostic',now:()=>point,fetcher:async(input,init)=>{
  calls++;assert.equal(calls,1);const url=new URL(input)
  assert.equal(url.origin,'https://www.tiktok.com');assert.equal(url.pathname,'/oembed');assert.equal(url.searchParams.get('url'),providerProbeSamples.TikTok)
  assert.equal(init.redirect,'manual');assert.ok(init.signal)
  if(mode==='transport')throw Error('never-print-transport-fixture')
  if(mode==='429')return new Response(null,{status:429,headers:{'Retry-After':'7200'}})
  if(mode==='503')return new Response(null,{status:503})
  if(mode==='json')return new Response('not-json')
  const response=Response.json({type:'video',version:'1.0',provider_name:'TikTok',provider_url:'https://www.tiktok.com',embed_product_id:mode==='identity'?'1':'7701828211558108434',thumbnail_url:image,title:'do-not-print-title',author_name:'do-not-print-author'})
  const read=response.json.bind(response);response.json=async()=>{reads++;return read()}
  return response
 }})
 return {run,calls:()=>calls,reads:()=>reads}
}
test('diagnóstico diferencia ausência, URL recusada e assinatura inválida/expirada em uma única leitura',async()=>{
 const cases=[[undefined,'thumbnail-missing'],[null,'thumbnail-missing'],['','thumbnail-missing'],[42,'url-rejected'],['https://example.com/private-fixture?signature=do-not-print','url-rejected'],['https://p16-sign-va.tiktokcdn.com/fixture.jpeg?x-expires=bad','expiry-invalid'],['https://p16-sign-va.tiktokcdn.com/fixture.jpeg?x-expires='+seconds,'expiry-expired']]
 for(const [image,reason]of cases){const f=fixture(image),r=await f.run();assert.equal(r.status,'inconclusive');assert.equal(r.outbound,1);assert.equal(r.writes,0);assert.equal(r.results.length,1);assert.equal(r.results[0].existence,'confirmed');assert.equal(r.results[0].diagnosticReason,reason);assert.equal(f.calls(),1);assert.equal(f.reads(),1);assert.doesNotMatch(JSON.stringify(r),/https:|fixture|do-not-print|author|signature/)}
})
test('diagnóstico válido respeita expiração assinada sem ampliar a política existente',async()=>{
 const f=fixture('https://p16-sign-va.tiktokcdn.com/fixture.jpeg?x-expires='+(seconds+3600)),r=await f.run()
 assert.equal(r.status,'complete');assert.equal(r.results[0].diagnosticReason,'thumbnail-valid');assert.equal(r.results[0].lifetimeSeconds,3600);assert.equal(f.reads(),1)
 await assert.rejects(f.run(),/already-consumed/);assert.equal(f.calls(),1)
})
test('429, falha HTTP, JSON e transporte encerram sem retry ou detalhes brutos',async()=>{
 for(const [mode,reason]of [['429','rate-limited'],['503','http-unavailable'],['json','response-unreadable'],['transport','transport-unavailable']]){
  const f=fixture(undefined,mode),r=await f.run();assert.equal(r.status,'inconclusive');assert.equal(r.results[0].diagnosticReason,reason);assert.equal(f.calls(),1);assert.doesNotMatch(JSON.stringify(r),/never-print|stack|https:/)
  if(mode==='429')assert.equal(r.results[0].retryAfterSeconds,7200)
 }
})
test('modo TikTok não exige nem acessa credenciais Twitch; modos desconhecidos falham antes da rede',()=>{
 let reads=0,io=0;const config={get twitchClientId(){reads++;throw Error('never-read')},get twitchClientSecret(){reads++;throw Error('never-read')}}
 assert.equal(typeof createProviderProbe(config,{mode:'tiktok-diagnostic',now:()=>point,fetcher:async()=>{io++}}),'function');assert.equal(reads,0);assert.equal(io,0)
 assert.throws(()=>createProviderProbe(config,{mode:'other',now:()=>point,fetcher:async()=>{io++}}));assert.equal(reads,0);assert.equal(io,0)
})
test('CLI rejeita modo inválido antes de credenciais, e não mostra variáveis recebidas',()=>{
 const env={GITHUB_ACTIONS:'true',CI:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REPOSITORY:'rafaelcpalhano/project-site-shorts',GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_REF:'rafaelcpalhano/project-site-shorts/.github/workflows/thumbnail-provider-probe.yml@refs/heads/main',CLIPZONE_PROVIDER_PROBE_ENABLED:'true',CLIPZONE_PROVIDER_PROBE_MODE:'tiktok-diagnostic'}
 assert.doesNotThrow(()=>validateProviderProbeContext(env,['--probe-once']))
 assert.throws(()=>validateProviderProbeContext({...env,CLIPZONE_PROVIDER_PROBE_MODE:'other'},['--probe-once']))
 const result=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/probe-thumbnail-providers.mjs',import.meta.url)),'--probe-once'],{encoding:'utf8',timeout:10000,env:{...process.env,...env,CLIPZONE_PROVIDER_PROBE_MODE:'other',TWITCH_CLIENT_SECRET:'fixture-secret'}})
 assert.equal(result.status,1);assert.equal(result.stdout,'');assert.equal(result.stderr.trim(),'provider-probe-unavailable')
})
test('workflow mantém modo manual e só encaminha segredo Twitch ao modo das duas plataformas',()=>{
 const text=readFileSync(new URL('../.github/workflows/thumbnail-provider-probe.yml',import.meta.url),'utf8')
 assert.match(text,/default: both/);assert.match(text,/- tiktok-diagnostic/);assert.match(text,/CLIPZONE_PROVIDER_PROBE_MODE: \$\{\{ inputs.probe_mode \}\}/)
 assert.match(text,/TWITCH_CLIENT_SECRET: \$\{\{ inputs.probe_mode == 'both' && secrets.TWITCH_CLIENT_SECRET \|\| '' \}\}/)
 assert.doesNotMatch(text,/^\s*(schedule|push|pull_request|pull_request_target):|SERVICE_PRIVATE_KEY|YOUTUBE_API_KEY/m)
})

test('metadados de outro vídeo não recebem diagnóstico de miniatura válida',async()=>{
 const f=fixture('https://p16-sign-va.tiktokcdn.com/fixture.jpeg?x-expires='+(seconds+3600),'identity'),r=await f.run()
 assert.equal(r.status,'inconclusive');assert.equal(r.results[0].existence,'unknown');assert.equal(r.results[0].thumbnailValid,false);assert.equal(r.results[0].diagnosticReason,'provider-unconfirmed');assert.equal(f.calls(),1)
})
