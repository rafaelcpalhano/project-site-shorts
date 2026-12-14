import type {AtomicStore,RecordData} from '../firestore/atomic-store.ts'
import type {SubmissionDependencies} from '../submissions/submit-short.ts'
import {validateSubmissionInput} from '../../src/lib/validation/public-input.ts'
import {createThumbnail,readThumbnail} from './thumbnail.ts'
import {thumbnailRefreshAgeMs} from '../../src/lib/validation/thumbnail.ts'
/** Refresh near expiry without immediately rechecking short-lived signed URLs. */
export function thumbnailNeedsRenewal(data:RecordData,now:Date){
 const image=readThumbnail(data.thumbnail,String(data.platform),String(data.platform)+':'+String(data.platformVideoId),now.getTime())
 const refreshAge=thumbnailRefreshAgeMs(String(data.platform))
 return !image||refreshAge!==undefined&&now.getTime()-image.obtainedAt>=refreshAge||image.expiresAt-now.getTime()<=Math.min(86400000,(image.expiresAt-image.obtainedAt)/4)
}
function sameThumbnail(left:unknown,right:unknown){
 if(left===right)return true
 if(!left||!right||typeof left!=='object'||typeof right!=='object'||Array.isArray(left)||Array.isArray(right))return false
 const a=left as RecordData,b=right as RecordData,keys=Object.keys(a).sort()
 if(keys.join('\0')!==Object.keys(b).sort().join('\0'))return false
 return keys.every(key=>a[key] instanceof Date&&b[key] instanceof Date?(a[key] as Date).getTime()===(b[key] as Date).getTime():a[key]===b[key])
}
// Bounded maintenance only. Never invoked by feed reads or exposed as an HTTP endpoint.
export async function refreshThumbnails(options:{store:AtomicStore;verify:SubmissionDependencies['verify'];now:()=>Date;apply?:boolean;after?:string;renewEarly?:boolean;canCommit?:()=>boolean;transact?:AtomicStore['transact']}){
 if(!options.store.scanShorts||options.after!==undefined&&!/^[-_a-zA-Z0-9]{1,128}$/.test(options.after))throw Error('thumbnail-invalid-maintenance')
 const rows=await options.store.scanShorts(options.after)
 if(rows.length>30)throw Error('thumbnail-invalid-page')
 const report={examined:rows.length,eligible:0,refreshed:0,discarded:0,unavailable:0,conflicts:0,next:rows.length===30?rows.at(-1)!.id:null}
 for(const row of rows){
  if(!/^[-_a-zA-Z0-9]{1,128}$/.test(row.id))throw Error('thumbnail-invalid-page')
  const data=row.data,identity=String(data.platform)+':'+String(data.platformVideoId),now=options.now()
  if(options.renewEarly?!thumbnailNeedsRenewal(data,now):readThumbnail(data.thumbnail,String(data.platform),identity,now.getTime()))continue
  const hasImage=data.thumbnail!==undefined
  if(data.moderationStatus!=='published'&&!hasImage)continue
  report.eligible++
  if(!options.apply)continue
  let thumbnail:ReturnType<typeof createThumbnail>
  if(data.moderationStatus==='published')try{
   const input=validateSubmissionInput({url:data.normalizedUrl,gameId:data.gameId})
   if(input.identity!==identity)throw Error('invalid-identity')
   const evidence=await options.verify(input)
   if(evidence.existence==='confirmed')thumbnail=createThumbnail(evidence.thumbnailUrl,input.platform,input.identity,options.now())
  }catch{/* Optional metadata failure does not affect publication. */}
  if(!thumbnail)report.unavailable++
  if(!thumbnail&&(!hasImage||readThumbnail(data.thumbnail,String(data.platform),identity,options.now().getTime())))continue
  const result=await (options.transact??options.store.transact)(async tx=>{
   const current=await tx.get('shorts/'+row.id)
   if(!current||options.canCommit&&!options.canCommit()||['normalizedUrl','platform','platformVideoId','moderationStatus','gameId'].some(key=>current[key]!==data[key])||!sameThumbnail(current.thumbnail,data.thumbnail)||(options.renewEarly?!thumbnailNeedsRenewal(current,options.now()):readThumbnail(current.thumbnail,String(current.platform),identity,options.now().getTime())))return 'conflict'
   const updated={...current}
   if(thumbnail)updated.thumbnail=thumbnail
   else delete updated.thumbnail
   tx.set('shorts/'+row.id,updated)
   return thumbnail?'refreshed':'discarded'
  })
  if(result==='conflict')report.conflicts++
  else report[result]++
 }
 return report
}
