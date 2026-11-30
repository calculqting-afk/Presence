const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
async function load(name='FaceEnrollmentController') {
  const root=path.resolve(__dirname,'../..'),context=vm.createContext({console,Date,Math,crypto,URL,Promise,setTimeout,clearTimeout});
  const modules=new Map(),get=file=>{if(!modules.has(file))modules.set(file,new vm.SourceTextModule(fs.readFileSync(file,'utf8'),{context,identifier:file}));return modules.get(file);};
  const module=get(path.join(root,'assets/js/controllers/accounts/'+name+'.js'));
  await module.link((specifier,parent)=>get(path.resolve(path.dirname(parent.identifier),specifier)));
  await module.evaluate();return module.namespace[name];
}
function dom() {
  const listeners=new Map(),timers=new Map();let next=0;
  const node=()=>{const children=new Map();return {hidden:false,disabled:false,checked:false,textContent:'',value:'',src:'',srcObject:null,
    dataset:{},style:{setProperty(){}},setAttribute(){},removeAttribute(name){delete this[name];},querySelector(key){if(!children.has(key))children.set(key,node());return children.get(key);},
    childNodes:[],addEventListener(){},removeEventListener(){},append(...nodes){this.childNodes.push(...nodes);},replaceChildren(...nodes){this.childNodes=[...nodes];},showModal(){this.open=true;},close(){this.open=false;},remove(){this.removed=true;},focus(){},
    videoWidth:640,videoHeight:480,play:async()=>{},decode:async()=>{},getContext:()=>({translate(){},scale(){},drawImage(){},getImageData:()=>({data:Uint8ClampedArray.from({length:4096},(_,i)=>i%4===3?255:120)})}),toDataURL:()=> 'data:image/jpeg;base64,YWJj'};};
  const document={hidden:false,activeElement:node(),body:node(),createElement:node,
    addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:(type,fn)=>{if(listeners.get(type)===fn)listeners.delete(type);}};
  const window={setTimeout:fn=>{timers.set(++next,fn);return next;},clearTimeout:id=>timers.delete(id)};
  return {document,window,listeners,timers};
}
async function fixture(overrides={}) {
  const Controller=await load(),browser=dom(),calls=[],user={uid:'student'};
  const controller=new Controller({...browser,getUser:()=>user,now:()=>10000,
    api:{call:async(action,body)=>{calls.push({action,body});return action==='read'?{registered:false}:action==='submit'?{template:{status:'ready'}}:{image:'data:image/jpeg;base64,YWJj',fileId:'reference_123'};}},
    loadEngine:async()=>({reference:async()=>Array(1024).fill(.1),analyze:async()=>({face:[]})}),
    upload:async()=>{},wait:async()=>({exists:()=>true}),...overrides});
  return {controller,...browser,calls,user};
}
test('registration does not start camera or download models without consent and an explicit action',async()=>{
  let media=0,models=0;const f=await fixture({getMedia:async()=>{media++;},loadEngine:async()=>{models++;}});
  await f.controller.open();assert.equal(media,0);assert.equal(models,0);
  await f.controller.startCamera(f.controller.generation);assert.equal(media,0);assert.equal(models,0);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/consent/);f.controller.close();
});
test('late camera permissions after closing stop the returned stream and never reopen registration',async()=>{
  let resolve,stopped=0;const f=await fixture({getMedia:()=>new Promise(done=>{resolve=done;})});
  await f.controller.open();f.controller.dialog.querySelector('[data-consent]').checked=true;
  const starting=f.controller.startCamera(f.controller.generation);await new Promise(done=>setImmediate(done));
  f.controller.close();resolve({getTracks:()=>[{stop:()=>stopped++}]});await starting;
  assert.equal(stopped,1);assert.equal(f.controller.dialog,null);assert.equal(f.timers.size,0);
});
test('leaving registration or hiding the app clears captured biometric data and stops camera tracks',async()=>{
  let stopped=0;const f=await fixture();await f.controller.open();
  f.controller.stream={getTracks:()=>[{stop:()=>stopped++}]};f.controller.photo='private';f.controller.embedding=[1,2];
  f.document.hidden=true;f.listeners.get('visibilitychange')();
  assert.equal(stopped,1);assert.equal(f.controller.photo,null);assert.equal(f.controller.embedding,null);assert.equal(f.controller.dialog,null);assert.equal(f.listeners.size,0);
});
test('existing reference preparation uses only the saved photo, does not start camera and automatically registers the template',async()=>{
  let media=0;const f=await fixture({getMedia:async()=>{media++;}});
  await f.controller.open({existing:true});f.controller.dialog.querySelector('[data-consent]').checked=true;
  await f.controller.prepareExisting(f.controller.generation);assert.equal(media,0);
  assert.equal(f.controller.fileId,'reference_123');assert.equal(f.controller.source,'existing');
  await f.controller.save(f.controller.generation);
  const submit=f.calls.find(call=>call.action==='submit');assert.equal(submit.body.source,'existing');assert.equal(submit.body.clientChecksPassed,false);
  assert.equal(submit.body.embedding.length,1024);assert.equal(f.controller.embedding,null);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/Face registered/);f.controller.close();
});
test('failed template submission retries the same request without uploading or changing the stored photo',async()=>{
  let attempts=0,uploads=0;const submits=[];
  const f=await fixture({upload:async()=>uploads++,api:{call:async(action,body)=>{
    if(action==='read')return {registered:true};if(action==='reference')return {image:'data:image/jpeg;base64,YWJj',fileId:'reference_123'};
    if(action==='submit'){submits.push(body);if(++attempts===1)throw Error('connection interrupted');return {template:{status:'ready'}};}
  }}});
  await f.controller.open({existing:true});f.controller.dialog.querySelector('[data-consent]').checked=true;
  await f.controller.prepareExisting(f.controller.generation);await f.controller.save(f.controller.generation);
  assert.equal(f.controller.dialog.querySelector('[data-save]').disabled,false);
  await f.controller.save(f.controller.generation);assert.equal(uploads,0);assert.equal(attempts,2);assert.equal(submits[0].requestId,submits[1].requestId);f.controller.close();
});

