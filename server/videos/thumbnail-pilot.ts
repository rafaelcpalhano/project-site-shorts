import {thumbnailMaintenanceLimits} from './thumbnail-maintenance.ts'

/** Scheduled-only safety gate. A window shorter than the durable admission
 * interval permits at most one admitted execution, including restarts/failures.
 * Inactive/invalid windows are rejected before application or datastore access.
 */
export function thumbnailPilotOpen(raw:unknown,event:unknown,now:number):boolean{
 const invalid=()=>{throw Error('thumbnail-invalid-pilot')}
 if(typeof raw!=='string'||raw.length>512||!event||typeof event!=='object'||Array.isArray(event)||!Number.isSafeInteger(now)||now<0)return invalid()
 let value:Record<string,unknown>
 try{value=JSON.parse(raw)}catch{return invalid()}
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='endsAt,id,maximumStarts,startsAt'||typeof value.id!=='string'||!/^[a-f0-9]{32}$/.test(value.id)||typeof value.startsAt!=='string'||typeof value.endsAt!=='string'||value.maximumStarts!==1)return invalid()
 const start=Date.parse(value.startsAt),end=Date.parse(value.endsAt),metadata=event as Record<string,unknown>,scheduled=metadata.scheduledTime
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end-start>10*60000||end-start>=thumbnailMaintenanceLimits.intervalMs||new Date(start).toISOString()!==value.startsAt||new Date(end).toISOString()!==value.endsAt||metadata.cron!=='* * * * *'||!Number.isSafeInteger(scheduled))return invalid()
 return now>=start&&now<end&&Number(scheduled)>=start&&Number(scheduled)<end&&Number(scheduled)<=now&&now-Number(scheduled)<=90000
}
