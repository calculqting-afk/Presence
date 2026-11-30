const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const time=Date.parse('2026-11-29T12:00:00Z');
const vector=()=>Array.from({length:1024},(_,i)=>Math.sin(i)*.1);
async function fixture() {
  const {FaceEnrollmentService}=await import('../../workers/admin-api/src/face-enrollment.js');
  const {FACE_MODEL,FACE_CONSENT}=await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  const store=new Map([['students/student',{uid:'student',active:true,role:'student'}],['students/manager',{active:true,role:'student_manager',firstName:'Apollo',lastName:'Admin'}],
    ['faceRegistrations/student',{registered:true,driveFileId:'registered_file_123'}]]),writes=[];
  const db={user:async()=>({disabled:false,validSince:'0'}),get:async path=>store.get(path),write:(path,data,options)=>({path,data,options}),
    transaction:async callback=>{for(const write of await callback(path=>store.get(path))){writes.push(write);store.set(write.path,write.options?.merge?{...store.get(write.path),...write.data}:write.data);}}};
  const service=new FaceEnrollmentService(db,{now:()=>time,reference:async()=> 'data:image/jpeg;base64,YWJj',id:()=> 'audit'});
  const claims={sub:'student',auth_time:time/1000-10},admin={sub:'manager',auth_time:time/1000-10};
  const body={model:FACE_MODEL,consent:FACE_CONSENT,embedding:vector(),source:'live',clientChecksPassed:true,fileId:'registered_file_123',requestId:'12345678-1234-1234-1234-123456789012'};
  return {store,writes,service,db,claims,admin,body};
}
test('face enrollment preserves legacy registration, writes no attendance and hides descriptors from status',async()=>{
  const f=await fixture(),old=f.store.get('faceRegistrations/student');
  const result=await f.service.submit(f.claims,f.body);
  assert.equal(result.template.status,'ready');assert.equal(f.writes.length,1);
  assert.equal(f.store.get('faceRegistrations/student'),old);
  assert.equal(f.store.get('faceTemplates/student').studentUid,'student');
  assert.equal(f.store.get('faceTemplates/student').verificationLevel,'client-assessed-academic');
  assert.equal(f.store.get('faceTemplates/student').identityVerified,false);
  assert.equal(result.template.identityVerified,false);assert.equal(result.template.enrollmentMode,'automatic');
  const read=await f.service.read(f.claims,{});assert.equal(read.template.status,'ready');assert.equal(read.template.embedding,undefined);
  assert.equal(f.writes.some(write=>/attendance/.test(write.path)),false);
});
test('enrollment requires consent, correct model and finite complete descriptors',async()=>{
  for(const patch of [{consent:''},{model:'other'},{embedding:[]},{embedding:Array(1024).fill(0)},{embedding:[NaN,...vector().slice(1)]},{embedding:[Infinity,...vector().slice(1)]},{embedding:[101,...vector().slice(1)]},{clientChecksPassed:false},{source:'invented'},{requestId:'bad'}]){
    const f=await fixture();await assert.rejects(f.service.submit(f.claims,{...f.body,...patch}));assert.equal(f.writes.length,0);
  }
});
test('student cannot enroll or retrieve another student and restricted accounts are rejected',async()=>{
  const f=await fixture();
  for(const action of ['read','photo','submit'])await assert.rejects(f.service[action](f.claims,{...f.body,studentUid:'other'}),/permission/);
  for(const patch of [{active:false},{mustChangePassword:true},{passwordResetRequired:true}]){
    const g=await fixture();Object.assign(g.store.get('students/student'),patch);await assert.rejects(g.service.submit(g.claims,g.body));assert.equal(g.writes.length,0);
  }
});
test('reset or replacement invalidates old templates immediately without changing GPS registration semantics',async()=>{
  const f=await fixture();await f.service.submit(f.claims,f.body);
  f.store.delete('faceRegistrations/student');assert.equal((await f.service.read(f.claims,{})).template,null);
  await assert.rejects(f.service.review(f.admin,{studentUid:'student',status:'approved',reason:'Checked school record',identityConfirmed:true,requestId:f.body.requestId,referenceEmbedding:vector()}),/changed/);
  f.store.set('faceRegistrations/student',{registered:true,driveFileId:'replacement_123'});
  assert.equal((await f.service.read(f.claims,{})).template,null);
  await assert.rejects(f.service.submit(f.claims,f.body),/changed/);
});
test('submission retries are idempotent and cannot overwrite ready or verified templates',async()=>{
  const f=await fixture();await f.service.submit(f.claims,f.body);await f.service.submit(f.claims,f.body);assert.equal(f.writes.length,1);
  await assert.rejects(f.service.submit(f.claims,{...f.body,requestId:'22345678-1234-1234-1234-123456789012'}),/ready or verified/);
});
test('existing photos prepare without pretending to have passed historical liveness',async()=>{
  const f=await fixture();await f.service.submit(f.admin,{...f.body,studentUid:'student',source:'existing',clientChecksPassed:false});
  assert.equal(f.store.get('faceTemplates/student').clientChecksPassed,false);assert.equal(f.store.get('faceTemplates/student').status,'ready');
  assert.equal(f.store.get('faceTemplates/student').submittedBy,'manager');
});
test('admin approval requires recency, trusted identity confirmation, reason and rederived reference template',async()=>{
  const f=await fixture();await f.service.submit(f.claims,f.body);
  f.store.get('faceTemplates/student').status='pending';
  const decision={studentUid:'student',status:'approved',identityConfirmed:true,reason:'Compared in person with school ID',requestId:f.body.requestId,referenceEmbedding:vector().map(n=>n*.5)};
  for(const patch of [{identityConfirmed:false},{reason:''},{requestId:'stale'},{referenceEmbedding:[]}])await assert.rejects(f.service.review(f.admin,{...decision,...patch}));
  await assert.rejects(f.service.review({...f.admin,auth_time:time/1000-301},decision),/password/);
  await assert.rejects(f.service.review(f.claims,decision),/permission/);
  await f.service.review(f.admin,decision);
  assert.equal(f.store.get('faceTemplates/student').status,'approved');assert.deepEqual(f.store.get('faceTemplates/student').embedding,decision.referenceEmbedding);
  assert.equal(f.store.get('faceEnrollmentReviews/audit').reviewerName,'Apollo Admin');
  assert.equal(f.store.get('faceEnrollmentReviews/audit').embedding,undefined);
  await assert.rejects(f.service.review(f.admin,decision),/already reviewed/);
});
test('ready templates reject repeat verification on the server but still allow suspension',async()=>{
  const f=await fixture();await f.service.submit(f.claims,f.body);const before=f.writes.length,template=f.store.get('faceTemplates/student');
  await assert.rejects(f.service.review(f.admin,{studentUid:'student',status:'approved',identityConfirmed:true,reason:'Try verification again',requestId:f.body.requestId,referenceEmbedding:vector()}),/already ready/);
  assert.equal(f.writes.length,before);assert.equal(f.store.get('faceTemplates/student'),template);assert.equal(template.identityVerified,false);
  await f.service.review(f.admin,{studentUid:'student',status:'declined',identityConfirmed:true,reason:'Reported registration issue',requestId:f.body.requestId});
  assert.equal(f.store.get('faceTemplates/student').status,'declined');assert.equal(f.store.get('faceRegistrations/student').registered,true);
});