test('older pending enrollment offers one-time consent preparation while ready and verified templates require no approval',async()=>{
  for(const status of ['pending','ready','approved','declined']) {
    let media=0;const f=await fixture({getMedia:async()=>media++,api:{call:async()=>({registered:true,template:{status,source:'existing'}})}});
    await f.controller.open({existing:true});const start=f.controller.dialog.querySelector('[data-start]');
    assert.equal(media,0);assert.equal(start.hidden,status!=='pending');
    if(status==='pending')assert.equal(start.textContent,'Confirm consent and prepare template');
    if(status==='ready'||status==='approved')assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/Face registered/);
    if(status==='declined')assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/suspended/);
    f.controller.close();
  }
});

test('existing-photo consent action prepares and saves once without camera or photo upload',async()=>{
  let cameras=0,uploads=0;
  const f=await fixture({getMedia:async()=>cameras++,upload:async()=>uploads++});
  await f.controller.open({existing:true});const start=f.controller.dialog.querySelector('[data-start]');
  start.onclick();await new Promise(done=>setImmediate(done));assert.equal(f.calls.length,1,'unchecked consent reads no photo and writes no template');
  f.controller.dialog.querySelector('[data-consent]').checked=true;start.onclick();await new Promise(done=>setImmediate(done));
  const submits=f.calls.filter(call=>call.action==='submit');assert.equal(submits.length,1);
  assert.equal(submits[0].body.source,'existing');assert.equal(submits[0].body.clientChecksPassed,false);assert.ok(submits[0].body.consent);
  assert.equal(cameras,0);assert.equal(uploads,0);assert.equal(f.controller.embedding,null);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/Template ready/);f.controller.close();
});

test('existing-photo one-step save failure offers retry using the same consent and request without a retake',async()=>{
  let submits=0;const ids=[];const f=await fixture({api:{call:async(action,body)=>{
    if(action==='read')return {registered:true};if(action==='reference')return {image:'data:image/jpeg;base64,YWJj',fileId:'reference_123'};
    if(action==='submit'){ids.push(body.requestId);if(++submits===1)throw Error('Connection interrupted');return {template:{status:'ready'}};}
  }}});
  await f.controller.open({existing:true});f.controller.dialog.querySelector('[data-consent]').checked=true;
  await f.controller.finishExisting(f.controller.generation);
  assert.equal(f.controller.dialog.querySelector('[data-save]').disabled,false);
  await f.controller.save(f.controller.generation);assert.equal(submits,2);assert.equal(ids[0],ids[1]);f.controller.close();
});

test('a legacy pending server response does not falsely report automatic registration as complete',async()=>{
  const f=await fixture({api:{call:async action=>action==='read'?{registered:true}:action==='submit'?{template:{status:'pending'}}:{image:'data:image/jpeg;base64,YWJj',fileId:'reference_123'}}});
  await f.controller.open({existing:true});f.controller.dialog.querySelector('[data-consent]').checked=true;
  await f.controller.prepareExisting(f.controller.generation);await f.controller.save(f.controller.generation);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/not active on the server/);assert.equal(f.controller.embedding,null);f.controller.close();
});

test('admin existing-photo preparation requires consent but does not require a routine identity review',async()=>{
  const Review=await load('FaceEnrollmentReviewController'),browser=dom();let template=null,submits=0,reviews=0;
  const controller=new Review({...browser,getUser:()=>({uid:'manager'}),requireRecent:async()=>{},loadEngine:async()=>({reference:async()=>Array(1024).fill(.1)}),
    api:{call:async(action,body)=>{
      if(action==='read')return {registered:true,template};
      if(action==='reference')return {image:'data:image/jpeg;base64,YWJj',fileId:'file'};
      if(action==='submit'){assert.equal(body.source,'existing');submits++;template={status:'ready',requestId:body.requestId};return {template};}
      if(action==='review')reviews++;
    }}});
  await controller.open({uid:'student',firstName:'Apollo',accountId:'123'});
  await controller.prepare(controller.generation);assert.equal(submits,0);
  controller.dialog.querySelector('[data-permission]').checked=true;await controller.prepare(controller.generation);
  assert.equal(submits,1);assert.equal(reviews,0);assert.match(controller.dialog.querySelector('[data-status]').textContent,/Template ready/);
  assert.equal(controller.dialog.querySelector('[data-prepare]').hidden,true);assert.equal(controller.dialog.querySelector('[data-decline]').hidden,false);controller.close();
});
test('late reference/model results cannot expose a student image after dialog close or account change',async()=>{
  let resolve;const f=await fixture({loadEngine:()=>new Promise(done=>{resolve=done;})});
  await f.controller.open({existing:true});f.controller.dialog.querySelector('[data-consent]').checked=true;
  const preparing=f.controller.prepareExisting(f.controller.generation);await new Promise(done=>setImmediate(done));
  f.controller.close();resolve({reference:async()=>{throw Error('must not process after close');}});await preparing;
  assert.equal(f.controller.photo,null);assert.equal(f.controller.embedding,null);
});
test('camera rejection restores an actionable retry without exposing a capture/save shortcut',async()=>{
  const f=await fixture({getMedia:async()=>{throw Object.assign(Error('denied'),{name:'NotAllowedError'});}});
  await f.controller.open();f.controller.dialog.querySelector('[data-consent]').checked=true;
  await f.controller.startCamera(f.controller.generation);
  assert.equal(f.controller.dialog.querySelector('[data-start]').hidden,false);assert.equal(f.controller.stream,null);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/Allow camera/);
  assert.equal(f.controller.embedding,null);assert.equal(f.calls.some(call=>call.action==='submit'),false);f.controller.close();
});

