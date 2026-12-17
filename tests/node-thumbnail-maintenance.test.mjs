import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,verify} from 'node:crypto'
import {readFileSync,existsSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createNodeThumbnailMaintenance} from '../server/runtime/node-thumbnail-maintenance.ts'
import {validateThumbnailActionsContext,thumbnailExitCode} from '../scripts/run-thumbnail-maintenance.mjs'
import {restFixture} from './helpers/portable-rest-fixture.ts'
import {readThumbnail} from '../server/videos/thumbnail.ts'

const pair=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}})
const initial=Date.parse('2026-12-09T12:00:00Z'),config={serviceEmail:'clipzone-thumbnails@clipzone-db02a.iam.gserviceaccount.com',servicePrivateKey:pair.privateKey,twitchClientId:'fixture-client',twitchClientSecret:'fixture-secret',youtubeApiKey:'fixture-youtube'}
const base={gameId:'game',moderationStatus:'published',title:'Original',channelName:'Original',createdAt:new Date('2026-11-01T00:00:00Z'),likeCount:3,commentCount:2,reviewVersion:7}
const rows=[{...base,platform:'YouTube',platformVideoId:'abcdefghijk',normalizedUrl:'https://www.youtube.com/shorts/abcdefghijk'},{...base,platform:'Twitch',platformVideoId:'ExampleClip',normalizedUrl:'https://clips.twitch.tv/ExampleClip'},{...base,platform:'TikTok',platformVideoId:'123456789',normalizedUrl:'https://www.tiktok.com/@gamer/video/123456789'}]
const approved={GITHUB_ACTIONS:'true',CI:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REPOSITORY:'rafaelcpalhano/project-site-shorts',GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_REF:'rafaelcpalhano/project-site-shorts/.github/workflows/thumbnail-maintenance.yml@refs/heads/main',CLIPZONE_THUMBNAILS_ACTIONS_ENABLED:'true'}
function fixture(selected=rows,mode='ok'){
 let clock=initial;const now=()=>new Date(clock),f=restFixture(new Map(selected.map((row,i)=>['shorts/s00'+i,structuredClone(row)])),now),counts={oauth:0,youtube:0,twitchToken:0,twitch:0,tiktok:0}
 const fetcher=async(input,init)=>{
  const url=new URL(String(input));assert.equal(init.redirect,'manual');assert.ok(init.signal instanceof AbortSignal)
  if(url.origin==='https://oauth2.googleapis.com'){
   counts.oauth++;if(mode==='oauth-fails')throw Error('never-print-fixture-secret')
   const p=new URLSearchParams(init.body).get('assertion').split('.'),claims=JSON.parse(Buffer.from(p[1],'base64url'))
   assert.equal(claims.iss,config.serviceEmail);assert.equal(claims.aud,'https://oauth2.googleapis.com/token');assert.equal(claims.scope,'https://www.googleapis.com/auth/datastore');assert.equal(claims.exp-claims.iat,3600)
   assert.equal(verify('RSA-SHA256',Buffer.from(p[0]+'.'+p[1]),pair.publicKey,Buffer.from(p[2],'base64url')),true)
   return f.fetcher(String(input),init)
  }
  if(url.origin==='https://firestore.googleapis.com'){assert.equal(new Headers(init.headers).get('Authorization'),'Bearer fixture-only');return f.fetcher(String(input),init)}
  if(url.origin==='https://www.googleapis.com'){
   counts.youtube++;assert.equal(url.searchParams.get('key'),'fixture-youtube')
   return Response.json({items:[{id:'abcdefghijk',snippet:{thumbnails:{high:{url:'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg'}}},status:{privacyStatus:'public',uploadStatus:'processed',embeddable:true},contentDetails:{duration:'PT30S'}}]})
  }
  if(url.origin==='https://id.twitch.tv'){counts.twitchToken++;return Response.json({access_token:'fixture-twitch',expires_in:3600})}
  if(url.origin==='https://api.twitch.tv'){counts.twitch++;assert.equal(new Headers(init.headers).get('Client-ID'),'fixture-client');return Response.json({data:[{id:'ExampleClip',duration:30,thumbnail_url:'https://clips-media-assets2.twitch.tv/clip-preview-480x272.jpg'}]})}
  if(url.origin==='https://www.tiktok.com'){
   counts.tiktok++;return mode==='tiktok429'?new Response(null,{status:429,headers:{'Retry-After':'7200'}}):Response.json({type:'video',version:'1.0',provider_name:'TikTok',provider_url:'https://www.tiktok.com',embed_product_id:'123456789',thumbnail_url:'https://p16-sign-va.tiktokcdn.com/fixture.jpeg?x-expires='+Math.floor(clock/1000+3600)})
  }
  assert.fail('unexpected-network-host')
 }
 return {f,counts,now,fetcher,run:createNodeThumbnailMaintenance(config,{now,fetcher}),advance:()=>{clock+=15*60000}}
}