test('suspension preserves the photo and blocks student resubmission until an admin resolves it',async()=>{
  const f=await fixture();await f.service.submit(f.claims,f.body);
  await f.service.review(f.admin,{studentUid:'student',status:'declined',identityConfirmed:true,reason:'Photo does not match school record',requestId:f.body.requestId});
  assert.equal(f.store.get('faceRegistrations/student').registered,true);
  await assert.rejects(f.service.submit(f.claims,{...f.body,requestId:'22345678-1234-1234-1234-123456789012'}),/suspended/);
  await assert.rejects(f.service.submit(f.claims,f.body),/suspended/);
  assert.equal(f.store.get('faceTemplates/student').status,'declined');
});

test('older pending enrollment finishes on explicit submission without a bulk migration or attendance write',async()=>{
  const f=await fixture();await f.service.submit(f.claims,f.body);
  const stored=f.store.get('faceTemplates/student');stored.status='pending';delete stored.enrollmentMode;delete stored.readyAt;
  const before=f.writes.length;const read=await f.service.read(f.claims,{});assert.equal(read.template.status,'pending');assert.equal(f.writes.length,before,'reading must not migrate records');
  const result=await f.service.submit(f.claims,f.body);assert.equal(result.template.status,'ready');assert.equal(result.template.identityVerified,false);assert.equal(f.writes.length,before+1);
  assert.equal(f.store.get('faceTemplates/student').studentUid,'student');
  assert.equal(f.writes.filter(write=>write.path.startsWith('faceEnrollmentReviews/')).length,0,'automatic registration does not invent admin review');
});

