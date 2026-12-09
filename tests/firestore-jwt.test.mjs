import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,verify} from 'node:crypto'
import {createFirestoreJwtProvider} from '../server/auth/firestore-jwt.ts'
import {createServiceKeySigner} from '../server/auth/service-key.ts'

const pair=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}})
const initial=Date.parse('2026-12-09T12:00:00.123Z'),email='clipzone-runtime@clipzone-db02a.iam.gserviceaccount.com'
const options=(patch={})=>({projectId:'clipzone-db02a',clientEmail:email,sign:createServiceKeySigner(pair.privateKey),now:()=>new Date(initial),...patch})
const decode=token=>{const pieces=token.split('.');return {pieces,header:JSON.parse(Buffer.from(pieces[0],'base64url')),claims:JSON.parse(Buffer.from(pieces[1],'base64url'))}}

test('Firestore JWT is really RS256-signed, fixed to Firestore, one hour and immutable identity',async()=>{
 const config=options({audience:'https://attacker.invalid/'})
 const provider=createFirestoreJwtProvider(config);config.clientEmail='changed@elsewhere.invalid'
 const token=await provider(),{pieces,header,claims}=decode(token)
 assert.deepEqual(header,{alg:'RS256',typ:'JWT'})
 assert.deepEqual(claims,{iss:email,sub:email,aud:'https://firestore.googleapis.com/',iat:Math.floor(initial/1000),exp:Math.floor(initial/1000)+3600})
 assert.equal(verify('RSA-SHA256',Buffer.from(pieces[0]+'.'+pieces[1]),pair.publicKey,Buffer.from(pieces[2],'base64url')),true)
 assert.equal(verify('RSA-SHA256',Buffer.from(pieces[0]+'.'+pieces[1]+'changed'),pair.publicKey,Buffer.from(pieces[2],'base64url')),false)
})

test('JWT coalesces concurrent signing and renews exactly one minute before expiry',async()=>{
 let point=initial,calls=0,release
 const ready=new Promise(resolve=>{release=resolve}),sign=createServiceKeySigner(pair.privateKey)
 const provider=createFirestoreJwtProvider(options({now:()=>new Date(point),sign:async content=>{calls++;await ready;return sign(content)}}))
 const first=provider(),second=provider();assert.equal(calls,1);release()
 const [a,b]=await Promise.all([first,second]);assert.equal(a,b)
 point=decode(a).claims.exp*1000-60001;assert.equal(await provider(),a);assert.equal(calls,1)
 point++;assert.notEqual(await provider(),a);assert.equal(calls,2)
 point--;await assert.rejects(provider(),/^Error: server-credential-unavailable$/)
})

test('JWT rejects invalid project/account/clock and never leaks signer errors',async()=>{
 for(const patch of [{projectId:'bad'},{clientEmail:'user@example.com'},{clientEmail:'clipzone-runtime@other-project.iam.gserviceaccount.com'},{clientEmail:email+'\n'},{sign:null},{now:null}])assert.throws(()=>createFirestoreJwtProvider(options(patch)),/^Error: server-credential-unavailable$/)
 for(const point of [NaN,-1])await assert.rejects(createFirestoreJwtProvider(options({now:()=>new Date(point)}))(),/^Error: server-credential-unavailable$/)
 for(const value of [undefined,'bad',new Uint8Array(255),new Uint8Array(513)])await assert.rejects(createFirestoreJwtProvider(options({sign:async()=>value}))(),/^Error: server-credential-unavailable$/)
 let calls=0;const sign=createServiceKeySigner(pair.privateKey)
 const provider=createFirestoreJwtProvider(options({sign:async content=>{if(++calls===1)throw Error('sensitive-fixture-details');return sign(content)}}))
 await assert.rejects(provider(),/^Error: server-credential-unavailable$/);assert.ok(await provider());assert.equal(calls,2)
})

for(const failure of ['rollback','expired'])test('JWT rejects clock '+failure+' during signing and clears pending failure',async()=>{
 let point=initial,release,calls=0
 const ready=new Promise(resolve=>{release=resolve}),sign=createServiceKeySigner(pair.privateKey)
 const provider=createFirestoreJwtProvider(options({now:()=>new Date(point),sign:async content=>{calls++;await ready;return sign(content)}}))
 const token=provider();point=failure==='rollback'?initial-1:initial+3600000;release()
 await assert.rejects(token,/^Error: server-credential-unavailable$/)
 point=initial+3600100;assert.ok(await provider());assert.equal(calls,2)
})


test('concurrent waiter with a rolled-back clock cannot reuse another caller JWT',async()=>{
 let point=initial,release,calls=0
 const ready=new Promise(resolve=>{release=resolve}),sign=createServiceKeySigner(pair.privateKey)
 const provider=createFirestoreJwtProvider(options({now:()=>new Date(point),sign:async content=>{calls++;await ready;return sign(content)}}))
 const first=provider();point--;const second=provider();const settled=Promise.allSettled([first,second]);point=initial+5;release()
 const result=await settled;assert.equal(calls,1);assert.equal(result[0].status,'fulfilled');assert.equal(result[1].status,'rejected')
 assert.equal(result[1].reason.message,'server-credential-unavailable')
})
