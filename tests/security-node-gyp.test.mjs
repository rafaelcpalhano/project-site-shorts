// Exercises the real installer using synthetic headers on loopback; no native compilation.
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {createRequire} from 'node:module'
import os from 'node:os'

const lab=os.tmpdir()
const require=createRequire(new URL('../package.json',import.meta.url))
const gypRequire=createRequire(require.resolve('node-gyp/package.json'))
const makeGyp=gypRequire('./lib/node-gyp.js'),install=gypRequire('./lib/install.js'),tar=gypRequire('tar')
const version='26.0.0',sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex')
for(const key of ['http_proxy','HTTP_PROXY','https_proxy','HTTPS_PROXY','ALL_PROXY','all_proxy'])delete process.env[key]

for(const mode of ['delayed-tail','wrong-checksum','truncated'])test('node-gyp actual installer on loopback: '+mode,{timeout:15000},async()=>{
 const fixture=await fs.mkdtemp(path.join(lab,'headers-probe-'))
 const source=path.join(fixture,'node-v'+version,'include/node')
 const header='// synthetic node.h\n'.repeat(100000),lib=Buffer.from('synthetic node.lib')
 let server
 try{
  await fs.mkdir(source,{recursive:true});await fs.writeFile(path.join(source,'node.h'),header)
  const archive=path.join(fixture,'headers.tar')
  await tar.create({file:archive,cwd:fixture},['node-v'+version])
  const payload=gzipSync(await fs.readFile(archive))
  const transmitted=mode==='truncated'?payload.subarray(0,Math.floor(payload.length/2)):payload
  const checksum=mode==='wrong-checksum'?'0'.repeat(64):sha(transmitted)
  const sums=[checksum+'  node-v'+version+'-headers.tar.gz',...['win-arm64','win-x64','win-x86'].map(arch=>sha(lib)+'  '+arch+'/node.lib')].join('\n')
  server=http.createServer((req,res)=>{
   if(req.url.endsWith('.tar.gz')){
    res.writeHead(200,{'content-length':transmitted.length})
    if(mode==='delayed-tail'){
     res.write(transmitted.subarray(0,-8));setTimeout(()=>res.end(transmitted.subarray(-8)),100)
    }else res.end(transmitted)
   }else if(req.url.endsWith('.lib'))res.end(lib)
   else if(req.url.endsWith('/SHASUMS256.txt'))res.end(sums)
   else{res.writeHead(404);res.end()}
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  const gyp=makeGyp();gyp.parseArgv([]);gyp.devDir=path.join(fixture,'dev')
  gyp.opts.target=version;gyp.opts['dist-url']='http://127.0.0.1:'+server.address().port
  if(mode==='delayed-tail'){
   await install(gyp,[])
   assert.equal(await fs.readFile(path.join(gyp.devDir,version,'include/node/node.h'),'utf8'),header)
  }else{
   await assert.rejects(install(gyp,[]),mode==='wrong-checksum'?/not match remote/:undefined)
   await assert.rejects(fs.stat(path.join(gyp.devDir,version)),{code:'ENOENT'})
  }
 }finally{
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
  assert.equal(path.dirname(path.resolve(fixture)),path.resolve(lab))
  assert.ok(path.basename(fixture).startsWith('headers-probe-'))
  await fs.rm(fixture,{recursive:true,force:true})
 }
})