test('client cannot set identity approval or erase an admin suspension through automatic enrollment',async()=>{
  const f=await fixture();await f.service.submit(f.claims,{...f.body,status:'approved',identityVerified:true,reviewerName:'Forged'});
  const template=f.store.get('faceTemplates/student');assert.equal(template.status,'ready');assert.equal(template.identityVerified,false);assert.equal(template.reviewerName,undefined);
  await f.service.review(f.admin,{studentUid:'student',status:'declined',identityConfirmed:true,reason:'Reported wrong person enrolled',requestId:f.body.requestId});
  await assert.rejects(f.service.submit(f.claims,{...f.body,requestId:'22345678-1234-1234-1234-123456789012'}),/suspended/);
  await f.service.review(f.admin,{studentUid:'student',status:'approved',identityConfirmed:true,reason:'Resolved against trusted school ID',requestId:f.body.requestId,referenceEmbedding:vector()});
  assert.equal(f.store.get('faceTemplates/student').status,'approved');assert.equal((await f.service.read(f.claims,{})).template.identityVerified,true);
});

test('existing-photo auto enrollment preserves source, consent and lack of new liveness evidence',async()=>{
  const f=await fixture();await f.service.submit(f.claims,{...f.body,source:'existing',clientChecksPassed:true});
  const t=f.store.get('faceTemplates/student');assert.equal(t.status,'ready');assert.equal(t.source,'existing');assert.equal(t.clientChecksPassed,false);assert.equal(t.identityVerified,false);assert.equal(t.consentVersion,f.body.consent);
});