test('selfie preview and encoded photo have matching orientation without a mirror control',async()=>{
  const f=await fixture();await f.controller.open();
  assert.doesNotMatch(f.controller.dialog.innerHTML,/data-mirror|Mirror camera/);
  const css=fs.readFileSync(path.resolve(__dirname,'../../assets/css/face-enrollment.css'),'utf8');
  assert.match(css,/video \{ transform:scaleX\(-1\);/);
  assert.match(css,/\.face-enrollment-student img \{ transform:none;/);
  assert.equal(f.calls.some(call=>call.action==='submit'),false);f.controller.close();
});

test('camera requires centered face, good lighting and completed movement before automatic capture',async()=>{
  let box=[210,100,220,260],ready=true,light=120;
  const face=()=>({box,faceScore:.99,boxScore:.99,embedding:Array(1024).fill(.1),real:.99,live:.99,rotation:{angle:{yaw:0,pitch:0,roll:0}}});
  const f=await fixture({loadEngine:async()=>({analyze:async()=>({face:[face()]})})});await f.controller.open();
  const original=f.document.createElement;
  f.document.createElement=()=>{const node=original();node.getContext=()=>({translate(){},scale(){},drawImage(){},getImageData:()=>({data:Uint8ClampedArray.from({length:4096},(_,i)=>i%4===3?255:light)})});return node;};
  f.controller.dialog.querySelector('[data-consent]').checked=true;
  f.controller.stream={getTracks:()=>[]};f.controller.engine=await f.controller.loadEngine();f.controller.deadline=20000;
  f.controller.challenge={step:2,update:value=>value.ready?{...value,ready,message:'Ready to capture.'}:value};
  const generation=f.controller.generation,button=f.controller.dialog.querySelector('[data-capture]');
  light=20;await f.controller.loop(generation);assert.equal(button.disabled,true);assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/light source/);
  light=120;box=[0,100,220,260];await f.controller.loop(generation);assert.equal(button.disabled,true);assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/center/);
  box=[210,100,220,260];ready=false;await f.controller.loop(generation);assert.equal(button.disabled,true);
  light=20;f.controller.readyUntil=11000;await f.controller.capture(generation);assert.equal(f.controller.photo,null,'capture must recheck lighting');
  assert.ok(f.controller.stream,'a bad still frame should resume checks');assert.equal(button.disabled,true);f.controller.close();
});

test('low liveness does not block movement instructions or enable capture',async()=>{
  let score=.2,moved=false;const options=[];
  const face=()=>({box:[210,100,220,260],faceScore:.99,boxScore:.99,embedding:Array(1024).fill(.1),real:score,live:score,rotation:{angle:{yaw:0,pitch:0,roll:0}}});
  const f=await fixture({loadEngine:async()=>({analyze:async(input,config)=>{options.push(config);return {face:[face()]};}})});await f.controller.open();
  f.controller.dialog.querySelector('[data-consent]').checked=true;
  f.controller.stream={getTracks:()=>[]};f.controller.engine=await f.controller.loadEngine();f.controller.deadline=20000;
  f.controller.challenge={step:2,update:value=>{assert.equal(value.ready,true,'movement quality must not require liveness or embedding');return {...value,ready:moved,message:'Turn your head slightly left.'};}};
  const generation=f.controller.generation,button=f.controller.dialog.querySelector('[data-capture]');
  await f.controller.loop(generation);assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/Turn your head/);assert.equal(button.disabled,true);
  assert.equal(options[0].embedding,false,'preview avoids computing the identity template');
  moved=true;await f.controller.loop(generation);assert.equal(f.controller.dialog.querySelector('[data-live]').textContent,'Not confirmed');assert.equal(button.disabled,true);
  score=.99;await f.controller.loop(generation);assert.ok(f.controller.photo);assert.equal(button.disabled,true);f.controller.close();
});

test('a stalled live inference stops at the session deadline and discards a late result',async()=>{
  let resolve,stopped=0;
  const f=await fixture({getMedia:async()=>({getTracks:()=>[{stop:()=>stopped++}]}),loadEngine:async()=>({analyze:()=>new Promise(done=>{resolve=done;})})});
  await f.controller.open();f.controller.dialog.querySelector('[data-consent]').checked=true;await f.controller.startCamera(f.controller.generation);
  assert.equal(f.timers.size,1);const timeout=[...f.timers.values()][0];timeout();
  assert.equal(stopped,1);assert.equal(f.controller.stream,null);assert.equal(f.controller.dialog.querySelector('[data-start]').textContent,'Retry camera checks');
  resolve({face:[]});await new Promise(done=>setImmediate(done));
  assert.equal(f.timers.size,0);assert.equal(f.controller.dialog.querySelector('[data-capture]').hidden,true);assert.equal(f.calls.some(call=>call.action==='submit'),false);f.controller.close();
});

test('engine skips template generation for preview and restores it for capture and references',async()=>{
  const Engine=await load('FaceRecognitionEngine'),options=[];
  const engine=new Engine({detect:async(input,config)=>{options.push(config);return {face:[]};}});
  await engine.analyze('preview',{embedding:false,liveness:false});await engine.analyze('capture');
  assert.equal(options[0].face.description.enabled,false);assert.equal(options[1].face.description.enabled,true);
  assert.equal(options[0].face.antispoof.enabled,false);assert.equal(options[0].face.liveness.enabled,false);
  assert.equal(options[1].face.antispoof.enabled,true);assert.equal(options[1].face.liveness.enabled,true,'capture restores both liveness models');
});

test('progress ring reaches 100 only when all checks pass and is hidden on camera stop',async()=>{
  const f=await fixture();await f.controller.open();
  f.controller.feedback({state:'working',progress:100,step:'Confirming live face'});
  assert.equal(f.controller.dialog.querySelector('[data-progress-percent]').textContent,'85%','unchecked progress cannot imply completion');
  f.controller.feedback({state:'ready',progress:85,step:'Complete · Ready to capture'});
  assert.equal(f.controller.dialog.querySelector('[data-progress-percent]').textContent,'100%');
  f.controller.stopCamera();assert.equal(f.controller.dialog.querySelector('[data-camera-progress]').hidden,true);f.controller.close();
});

