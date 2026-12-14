import type {AtomicStore,RecordData} from '../firestore/atomic-store.ts'
import type {SubmissionDependencies} from '../submissions/submit-short.ts'
import type {VideoEvidence} from '../submissions/decision.ts'
import {refreshThumbnails,thumbnailNeedsRenewal} from './refresh-thumbnails.ts'

export const thumbnailMaintenanceLimits={intervalMs:15*60000,leaseMs:2*60000,maximumRunsPerDay:96,scanLimit:5,cooldownMs:6*3600000,maximumCooldowns:30} as const
const statePath='maintenanceState/thumbnails'
interface Cooldown {id:string;until:Date}
interface State extends RecordData {version:1;day:string;runs:number;after:string|null;lease:string;leaseUntil:Date;nextRunAt:Date;tiktokRetryAt:Date;cooldowns:Cooldown[]}
const id=(value:unknown):value is string=>typeof value==='string'&&/^[-_a-zA-Z0-9]{1,128}$/.test(value)
const date=(value:unknown):value is Date=>value instanceof Date&&Number.isSafeInteger(value.getTime())&&value.getTime()>=0
function readState(value:RecordData|null):State|null{
 if(value===null)return null
 if(value.version!==1||typeof value.day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value.day)||!Number.isSafeInteger(value.runs)||Number(value.runs)<1||Number(value.runs)>96||value.after!==null&&!id(value.after)||typeof value.lease!=='string'||!/^[a-f0-9-]{36}$/.test(value.lease)||!date(value.leaseUntil)||!date(value.nextRunAt)||!date(value.tiktokRetryAt)||!Array.isArray(value.cooldowns)||value.cooldowns.length>30||value.cooldowns.some(row=>!row||!id(row.id)||!date(row.until))||new Set(value.cooldowns.map(row=>row.id)).size!==value.cooldowns.length)throw Error('thumbnail-maintenance-invalid-state')
 return value as State
}
/** Dedicated, opt-in schedule composition. One provider verification at most.
 * No public HTTP route, no ranking/retention, no image fetching or downloaded media.
 */
export async function runThumbnailMaintenance(options:{store:AtomicStore;verify:SubmissionDependencies['verify'];now:()=>Date;platforms?:readonly ('YouTube'|'Twitch')[]}){
 const {store,verify,now}=options,limits=thumbnailMaintenanceLimits
 if(!store.scanThumbnailCandidates)throw Error('thumbnail-maintenance-unavailable')
 const started=now();if(!date(started))throw Error('thumbnail-maintenance-invalid-clock')
 const day=started.toISOString().slice(0,10),lease=crypto.randomUUID()
 const claim=await store.transact(async tx=>{
  const state=readState(await tx.get(statePath))
  if(state&&(state.day>day||state.leaseUntil>started||state.nextRunAt>started||state.day===day&&state.runs>=limits.maximumRunsPerDay))return null
  const next:State={version:1,day,runs:state?.day===day?state.runs+1:1,after:state?.after??null,lease,leaseUntil:new Date(started.getTime()+limits.leaseMs),nextRunAt:new Date(started.getTime()+limits.intervalMs),tiktokRetryAt:state?.tiktokRetryAt??new Date(0),cooldowns:(state?.cooldowns??[]).filter(row=>row.until>started)}
  tx.set(statePath,next);return next
 })
 if(!claim)return {task:'thumbnails',status:'not-due',examined:0,attempted:0,refreshed:0,unavailable:0,conflicts:0}
 // Failure after claiming keeps the lease and interval; never retries in this invocation.
 const rows=await store.scanThumbnailCandidates(claim.after??undefined)
 if(rows.length>limits.scanLimit||rows.some((row,index)=>!id(row.id)||row.id<=(index?rows[index-1].id:claim.after??'')))throw Error('thumbnail-maintenance-invalid-page')
 let after:string|null=rows.length===limits.scanLimit?rows.at(-1)!.id:null,attempted=0,refreshed=0,unavailable=0,conflicts=0
 const cooldowns=[...claim.cooldowns];let tiktokRetryAt=claim.tiktokRetryAt,checkpointed=false
 const checkpoint=async(tx:Parameters<Parameters<AtomicStore['transact']>[0]>[0])=>{
  const state=readState(await tx.get(statePath)),point=now()
  if(!state||state.lease!==lease||!date(point)||point<started||point>=state.leaseUntil)throw Error('thumbnail-maintenance-lost-lease')
  return {...state,after,leaseUntil:point,tiktokRetryAt,cooldowns:cooldowns.slice(-limits.maximumCooldowns)}
 }
 for(let index=0;index<rows.length;index++){
  const row=rows[index],data=row.data,point=now()
  if(!date(point)||point<started||point.getTime()-started.getTime()>=limits.leaseMs)throw Error('thumbnail-maintenance-expired')
  // Node automation restricts sources before provider calls or thumbnail writes.
  if((options.platforms&&!options.platforms.includes(data.platform as 'YouTube'|'Twitch'))||data.moderationStatus!=='published'||cooldowns.some(item=>item.id===row.id&&item.until>point)||data.platform==='TikTok'&&tiktokRetryAt>point||!thumbnailNeedsRenewal(data,point))continue
  after=index<rows.length-1||rows.length===limits.scanLimit?row.id:null
  let evidence:VideoEvidence|undefined
  const result=await refreshThumbnails({store:{...store,scanShorts:async()=>[row]},now,apply:true,renewEarly:true,canCommit:()=>now().getTime()<claim.leaseUntil.getTime(),transact:async work=>{
   const committed=await store.transact(async tx=>{
   // Production REST reads control + video together in the same transaction.
   // The fallback preserves compatible stores without a batch-read port.
   let view=tx
   if(tx.getMany){
    const paths=[statePath,'shorts/'+row.id],records=await tx.getMany(paths)
    if(records.length!==2)throw Error('thumbnail-maintenance-incomplete-read')
    view={...tx,get:async path=>{const index=paths.indexOf(path);if(index<0)throw Error('thumbnail-maintenance-unexpected-read');return records[index]}}
   }
   const state=await checkpoint(view),result=await work(view)
   if(result==='refreshed')tx.set(statePath,state)
   return {result,checkpointed:result==='refreshed'}
   })
   checkpointed=committed.checkpointed;return committed.result
  },verify:async input=>{
   attempted++;evidence=await verify(input);return evidence
  }})
  refreshed=result.refreshed;unavailable=result.unavailable;conflicts=result.conflicts
  if(unavailable){
   const finished=now();if(!date(finished)||finished<point)throw Error('thumbnail-maintenance-invalid-clock')
   const old=cooldowns.findIndex(item=>item.id===row.id);if(old>=0)cooldowns.splice(old,1)
   cooldowns.push({id:row.id,until:new Date(finished.getTime()+limits.cooldownMs)})
   if(data.platform==='TikTok'&&evidence?.unavailableReason==='provider-rate-limited'){
    const seconds=evidence.retryAfterSeconds
    tiktokRetryAt=new Date(finished.getTime()+Math.max(3600,Number.isSafeInteger(seconds)&&Number(seconds)>0?Number(seconds):0)*1000)
    if(!date(tiktokRetryAt))throw Error('thumbnail-maintenance-invalid-backoff')
   }
  }
  break
 }
 if(!checkpointed)await store.transact(async tx=>{const state=await checkpoint(tx);tx.set(statePath,state)})
 return {task:'thumbnails',status:'complete',examined:rows.length,attempted,refreshed,unavailable,conflicts}
}