test('private reference access is scoped and fails clearly when backend bridge is unavailable',async()=>{
  const f=await fixture();let requested;
  f.service.reference=async(...args)=>{requested=args;return 'data:image/jpeg;base64,YWJj';};
  const photo=await f.service.photo(f.admin,{studentUid:'student'});assert.deepEqual(requested,['student','registered_file_123']);assert.equal(photo.fileId,'registered_file_123');
  f.service.reference=undefined;await assert.rejects(f.service.photo(f.claims,{}),/backend setup/);
  f.service.reference=async()=>'<html>failure';await assert.rejects(f.service.photo(f.claims,{}),/could not be retrieved/);
});
test('face quality never accepts missing/multiple faces, incomplete descriptors or low liveness',async()=>{
  const {assessFace}=await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  const face={box:[100,80,240,280],faceScore:.99,boxScore:.99,embedding:vector(),real:.95,live:.95,rotation:{angle:{yaw:0}}};
  assert.equal(assessFace({face:[face]},640,480).ready,true);
  for(const result of [{face:[]},{face:[face,face]},{face:[{...face,faceScore:.1}]},{face:[{...face,live:.2}]},{face:[{...face,real:undefined}]},{face:[{...face,box:[0,0,20,20]}]},{face:[{...face,embedding:[]}]}])assert.equal(assessFace(result,640,480).ready,false);
  assert.equal(assessFace({face:[{...face,live:0,real:0}]},640,480,{live:false}).ready,true,'reference photos are not treated as live camera evidence');
});
test('movement challenge requires stable center, requested direction and return; missing faces reset progress',async()=>{
  const {FaceCaptureChallenge}=await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');let now=1000;
  const challenge=new FaceCaptureChallenge({direction:1,now:()=>now+=250});
  const frame=yaw=>({ready:true,face:{rotation:{angle:{yaw}}}});
  for(let i=0;i<5;i++)assert.equal(challenge.update(frame(0)).ready,false);
  assert.equal(challenge.update(frame(-.3)).ready,false);
  challenge.update(frame(.3));assert.equal(challenge.step,2);
  challenge.update({ready:false,message:'No face'});assert.equal(challenge.step,0);
  for(let i=0;i<3;i++)challenge.update(frame(0));challenge.update(frame(.3));
  for(let i=0;i<2;i++)assert.equal(challenge.update(frame(0)).ready,false);
  assert.equal(challenge.update(frame(0)).ready,true);
  now+=3000;assert.equal(challenge.update(frame(0)).ready,false);
});
test('recognition models are pinned, local and lazy, and templates stay backend-only',()=>{
  const engine=fs.readFileSync('assets/js/controllers/accounts/FaceRecognitionEngine.js','utf8');assert.match(engine,/import\('\.\.\/\.\.\/\.\.\/vendor\/human\/human.esm.js'\)/);
  assert.match(engine,/cacheModels:false/);assert.match(engine,/emotion:\{enabled:false\}/);
  for(const name of ['blazeface','facemesh','faceres','antispoof','liveness']){
    const definition=JSON.parse(fs.readFileSync('assets/vendor/human/models/'+name+'.json','utf8'));
    for(const group of definition.weightsManifest)for(const shard of group.paths)assert.ok(fs.existsSync('assets/vendor/human/models/'+shard));
  }
  const rules=fs.readFileSync('firestore.rules','utf8');assert.match(rules,/match \/faceTemplates\/\{studentUid\}[\s\S]*?allow read, create, update: if false/);
  assert.match(fs.readFileSync('docs/deployment/google-apps-script-face-upload.js','utf8'),/delete:.*faceTemplates/);
});

test('Worker routes authenticate enrollment, bound descriptor payloads and retain existing endpoint size limits',async()=>{
  const {handler}=await import('../../workers/admin-api/src/index.js'),f=await fixture();
  const sql={prepare:()=>({bind(){return this;}}),batch:async()=>[{results:[{count:1}]},{results:[{count:1}]}]};
  const claims={...f.claims,presenceSession:'active'};f.store.set('accountSessions/student',{sessionId:'active'});
  const handle=handler({verify:async()=>claims,gateway:()=>f.db}),env={PRESENCE_DB:sql};
  const request=(body,route='/v1/face-enrollment',authorization='Bearer test')=>new Request('https://presence.test'+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:authorization},body:JSON.stringify(body)});
  assert.equal((await handle(request({...f.body,action:'submit'}),env)).status,200);
  assert.equal(f.store.get('faceTemplates/student').status,'ready');
  assert.equal((await handle(request({action:'read'},'/v1/face-enrollment',''),env)).status,401);
  assert.equal((await handle(request({action:'invented'}),env)).status,400);
  const before=f.writes.length;
  for(const action of ['bulk-candidates','bulk-reference','bulk-submit'])assert.equal((await handle(request({action,studentUids:['student'],studentUid:'student',legacyMigration:true}),env)).status,400,'retired migration action is rejected');
  assert.equal(f.writes.length,before,'retired actions must not mutate student data');
  assert.equal((await handle(request({padding:'x'.repeat(33000)}),env)).status,413);
  assert.equal((await handle(request({padding:'x'.repeat(4100)},'/v1/student/attendance-location'),env)).status,413);
  f.store.set('accountSessions/student',{sessionId:'another-device'});
  assert.equal((await handle(request({action:'read'}),env)).status,401);
});

