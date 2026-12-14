import test from 'node:test'
import assert from 'node:assert/strict'
import {validThumbnail} from '../src/lib/validation/thumbnail.ts'
import {createThumbnail,readThumbnail} from '../server/videos/thumbnail.ts'
import {thumbnailNeedsRenewal,refreshThumbnails} from '../server/videos/refresh-thumbnails.ts'
import {publicShort} from '../server/public/read-content.ts'
import {cardArtwork} from '../src/features/shorts/services/card-artwork.ts'
import {createPublicReadClient} from '../src/lib/firebase/public-read-api.ts'
import {createOrderedFeedClient} from '../src/features/shorts/services/ordered-feed-api.ts'
const day=86400000,hour=3600000,start=Date.parse('2026-12-14T12:00:00Z')
const yt='https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',tw='https://clips-media-assets2.twitch.tv/clip-preview-480x272.jpg',tt='https://p16-sign-va.tiktokcdn.com/image.jpeg'
const row=()=>({normalizedUrl:'https://www.youtube.com/shorts/abcdefghijk',platform:'YouTube',platformVideoId:'abcdefghijk',gameId:'game',moderationStatus:'published',title:'Original',channelName:'Canal',createdAt:new Date(start),likeCount:3})
const legacy=()=>({url:yt,obtainedAt:new Date(start),expiresAt:new Date(start+7*day)})

test('YouTube legado continua visível após sete dias sem gravar uma nova data de obtenção',async t=>{
 t.mock.method(Date,'now',()=>start+8*day)
 const data={...row(),thumbnail:legacy()},before=structuredClone(data)
 const projected=publicShort('s1',data,{officialName:'Jogo',source:'manual',imageUrl:'/images/games/test.png'})
 const image=readThumbnail(data.thumbnail,'YouTube','YouTube:abcdefghijk',start+8*day)
 assert.ok(image);assert.deepEqual(validThumbnail(image,'YouTube','YouTube:abcdefghijk',start+8*day),image);assert.equal(image.obtainedAt,start);assert.equal(image.expiresAt,start+28*day)
 assert.deepEqual(projected.thumbnail,image)
 assert.equal(cardArtwork(projected,start+8*day,()=>false).kind,'thumbnail')
 assert.equal(cardArtwork(projected,start+8*day,url=>url===yt).kind,'cover')
 const page={items:[projected],next:null,limited:false,candidatesRead:1,candidatesExamined:1,order:'latest',orderingAt:new Date(start+8*day).toISOString()}
 const fetcher=async path=>path==='/api/session'?new Response(null,{status:204}):Response.json(page)
 assert.deepEqual((await createPublicReadClient(fetcher).listShorts()).items[0].thumbnail,image)
 assert.deepEqual((await createOrderedFeedClient(fetcher)('latest')).items[0].thumbnail,image)
 assert.equal(readThumbnail(data.thumbnail,'YouTube','YouTube:abcdefghijk',start+28*day),undefined)
 assert.deepEqual(data,before)
})

test('novas miniaturas têm prazo por fonte e manutenção renova antes de ocultar',()=>{
 const youtube=createThumbnail(yt,'YouTube','YouTube:abcdefghijk',new Date(start))
 const twitch=createThumbnail(tw,'Twitch','Twitch:ExampleClip',new Date(start))
 assert.equal(youtube.expiresAt.getTime(),start+28*day);assert.equal(twitch.expiresAt.getTime(),start+day)
 assert.equal(thumbnailNeedsRenewal({...row(),thumbnail:youtube},new Date(start+6*day-1)),false)
 assert.equal(thumbnailNeedsRenewal({...row(),thumbnail:youtube},new Date(start+6*day)),true)
 const twitchRow={platform:'Twitch',platformVideoId:'ExampleClip',thumbnail:twitch}
 assert.equal(thumbnailNeedsRenewal(twitchRow,new Date(start+18*hour-1)),false)
 assert.equal(thumbnailNeedsRenewal(twitchRow,new Date(start+18*hour)),true)
 const oldTwitch={url:tw,obtainedAt:new Date(start),expiresAt:new Date(start+7*day)}
 assert.equal(readThumbnail(oldTwitch,'Twitch','Twitch:ExampleClip',start+day),undefined)
 assert.equal(validThumbnail({url:tw,obtainedAt:start,expiresAt:start+2*day},'Twitch','Twitch:ExampleClip',start),undefined)
})

test('prazo explícito curto ou assinado nunca é ampliado; data futura e janela forjada são recusadas',()=>{
 const short={url:yt,obtainedAt:start,expiresAt:start+2*day}
 assert.equal(validThumbnail(short,'YouTube','YouTube:abcdefghijk',start+day).expiresAt,start+2*day)
 assert.equal(validThumbnail(short,'YouTube','YouTube:abcdefghijk',start+2*day),undefined)
 for(const [platform,url,id]of [['YouTube',yt,'abcdefghijk'],['Twitch',tw,'ExampleClip'],['TikTok',tt,'123']]){
  const signed=url+'?x-expires='+Math.floor((start+hour)/1000),image=createThumbnail(signed,platform,platform+':'+id,new Date(start))
  assert.equal(image.expiresAt.getTime(),start+hour)
  const forged={url:signed,obtainedAt:start,expiresAt:start+7*day}
  assert.equal(validThumbnail(forged,platform,platform+':'+id,start+hour),undefined)
 }
 for(const patch of [{obtainedAt:start+2000},{expiresAt:start+28*day+1}])assert.equal(validThumbnail({url:yt,obtainedAt:start,expiresAt:start+28*day,...patch},'YouTube','YouTube:abcdefghijk',start),undefined)
})

test('falha de renovação conserva imagem YouTube dentro da janela e nunca prolonga o limite',async()=>{
 let clock=start+8*day,calls=0,writes=0,data={...row(),thumbnail:legacy()},before=structuredClone(data)
 const store={scanShorts:async()=>[{id:'s1',data:structuredClone(data)}],transact:async work=>work({get:async()=>structuredClone(data),set:(_,next)=>{writes++;data=structuredClone(next)}})}
 const options={store,now:()=>new Date(clock),apply:true,renewEarly:true,verify:async()=>{calls++;throw Error('fixture-unavailable')}}
 const first=await refreshThumbnails(options);assert.equal(first.unavailable,1);assert.equal(first.discarded,0);assert.equal(writes,0);assert.deepEqual(data,before)
 clock=start+28*day;const second=await refreshThumbnails(options);assert.equal(second.discarded,1);assert.equal(data.thumbnail,undefined);assert.equal(calls,2)
 const {thumbnail,...rest}=before;assert.deepEqual(data,rest)
})