test('executor exige opt-in, main, repositório, workflow e evento manual exatos antes de usar credenciais',()=>{
 assert.doesNotThrow(()=>validateThumbnailActionsContext(approved,['--run-once']))
 for(const key of Object.keys(approved))assert.throws(()=>validateThumbnailActionsContext({...approved,[key]:undefined},['--run-once']))
 for(const [key,value]of [['GITHUB_EVENT_NAME','pull_request'],['GITHUB_EVENT_NAME','schedule'],['GITHUB_REF','refs/heads/other'],['GITHUB_REPOSITORY','fork/project-site-shorts'],['GITHUB_WORKFLOW_REF','other'],['CLIPZONE_THUMBNAILS_ACTIONS_ENABLED','false']])assert.throws(()=>validateThumbnailActionsContext({...approved,[key]:value},['--run-once']))
 for(const args of [[],['apply'],['--run-once','extra']])assert.throws(()=>validateThumbnailActionsContext(approved,args))
 assert.equal(thumbnailExitCode({task:'thumbnails',status:'complete'}),0);assert.equal(thumbnailExitCode({task:'thumbnails',status:'not-due'}),0)
 for(const r of [null,{}, {task:'other',status:'complete'},{task:'thumbnails',status:'deferred'}])assert.equal(thumbnailExitCode(r),1)
})

test('CLI bloqueado não exibe valores recebidos nem erro bruto',()=>{
 const run=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/run-thumbnail-maintenance.mjs',import.meta.url)),'--run-once'],{encoding:'utf8',timeout:10000,env:{...process.env,...approved,GITHUB_EVENT_NAME:'pull_request',CLIPZONE_THUMBNAILS_SERVICE_PRIVATE_KEY:'fixture-key',YOUTUBE_API_KEY:'fixture-api-key'}})
 assert.equal(run.status,1);assert.equal(run.stdout,'');assert.equal(run.stderr.trim(),'thumbnail-runner-unavailable')
})

test('configuração incompleta é rejeitada sem I/O ou detalhe secreto',()=>{
 let io=0;const ports={fetcher:async()=>{io++;throw Error('no')},now:()=>new Date(initial)}
 for(const key of Object.keys(config))assert.throws(()=>createNodeThumbnailMaintenance({...config,[key]:undefined},ports),/^Error: thumbnail-runner-configuration-unavailable$/)
 assert.equal(io,0)
})

test('Node renova YouTube e Twitch e preserva TikTok sem consultar a fonte',async()=>{
 const d=fixture(),before=structuredClone(d.f.docs)
 for(const [path,old]of [...before].filter(([,row])=>row.platform!=='TikTok')){const result=await d.run();assert.equal(result.status,'complete');assert.equal(result.refreshed,1);assert.equal(result.attempted,1);assert.ok(result.examined<=5);assert.ok(result.outbound<=24)
  const {thumbnail,...rest}=d.f.docs.get(path);assert.deepEqual(rest,old);assert.ok(readThumbnail(thumbnail,old.platform,old.platform+':'+old.platformVideoId,d.now().getTime()));d.advance()
 }
 assert.deepEqual(d.f.docs.get('shorts/s002'),before.get('shorts/s002'));assert.equal((await d.run()).attempted,0)
 assert.deepEqual(d.counts,{oauth:1,youtube:1,twitchToken:1,twitch:1,tiktok:0})
 assert.deepEqual([...d.f.docs.keys()].sort(),['maintenanceState/thumbnails',...before.keys()].sort())
})

test('execuções concorrentes e repetidas não duplicam a verificação',async()=>{
 const d=fixture([rows[0]]),results=await Promise.all([d.run(),d.run()])
 assert.equal(results.filter(x=>x.status==='complete').length,1);assert.equal(results.filter(x=>x.status==='not-due').length,1);assert.equal(d.counts.youtube,1)
 assert.equal((await d.run()).status,'not-due');assert.equal(d.counts.youtube,1)
})

test('falha de autenticação é redigida e não modifica os vídeos',async()=>{
 const d=fixture([rows[0]],'oauth-fails'),before=structuredClone(d.f.docs),result=await d.run()
 assert.deepEqual(result,{task:'thumbnails',status:'deferred',reason:'service-unavailable',outbound:1});assert.deepEqual(d.f.docs,before);assert.equal(d.counts.youtube,0)
})

