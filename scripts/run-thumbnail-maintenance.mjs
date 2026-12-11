import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createNodeThumbnailMaintenance} from '../server/runtime/node-thumbnail-maintenance.ts'

// These guards prevent accidental execution; the cloud credential remains the authority.
export function validateThumbnailActionsContext(env,args){
 const manual=env.GITHUB_EVENT_NAME==='workflow_dispatch'
 const scheduled=env.GITHUB_EVENT_NAME==='schedule'&&env.CLIPZONE_THUMBNAILS_SCHEDULE_ENABLED==='true'&&env.CLIPZONE_THUMBNAILS_SCHEDULE_CRON==='7,22,37,52 * * * *'
 if(args.length!==1||args[0]!=='--run-once'||env.CLIPZONE_THUMBNAILS_ACTIONS_ENABLED!=='true'||
  env.GITHUB_ACTIONS!=='true'||env.CI!=='true'||!(manual||scheduled)||
  env.GITHUB_REPOSITORY!=='rafaelcpalhano/project-site-shorts'||env.GITHUB_REF!=='refs/heads/main'||
  env.GITHUB_WORKFLOW_REF!=='rafaelcpalhano/project-site-shorts/.github/workflows/thumbnail-maintenance.yml@refs/heads/main')throw Error('thumbnail-runner-not-authorized')
}
export function thumbnailExitCode(result){return result?.task==='thumbnails'&&['complete','not-due'].includes(result.status)?0:1}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 let watchdog
 try{
  validateThumbnailActionsContext(process.env,process.argv.slice(2))
  // No .env, JSON credential, artifact, or local key file is read.
  const run=createNodeThumbnailMaintenance({serviceEmail:process.env.CLIPZONE_THUMBNAILS_SERVICE_EMAIL,servicePrivateKey:process.env.CLIPZONE_THUMBNAILS_SERVICE_PRIVATE_KEY,
   twitchClientId:process.env.TWITCH_CLIENT_ID,twitchClientSecret:process.env.TWITCH_CLIENT_SECRET,youtubeApiKey:process.env.YOUTUBE_API_KEY},{fetcher:fetch,now:()=>new Date()})
  watchdog=setTimeout(()=>{console.error('thumbnail-runner-deadline');process.exit(1)},90000);watchdog.unref()
  const result=await run()
  console.log(JSON.stringify(result));process.exitCode=thumbnailExitCode(result)
 }catch{console.error('thumbnail-runner-unavailable');process.exitCode=1}
 finally{clearTimeout(watchdog)}
}