async function automaticFixture() {
  const face=()=>({box:[210,100,220,260],faceScore:.99,boxScore:.99,embedding:Array(1024).fill(.1),real:.99,live:.99,rotation:{angle:{yaw:0,pitch:0,roll:0}}});
  const state={now:10000,lighting:120,uploads:0,captures:0,stopped:0,faces:[face()],finalFaces:null};
  const engine={reference:async()=>Array(1024).fill(.1),analyze:async(input,options)=>{
    if(options?.embedding===false)return {face:state.faces};
    state.captures++;if(state.deferCapture)return new Promise(resolve=>{state.resolveCapture=resolve;});
    return {face:state.finalFaces||state.faces};
  }};
  const f=await fixture({now:()=>state.now,loadEngine:async()=>engine,upload:async()=>state.uploads++,getMedia:async()=>({getTracks:()=>[{stop:()=>state.stopped++}]})});
  const create=f.document.createElement;
  f.document.createElement=()=>{const element=create();element.getContext=()=>({translate(){},scale(){},drawImage(){},getImageData:()=>({data:Uint8ClampedArray.from({length:4096},(_,i)=>i%4===3?255:state.lighting)})});return element;};
  await f.controller.open();f.controller.dialog.querySelector('[data-consent]').checked=true;await f.controller.startCamera(f.controller.generation);await new Promise(resolve=>setImmediate(resolve));
  // The movement policy is tested separately; these tests begin after it passes.
  f.controller.challenge={step:3,update:quality=>({...quality,ready:quality.ready,step:3,progress:85})};
  const advance=async(ms=250)=>{state.now+=ms;f.window.clearTimeout(f.controller.timer);await f.controller.loop(f.controller.generation);};
  return {...f,state,face,advance};
}

test('automatic capture follows completed movement without a second countdown and uploads only after Use photo',async()=>{
  const f=await automaticFixture();await f.advance();
  assert.equal(f.state.captures,1);assert.equal(f.state.stopped,1);assert.equal(f.controller.stream,null);
  assert.equal(f.controller.dialog.querySelector('[data-save]').textContent,'Use photo');assert.equal(f.controller.dialog.querySelector('[data-retake]').hidden,false);
  assert.equal(f.state.uploads,0);assert.equal(f.calls.some(call=>call.action==='submit'),false);assert.equal(f.controller.busy,false);assert.equal(f.timers.size,0);
  await f.controller.save(f.controller.generation);assert.equal(f.state.uploads,1);assert.equal(f.calls.filter(call=>call.action==='submit').length,1);f.controller.close();
});

test('captured photo is mirrored exactly once before review and upload while inference stays unflipped',async()=>{
  const f=await automaticFixture(),create=f.document.createElement,operations=[];
  f.document.createElement=()=>{const canvas=create(),context=canvas.getContext();canvas.getContext=()=>({...context,
    translate:(x,y)=>operations.push({canvas,type:'translate',x,y}),scale:(x,y)=>operations.push({canvas,type:'scale',x,y}),
    drawImage:source=>operations.push({canvas,type:'draw',source})});
    canvas.toDataURL=()=>{operations.push({canvas,type:'encode'});return 'data:image/jpeg;base64,c2VsZmll';};return canvas;
  };
  await f.advance();assert.ok(f.controller.photo);
  const flips=operations.filter(op=>op.type==='scale');assert.equal(flips.length,1);assert.equal(flips[0].x,-1);assert.equal(flips[0].y,1);
  const photo=flips[0].canvas,photoOps=operations.filter(op=>op.canvas===photo);
  assert.deepEqual(photoOps.map(op=>op.type),['translate','scale','draw','encode']);
  assert.equal(photoOps[0].x,640);assert.equal(photo.width,0);assert.equal(photo.height,0);
  assert.equal(f.controller.dialog.querySelector('img').src,f.controller.photo);assert.equal(f.state.uploads,0);f.controller.close();
});

for(const failure of ['angle','lighting','liveness','position','consent','multiple faces'])test('automatic capture remains blocked while '+failure+' fails',async()=>{
  const f=await automaticFixture();
  if(failure==='angle')f.state.faces[0].rotation.angle.pitch=.6;
  if(failure==='lighting')f.state.lighting=20;
  if(failure==='liveness')f.state.faces[0].live=.2;
  if(failure==='position')f.state.faces[0].box=[0,100,220,260];
  if(failure==='consent')f.controller.dialog.querySelector('[data-consent]').checked=false;
  if(failure==='multiple faces')f.state.faces.push(f.face());
  await f.advance(600);assert.equal(f.state.captures,0);assert.equal(f.controller.photo,null);
  f.state.faces=[f.face()];f.state.lighting=120;f.controller.dialog.querySelector('[data-consent]').checked=true;
  await f.advance();assert.equal(f.state.captures,1);assert.ok(f.controller.photo);f.controller.close();
});

test('a bad final still resumes camera checks without forcing the movement steps to restart',async()=>{
  const f=await automaticFixture();f.state.finalFaces=[f.face()];f.state.finalFaces[0].rotation.angle.roll=.6;
  await f.advance();
  assert.equal(f.state.captures,1);assert.equal(f.controller.photo,null);assert.equal(f.state.uploads,0);assert.ok(f.controller.stream);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/tilting/);
  f.state.finalFaces=[f.face()];await f.advance();assert.ok(f.controller.photo);assert.equal(f.state.captures,2);f.controller.close();
});