test('páginas só de TikTok avançam o cursor sem consultas ou alterações de vídeos',async()=>{
 const tik={...rows[2],thumbnail:{url:'https://p16-sign-va.tiktokcdn.com/fixture.jpeg',obtainedAt:new Date(0),expiresAt:new Date(1)}}
 const d=fixture([...Array.from({length:6},()=>structuredClone(tik)),rows[0]]),before=structuredClone(d.f.docs)
 const first=await d.run();assert.equal(first.examined,5);assert.equal(first.attempted,0);assert.equal(d.f.docs.get('maintenanceState/thumbnails').after,'s004')
 d.advance();const second=await d.run();assert.equal(second.refreshed,1);assert.equal(d.counts.youtube,1);assert.equal(d.counts.tiktok,0)
 for(const [path,old]of before)if(old.platform==='TikTok')assert.deepEqual(d.f.docs.get(path),old)
})

test('teto diário persistente continua bloqueando após o intervalo de quinze minutos',async()=>{
 const d=fixture([rows[0]]);await d.run();d.f.docs.get('maintenanceState/thumbnails').runs=96;d.advance()
 const result=await d.run();assert.equal(result.status,'not-due');assert.equal(d.counts.youtube,1)
})

test('modelo permanece fora dos workflows, sem schedule, desativado e sem instalação ou deploy',()=>{
 const text=readFileSync(new URL('../docs/miniaturas-github-actions.example.yml',import.meta.url),'utf8')
 assert.ok(existsSync(new URL('../.github/workflows/thumbnail-maintenance.yml',import.meta.url)))
 assert.match(text,/workflow_dispatch:/);assert.match(text,/if: \$\{\{ false &&/);assert.match(text,/CLIPZONE_THUMBNAILS_ACTIONS_ENABLED: 'false'/)
 assert.doesNotMatch(text,/^\s*(schedule|push|pull_request|pull_request_target):/m)
 assert.match(text,/contents: read/);assert.match(text,/cancel-in-progress: false/);assert.match(text,/persist-credentials: false/)
 assert.doesNotMatch(text,/npm (?:ci|install)|wrangler|upload-artifact|id-token:|write-all|secrets: inherit/)
 const refs=[...text.matchAll(/uses: ([^\s]+)@([a-f0-9]+)/g)];assert.equal(refs.length,2);for(const ref of refs)assert.equal(ref[2].length,40)
 assert.match(text,/timeout-minutes: 5/);assert.match(text,/runs-on: ubuntu-24\.04/)
})

 test('workflow permite somente agenda exata ou manual confirmado e credenciais no executor',()=>{
 const text=readFileSync(new URL('../.github/workflows/thumbnail-maintenance.yml',import.meta.url),'utf8')
 assert.match(text,/workflow_dispatch:/);assert.match(text,/confirm_single_run:/);assert.match(text,/default: false/)
 assert.match(text,/inputs\.confirm_single_run == true/);assert.match(text,/github\.repository == 'rafaelcpalhano\/project-site-shorts'/)
 assert.match(text,/github\.ref == 'refs\/heads\/main'/);assert.match(text,/github\.event_name == 'workflow_dispatch'/)
 assert.match(text,/ref: \$\{\{ github\.sha \}\}/)
 assert.match(text,/CLIPZONE_THUMBNAILS_ACTIONS_ENABLED: 'true'/)
 assert.match(text,/TWITCH_CLIENT_ID: \$\{\{ vars\.TWITCH_CLIENT_ID \}\}/)
 assert.match(text,/contents: read/);assert.match(text,/cancel-in-progress: false/);assert.match(text,/persist-credentials: false/)
 assert.match(text,/cron: '8,23,38,53 \* \* \* \*'/);assert.match(text,/CLIPZONE_THUMBNAILS_SCHEDULE_ENABLED: \$\{\{ vars\.CLIPZONE_THUMBNAILS_SCHEDULE_ENABLED \}\}/)
 assert.match(text,/CLIPZONE_THUMBNAILS_SCHEDULE_CRON: \$\{\{ github\.event\.schedule \}\}/)
 assert.match(text,/github\.event_name == 'schedule' && vars\.CLIPZONE_THUMBNAILS_SCHEDULE_ENABLED == 'true' \|\| github\.event_name == 'workflow_dispatch' && inputs\.confirm_single_run == true/)
 assert.doesNotMatch(text,/^\s*(push|pull_request|pull_request_target):/m)
 assert.doesNotMatch(text,/npm (?:ci|install)|wrangler|upload-artifact|id-token:|write-all|secrets: inherit/)
 const refs=[...text.matchAll(/uses: ([^\s]+)@([a-f0-9]+)/g)];assert.equal(refs.length,2);for(const ref of refs)assert.equal(ref[2].length,40)
 assert.equal((text.match(/secrets\./g)||[]).length,3)
 assert.match(text,/timeout-minutes: 5/);assert.match(text,/runs-on: ubuntu-24\.04/);assert.match(text,/node-version: '24'/)
 assert.match(text,/run: node scripts\/run-thumbnail-maintenance\.mjs --run-once/)
 })
