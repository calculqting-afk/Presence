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
  assert.equal(result.template.status,'pending');assert.equal(f.writes.length,1);
  assert.equal(f.store.get('faceRegistrations/student'),old);
  assert.equal(f.store.get('faceTemplates/student').studentUid,'student');
  assert.equal(f.store.get('faceTemplates/student').verificationLevel,'client-assessed-academic');
  const read=await f.service.read(f.claims,{});assert.equal(read.template.status,'pending');assert.equal(read.template.embedding,undefined);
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
test('submission retries are idempotent and cannot overwrite pending or approved templates',async()=>{
  const f=await fixture();await f.service.submit(f.claims,f.body);await f.service.submit(f.claims,f.body);assert.equal(f.writes.length,1);
  await assert.rejects(f.service.submit(f.claims,{...f.body,requestId:'22345678-1234-1234-1234-123456789012'}),/pending or approved/);
});
test('existing photos prepare without pretending to have passed historical liveness',async()=>{
  const f=await fixture();await f.service.submit(f.admin,{...f.body,studentUid:'student',source:'existing',clientChecksPassed:false});
  assert.equal(f.store.get('faceTemplates/student').clientChecksPassed,false);assert.equal(f.store.get('faceTemplates/student').status,'pending');
  assert.equal(f.store.get('faceTemplates/student').submittedBy,'manager');
});
test('admin approval requires recency, trusted identity confirmation, reason and rederived reference template',async()=>{
  const f=await fixture();await f.service.submit(f.claims,f.body);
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
test('decline preserves existing photo and permits a corrected resubmission',async()=>{
  const f=await fixture();await f.service.submit(f.claims,f.body);
  await f.service.review(f.admin,{studentUid:'student',status:'declined',identityConfirmed:true,reason:'Photo does not match school record',requestId:f.body.requestId});
  assert.equal(f.store.get('faceRegistrations/student').registered,true);
  await f.service.submit(f.claims,{...f.body,requestId:'22345678-1234-1234-1234-123456789012'});
  assert.equal(f.store.get('faceTemplates/student').status,'pending');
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
  assert.equal(f.store.get('faceTemplates/student').status,'pending');
  assert.equal((await handle(request({action:'read'},'/v1/face-enrollment',''),env)).status,401);
  assert.equal((await handle(request({action:'invented'}),env)).status,400);
  assert.equal((await handle(request({padding:'x'.repeat(33000)}),env)).status,413);
  assert.equal((await handle(request({padding:'x'.repeat(4100)},'/v1/student/attendance-location'),env)).status,413);
  f.store.set('accountSessions/student',{sessionId:'another-device'});
  assert.equal((await handle(request({action:'read'}),env)).status,401);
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