test('a late movement finish gets a bounded final-check window and timeout reports its actual blocker',async()=>{
  const f=await automaticFixture();const originalDeadline=f.controller.deadline;
  f.state.faces[0].live=.2;f.state.now=originalDeadline-1000;await f.advance();
  const finalDeadline=f.controller.deadline;assert.equal(finalDeadline,f.state.now+15000);
  assert.match(f.controller.dialog.querySelector('[data-progress-step]').textContent,/Confirming live face/);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/Live-camera check is not confirmed/);
  await f.advance(1000);assert.equal(f.controller.deadline,finalDeadline,'each preview must not extend the deadline');
  f.state.now=finalDeadline;f.timers.get(f.controller.sessionTimer)();
  assert.equal(f.controller.stream,null);assert.equal(f.state.captures,0);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/Live-camera check is not confirmed/);f.controller.close();
});

test('final-stage angle guidance names the blocked angle rather than repeating face forward',async()=>{
  const f=await automaticFixture();f.state.faces[0].rotation.angle.pitch=.6;await f.advance();
  assert.match(f.controller.dialog.querySelector('[data-progress-step]').textContent,/Adjust head angle/);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/eye level/);
  assert.equal(f.state.captures,0);f.controller.close();
});

test('a rejected final authenticity score keeps the camera running and does not submit a photo',async()=>{
  const f=await automaticFixture();f.state.finalFaces=[f.face()];f.state.finalFaces[0].real=.2;await f.advance();
  assert.ok(f.controller.stream);assert.equal(f.controller.photo,null);assert.equal(f.state.uploads,0);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/authenticity is not confirmed/);
  f.state.finalFaces=[f.face()];await f.advance();assert.ok(f.controller.photo);assert.equal(f.state.uploads,0);f.controller.close();
});

test('losing the face during a final still resets movement before camera checks resume',async()=>{
  const f=await automaticFixture();let reset=false;
  f.controller.challenge={step:3,update:quality=>({...quality,ready:quality.ready&&!reset,step:reset?0:3,progress:reset?0:85}),reset:()=>{reset=true;}};
  f.state.finalFaces=[];await f.advance();assert.equal(reset,true);assert.ok(f.controller.stream);assert.equal(f.controller.photo,null);
  f.state.finalFaces=[f.face()];await f.advance();assert.equal(f.state.captures,1,'a new photo must wait for the movement challenge');f.controller.close();
});

test('Retake discards the automatic photo and descriptor without uploading',async()=>{
  const f=await automaticFixture();await f.advance();await f.advance();await f.advance();const oldRequest=f.controller.requestId;
  assert.ok(oldRequest);await f.controller.startCamera(f.controller.generation);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.controller.photo,null);assert.equal(f.controller.embedding,null);assert.equal(f.controller.requestId,null);assert.equal(f.controller.dialog.querySelector('[data-save]').hidden,true);assert.equal(f.state.uploads,0);f.controller.close();
});

test('side turn tolerates natural movement, pauses preserve steps, and forward return reuses the capture hold',async()=>{
  const {FaceCaptureChallenge}=await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  const f=await automaticFixture();f.controller.challenge=new FaceCaptureChallenge({direction:1,now:()=>f.state.now,maxGapMs:12000,stableFrames:2,pauseMs:5000});
  await f.advance();await f.advance();assert.equal(f.controller.challenge.step,1);
  f.state.faces[0].box=[320,100,220,260];f.state.faces[0].rotation.angle.yaw=.3;await f.advance();assert.equal(f.controller.challenge.step,2);
  f.state.lighting=20;await f.advance();assert.equal(f.controller.challenge.step,2);assert.equal(f.controller.dialog.querySelector('[data-camera-stage]').dataset.state,'working');
  assert.match(f.controller.dialog.querySelector('[data-progress-step]').textContent,/Face forward/);assert.equal(f.controller.dialog.querySelector('[data-live]').textContent,'Adjust first');
  await f.advance(3000);assert.equal(f.controller.challenge.step,2);assert.equal(f.state.captures,0);
  f.state.lighting=120;f.state.faces=[f.face()];await f.advance();assert.equal(f.state.captures,0);
  await f.advance(500);assert.equal(f.state.captures,1,'return frames also satisfy the automatic hold');assert.ok(f.controller.photo);assert.equal(f.state.uploads,0);f.controller.close();
});

test('movement uses lightweight frozen frames and liveness starts on the forward return',async()=>{
  const {FaceCaptureChallenge}=await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  const f=await automaticFixture();const original=f.controller.engine.analyze,calls=[];
  f.controller.engine.analyze=async(input,options)=>{calls.push({input,options});return original(input,options);};
  f.controller.challenge=new FaceCaptureChallenge({direction:1,now:()=>f.state.now,maxGapMs:12000,stableFrames:2,pauseMs:5000});
  await f.advance();await f.advance();f.state.faces[0].rotation.angle.yaw=.3;await f.advance();
  assert.equal(f.controller.challenge.step,2);
  assert.equal(calls.length,3);assert.ok(calls.every(call=>call.options.liveness===false));
  assert.ok(calls.every(call=>call.input!==f.controller.dialog.querySelector('video')),'never infer against a changing video');
  f.state.faces=[f.face()];await f.advance();assert.equal(calls[3].options.liveness,true);assert.equal(f.state.captures,0);
  await f.advance();assert.ok(f.controller.photo);assert.equal(f.state.uploads,0);f.controller.close();
});

test('clearly tracked movement survives exposure and positioning changes, but final photo remains blocked',async()=>{
  const {FaceCaptureChallenge}=await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  const f=await automaticFixture();f.controller.challenge=new FaceCaptureChallenge({direction:1,now:()=>f.state.now,maxGapMs:12000,stableFrames:2,pauseMs:5000});
  await f.advance();await f.advance();assert.equal(f.controller.challenge.step,1);
  f.state.lighting=20;f.state.faces[0].box=[50,100,220,260];f.state.faces[0].rotation.angle.yaw=.3;
  await f.advance();assert.equal(f.controller.challenge.step,2,'tracking is not blocked by intermediate portrait positioning');
  f.state.faces[0].rotation.angle.yaw=0;await f.advance();await f.advance();assert.equal(f.controller.challenge.step,3);
  await f.advance(6000);assert.equal(f.controller.challenge.step,3,'clear face tracking retains movement even while the exposure is being adjusted');
  assert.equal(f.state.captures,0);assert.equal(f.state.uploads,0);assert.match(f.controller.dialog.querySelector('[data-progress-step]').textContent,/Steps saved/);
  f.state.lighting=120;await f.advance();assert.equal(f.state.captures,0,'off-center portrait is still blocked');
  f.state.faces=[f.face()];await f.advance();assert.ok(f.controller.photo);assert.equal(f.state.uploads,0);f.controller.close();
});