test('retiring migration preserves existing ready templates and their historical metadata',async()=>{
  const f=await fixture(),registration=f.store.get('faceRegistrations/student');
  const migrated={studentUid:'student',driveFileId:f.body.fileId,model:f.body.model,embedding:vector(),status:'ready',source:'existing',migrationVersion:'legacy-face-v1',legacyConsentInferred:true,migratedBy:'manager',migratedAt:new Date(time)};
  f.store.set('faceTemplates/student',migrated);const result=await f.service.read(f.claims,{});
  assert.equal(result.template.status,'ready');assert.equal(result.template.migrationVersion,'legacy-face-v1');assert.equal(result.template.embedding,undefined);
  assert.equal(f.store.get('faceTemplates/student'),migrated);assert.equal(f.store.get('faceRegistrations/student'),registration);assert.equal(f.writes.length,0);
});

test('Apps Script serves references only with backend secret, authorized UID and matching Drive ownership',()=>{
  const vm=require('node:vm'),source=fs.readFileSync('docs/deployment/google-apps-script-face-upload.js','utf8');
  const context=vm.createContext({console:{error(){}},ContentService:{MimeType:{JSON:'json'},createTextOutput:text=>({text,setMimeType(){return this;}})},
    Utilities:{base64Encode:()=> 'YWJj'},DriveApp:{getFileById:()=>({isTrashed:()=>false,getDescription:()=> 'Student UID: student',getParents:()=>{let next=true;return {hasNext:()=>next,next:()=>{next=false;return {getId:()=> 'folder'};}};},getBlob:()=>({getContentType:()=> 'image/jpeg',getBytes:()=>[1,2,3]})})}});
  vm.runInContext(source,context);context.verifyFirebaseUser_=()=>({localId:'student'});context.getConfig_=key=>key==='FACE_FOLDER_ID'?'folder':'server-secret';
  context.canResetFace_=()=>false;context.getFaceRegistration_=()=>({fields:{driveFileId:{stringValue:'saved-photo'}}});
  const input={action:'read-reference',idToken:'token',studentUid:'student',fileId:'saved-photo',faceReadSecret:'server-secret'};
  const run=patch=>JSON.parse(context.doPost({postData:{contents:JSON.stringify({...input,...patch})}}).text);
  assert.equal(run({}).imageDataUrl,'data:image/jpeg;base64,YWJj');
  for(const patch of [{faceReadSecret:'wrong'},{studentUid:'other'},{fileId:'different'}])assert.equal(run(patch).ok,false);
  context.DriveApp.getFileById=()=>({isTrashed:()=>true,getParents:()=>({hasNext:()=>false})});
  assert.equal(run({}).ok,false);
});

test('private-photo bridge distinguishes expired sign-in, access, Drive ownership and temporary failures without leaking raw errors',async()=>{
  const {handler}=await import('../../workers/admin-api/src/index.js');
  const cases=[['Invalid Firebase sign-in token.',401,/Sign-in verification expired/],['Unable to read face registration (403).',403,/Photo access was denied/],
    ['Photo ownership mismatch.',409,/Drive folder/],['Registered photo changed.',409,/registered photo changed/],['Unsupported reference image.',422,/unsupported format/],
    ['Private server access required.',503,/configuration/],['secret-photo-url-and-student-data',503,/Could not open this saved photo/]];
  for(const [error,status,message] of cases) {
    const f=await fixture();f.store.set('accountSessions/student',{sessionId:'active'});
    const claims={...f.claims,presenceSession:'active'};
    const handle=handler({verify:async()=>claims,gateway:()=>f.db,fetcher:async()=>Response.json({ok:false,error})});
    const result=await handle(new Request('https://presence.test/v1/face-enrollment',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({action:'reference'})}),
      {PRESENCE_DB:{prepare:()=>({bind(){return this;}}),batch:async()=>[{results:[{count:1}]},{results:[{count:1}]}]},FACE_PHOTO_SERVICE_URL:'https://script.google.com/macros/s/test/exec',FACE_REGISTRATION_SECRET:'configured'});
    assert.equal(result.status,status);const body=await result.json();assert.match(body.error,message);assert.equal(body.error.includes('secret-photo-url'),false);assert.equal(f.writes.length,0);
  }
});