test('pose, lighting and capture share one frame even if the live video changes during inference',async()=>{
  const f=await automaticFixture();const originalCreate=f.document.createElement,draws=[];let frame,still;
  f.document.createElement=()=>{const canvas=originalCreate();const ctx=canvas.getContext();canvas.getContext=()=>({...ctx,drawImage:(...args)=>draws.push({canvas,source:args[0]})});return canvas;};
  const engine=f.controller.engine,originalAnalyze=engine.analyze;
  engine.analyze=async(input,options)=>{
    if(options?.embedding===false){frame=input;assert.equal(frame.width,640);assert.equal(frame.height,480);const video=f.controller.dialog.querySelector('video');video.videoWidth=1280;video.videoHeight=720;}
    else still=input;
    return originalAnalyze(input,options);
  };
  await f.advance();assert.ok(f.controller.photo);
  assert.ok(draws.some(draw=>draw.canvas===still&&draw.source===frame),'capture copies the approved frame instead of grabbing the video again');
  assert.ok(draws.some(draw=>draw.source===frame&&draw.canvas!==still),'lighting samples the same analyzed frame');
  assert.equal(frame.width,0);assert.equal(still.width,0,'temporary camera buffers are released');f.controller.close();
});

for(const action of ['close','timeout'])test('automatic capture discards delayed still results after '+action,async()=>{
  const f=await automaticFixture();f.state.deferCapture=true;const taking=f.advance();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.state.captures,1);assert.equal(f.controller.busy,true);
  if(action==='close')f.controller.close();else {const timer=f.timers.get(f.controller.captureTimer);assert.ok(timer);timer();}
  f.state.resolveCapture({face:[f.face()]});await taking;
  assert.equal(f.controller.photo,null);assert.equal(f.state.uploads,0);assert.equal(f.controller.busy,false);assert.equal(f.timers.size,0);f.controller.close();
});

for(const cancelled of [false,true])test('face review releases the native dialog for password confirmation and '+(cancelled?'restores review on cancellation':'saves after confirmation'),async()=>{
  const Review=await load('FaceEnrollmentReviewController'),browser=dom();let controller,reviews=0,status='pending';
  controller=new Review({...browser,getUser:()=>({uid:'manager'}),loadEngine:async()=>({reference:async()=>Array(1024).fill(.1)}),
    requireRecent:async()=>{assert.equal(controller.dialog.open,false,'password overlay must not sit behind a native modal');if(cancelled)throw Error('Password confirmation cancelled');},
    api:{call:async action=>{
      if(action==='read')return {registered:true,template:{status,requestId:'request'}};
      if(action==='reference')return {image:'data:image/jpeg;base64,YWJj',fileId:'file'};
      if(action==='review'){assert.equal(controller.dialog.open,true);reviews++;status='approved';return {};}
    }}});
  await controller.open({uid:'student',firstName:'Apollo',accountId:'123'});
  controller.dialog.querySelector('[data-confirm]').checked=true;controller.dialog.querySelector('[data-reason]').value='Compared with school reference';
  await controller.review(controller.generation,'approved');
  assert.equal(controller.dialog.open,true);assert.equal(reviews,cancelled?0:1);
  if(cancelled)assert.match(controller.dialog.querySelector('[data-status]').textContent,/cancelled/);
  controller.close();assert.equal(browser.listeners.size,0);
});

for(const blockedAction of ['read','reference'])test('face viewing Retry honours wait time after '+blockedAction+' without polling or writing',async()=>{
  const Review=await load('FaceEnrollmentReviewController'),browser=dom(),calls=[];let now=1000,blocked=true;
  const controller=new Review({...browser,now:()=>now,getUser:()=>({uid:'admin'}),requireRecent:async()=>{},api:{call:async action=>{
    calls.push(action);if(blocked&&action===blockedAction)throw Object.assign(Error('Too many requests'),{status:429,retryAfterSeconds:120});
    return action==='read'?{registered:true,template:{status:'ready',requestId:'request'}}:{image:'data:image/jpeg;base64,YWJj',fileId:'photo'};
  }}});
  await controller.open({uid:'student',firstName:'Student',accountId:'123'});
  const retry=controller.dialog.querySelector('[data-retry]');assert.equal(retry.hidden,false);assert.equal(retry.disabled,true);assert.equal(retry.textContent,'Retry (120s)');
  const attempts=calls.length;retry.onclick();await new Promise(done=>setImmediate(done));assert.equal(calls.length,attempts);
  assert.equal(controller.dialog.querySelector('[data-approve]').hidden,true);assert.equal(browser.timers.size,1);
  now+=120001;blocked=false;[...browser.timers.values()][0]();assert.equal(calls.length,attempts,'expiry changes UI only');assert.equal(retry.disabled,false);assert.equal(retry.textContent,'Retry');
  retry.onclick();retry.onclick();await new Promise(done=>setImmediate(done));assert.equal(calls.length,attempts+2,'one status and one photo request');
  assert.equal(controller.dialog.querySelector('img').hidden,false);assert.equal(retry.hidden,true);assert.equal(browser.timers.size,1,'only cache expiry remains');
  assert.equal(calls.some(action=>['submit','review'].includes(action)),false);controller.dispose();
});

test('closing face review clears Retry timer and account changes do not inherit viewing cooldown',async()=>{
  const Review=await load('FaceEnrollmentReviewController'),browser=dom();let actor='admin',attempts=0;
  const controller=new Review({...browser,now:()=>1000,getUser:()=>({uid:actor}),api:{call:async()=>{attempts++;throw Object.assign(Error('Limited'),{status:429,retryAfterSeconds:60});}}});
  await controller.open({uid:'student'});const late=[...browser.timers.values()][0];controller.close();assert.equal(browser.timers.size,0);late();assert.equal(controller.dialog,null);
  await controller.open({uid:'student'});assert.equal(attempts,1,'reopening cannot bypass the same-account wait');
  actor='different-admin';await controller.open({uid:'student'});assert.equal(attempts,2);controller.dispose();assert.equal(browser.timers.size,0);
});

test('face review offers manual Retry for a temporary photo failure without retrying saves',async()=>{
  const Review=await load('FaceEnrollmentReviewController'),browser=dom();let failed=true,references=0;
  const controller=new Review({...browser,getUser:()=>({uid:'admin'}),api:{call:async action=>{
    if(action==='read')return {registered:true,template:{status:'ready'}};
    if(action==='reference'){references++;if(failed)throw Error('Photo service unavailable');return {image:'data:image/jpeg;base64,YWJj',fileId:'photo'};}
    assert.fail('Retry must not save or review');
  }}});
  await controller.open({uid:'student'});const retry=controller.dialog.querySelector('[data-retry]');assert.equal(retry.hidden,false);assert.equal(retry.disabled,false);assert.equal(browser.timers.size,0);
  failed=false;retry.onclick();await new Promise(done=>setImmediate(done));assert.equal(references,2);assert.equal(retry.hidden,true);controller.dispose();
});

for(const action of ['submit','review'])test('face '+action+' cooldown does not block viewing or repeat a mutation early',async()=>{
  const Review=await load('FaceEnrollmentReviewController'),browser=dom();let now=1000,writes=0,template=action==='review'?{status:'pending',requestId:'request'}:null;
  const controller=new Review({...browser,now:()=>now,getUser:()=>({uid:'admin'}),requireRecent:async()=>{},loadEngine:async()=>({reference:async()=>Array(1024).fill(.1)}),api:{call:async requested=>{
    if(requested==='read')return {registered:true,template};
    if(requested==='reference')return {image:'data:image/jpeg;base64,YWJj',fileId:'photo'};
    assert.equal(requested,action);if(++writes===1)throw Object.assign(Error('Limited'),{status:429,retryAfterSeconds:120});
    template={status:action==='review'?'approved':'ready',requestId:'request'};return {template};
  }}});
  await controller.open({uid:'student'});controller.dialog.querySelector('[data-permission]').checked=true;controller.dialog.querySelector('[data-confirm]').checked=true;controller.dialog.querySelector('[data-reason]').value='Checked school reference';
  const perform=()=>action==='submit'?controller.prepare(controller.generation):controller.review(controller.generation,'approved');
  await perform();assert.equal(writes,1);assert.match(controller.dialog.querySelector('[data-status]').textContent,/120 seconds/);
  await perform();assert.equal(writes,1);await controller.load(controller.generation);assert.equal(controller.dialog.querySelector('img').hidden,false);
  now+=120001;assert.equal(writes,1,'elapsed wait never triggers a write');await perform();assert.equal(writes,2);controller.dispose();
});

for(const status of ['ready','approved'])test('completed '+status+' template hides repeat verification while retaining suspension',async()=>{
  const Review=await load('FaceEnrollmentReviewController'),browser=dom();let writes=0,models=0,passwords=0;
  const controller=new Review({...browser,getUser:()=>({uid:'admin'}),requireRecent:async()=>passwords++,loadEngine:async()=>{models++;return {};},api:{call:async action=>{
    if(action==='read')return {registered:true,template:{status,requestId:'request'}};
    if(action==='reference')return {image:'data:image/jpeg;base64,YWJj',fileId:'photo'};writes++;return {};
  }}});
  await controller.open({uid:'student'});
  assert.equal(controller.dialog.querySelector('[data-approve]').hidden,true);assert.equal(controller.dialog.querySelector('[data-prepare]').hidden,true);
  assert.equal(controller.dialog.querySelector('[data-decline]').hidden,false);
  assert.equal(controller.dialog.querySelector('[data-exceptions]').open,false);
  assert.equal(controller.dialog.querySelector('[data-badge]').textContent,'Template ready');
  await controller.review(controller.generation,'approved');assert.equal(writes,0);assert.equal(models,0);assert.equal(passwords,0);
  assert.match(controller.dialog.querySelector('[data-status]').textContent,/Further verification is not required/);controller.dispose();
});

test('Alt+Tab preserves face management modal, entered reason and confirmation without extra reads',async()=>{
  const Review=await load('FaceEnrollmentReviewController'),browser=dom();let reads=0;
  const controller=new Review({...browser,getUser:()=>({uid:'admin'}),api:{call:async action=>{reads++;return action==='read'?{registered:true,template:{status:'ready'}}:{image:'data:image/jpeg;base64,YWJj',fileId:'photo'};}}});
  await controller.open({uid:'student'});const dialog=controller.dialog;
  dialog.querySelector('[data-reason]').value='Reported registration issue';dialog.querySelector('[data-confirm]').checked=true;
  browser.document.hidden=true;browser.listeners.get('visibilitychange')?.();browser.document.hidden=false;browser.listeners.get('visibilitychange')?.();
  assert.equal(controller.dialog,dialog);assert.equal(dialog.open,true);assert.equal(dialog.querySelector('[data-reason]').value,'Reported registration issue');assert.equal(dialog.querySelector('[data-confirm]').checked,true);assert.equal(reads,2);
  controller.close();assert.equal(controller.dialog,null);assert.equal(controller.photo,null);assert.equal(browser.timers.size,1,'short-lived cache survives closing');controller.dispose();assert.equal(browser.timers.size,0);
});

test('registration management uses an internal scroll area and keeps closing available outside the issue form',async()=>{
  const Review=await load('FaceEnrollmentReviewController'),browser=dom();
  const controller=new Review({...browser,getUser:()=>({uid:'admin'}),api:{call:async action=>action==='read'?{registered:true,template:{status:'ready'}}:{image:'data:image/jpeg;base64,YWJj',fileId:'photo'}}});
  await controller.open({uid:'student'});assert.match(controller.dialog.className,/face-enrollment-review/);
  assert.match(controller.dialog.innerHTML,/face-review-content/);assert.match(controller.dialog.innerHTML,/face-review-footer/);
  controller.dialog.querySelector('[data-done]').onclick();assert.equal(controller.dialog,null);
});

async function reviewCacheFixture(overrides={}) {
  const Review=await load('FaceEnrollmentReviewController'),browser=dom(),calls=[];let now=1000,actor='admin',template={status:'ready',requestId:'request'};
  const controller=new Review({...browser,now:()=>now,getUser:()=>({uid:actor}),requireRecent:async()=>{},loadEngine:async()=>({reference:async()=>Array(1024).fill(.1)}),api:{call:async(action,body)=>{
    calls.push({action,body});if(action==='read')return {registered:true,fileId:'photo-'+body.studentUid,template:template?{...template}:null};
    if(action==='reference')return {image:'data:image/jpeg;base64,YWJj',fileId:'photo-'+body.studentUid};
    template={status:action==='review'?body.status:'ready',requestId:'request'};return {template};
  }},...overrides});
  return {controller,...browser,calls,advance:ms=>now+=ms,setActor:value=>actor=value,setTemplate:value=>template=value};
}

test('reopening a face modal reuses its cache for 60 seconds while Refresh always fetches current data',async()=>{
  const f=await reviewCacheFixture();await f.controller.open({uid:'student'});assert.equal(f.calls.length,2);
  f.controller.close();await f.controller.open({uid:'student'});assert.equal(f.calls.length,2);
  assert.match(f.controller.dialog.querySelector('[data-freshness]').textContent,/cached up to 60s/);
  f.controller.dialog.querySelector('[data-refresh]').onclick();await new Promise(done=>setImmediate(done));assert.equal(f.calls.length,4);
  f.advance(60001);f.controller.close();await f.controller.open({uid:'student'});assert.equal(f.calls.length,6);f.controller.dispose();assert.equal(f.timers.size,0);
});

test('face photo cache is bounded and expired entries clear without a background request',async()=>{
  const f=await reviewCacheFixture();for(const uid of ['one','two','three'])await f.controller.open({uid});
  assert.equal(f.controller.cache.size,2);assert.equal(f.controller.cache.has('one'),false);assert.equal(f.timers.size,2);
  f.controller.close();f.advance(60001);for(const timer of [...f.timers.values()])timer();
  assert.equal(f.controller.cache.size,0);assert.equal(f.calls.length,6);assert.equal(f.timers.size,0);f.controller.dispose();
});

test('account changes and logout discard cached face photos and invalidate in-flight display',async()=>{
  const f=await reviewCacheFixture();await f.controller.open({uid:'student'});f.setActor('other-admin');await f.controller.open({uid:'student'});
  assert.equal(f.calls.length,4);f.controller.onSignOut();assert.equal(f.controller.dialog,null);assert.equal(f.controller.cache.size,0);assert.equal(f.timers.size,0);
  await f.controller.open({uid:'student'});assert.equal(f.calls.length,6);f.controller.dispose();
});

test('preparation and suspension invalidate cached display and refresh after successful saving',async()=>{
  const f=await reviewCacheFixture();f.setTemplate(null);await f.controller.open({uid:'student'});
  f.controller.dialog.querySelector('[data-permission]').checked=true;await f.controller.prepare(f.controller.generation);
  assert.equal(f.calls.filter(c=>c.action==='submit').length,1);assert.equal(f.calls.filter(c=>c.action==='read').length,2);
  f.controller.dialog.querySelector('[data-confirm]').checked=true;f.controller.dialog.querySelector('[data-reason]').value='Reported incorrect photo';
  await f.controller.review(f.controller.generation,'declined');assert.equal(f.calls.filter(c=>c.action==='review').length,1);assert.equal(f.calls.filter(c=>c.action==='read').length,3);
  const count=f.calls.length;f.controller.close();await f.controller.open({uid:'student'});assert.equal(f.calls.length,count);assert.equal(f.controller.template.status,'declined');f.controller.dispose();
});

test('uncertain saves and reset invalidation cannot reuse a cached registration',async()=>{
  const f=await reviewCacheFixture();await f.controller.open({uid:'student'});
  const original=f.controller.api.call;f.controller.api.call=async(action,body)=>{if(action==='review')throw Error('Connection interrupted');return original(action,body);};
  f.controller.dialog.querySelector('[data-confirm]').checked=true;f.controller.dialog.querySelector('[data-reason]').value='Reported incorrect photo';
  await f.controller.review(f.controller.generation,'declined');assert.equal(f.controller.cache.size,0);
  f.controller.close();await f.controller.open({uid:'student'});assert.equal(f.calls.filter(c=>c.action==='read').length,2);
  f.controller.invalidate('student',true);assert.equal(f.controller.dialog,null);assert.equal(f.controller.cache.size,0);f.controller.dispose();
});

test('a changed photo between status and reference requests is never cached',async()=>{
  const f=await reviewCacheFixture({api:{call:async action=>action==='read'?{registered:true,fileId:'old-photo',template:{status:'ready'}}:{image:'data:image/jpeg;base64,YWJj',fileId:'new-photo'}}});
  await f.controller.open({uid:'student'});assert.equal(f.controller.cache.size,0);assert.equal(f.controller.dialog.querySelector('img').hidden,true);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/photo changed/);f.controller.dispose();
});
