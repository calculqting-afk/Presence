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
    setAttribute(){},removeAttribute(name){delete this[name];},querySelector(key){if(!children.has(key))children.set(key,node());return children.get(key);},
    addEventListener(){},removeEventListener(){},append(){},showModal(){this.open=true;},close(){this.open=false;},remove(){this.removed=true;},focus(){},
    videoWidth:640,videoHeight:480,play:async()=>{},decode:async()=>{},getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/jpeg;base64,YWJj'};};
  const document={hidden:false,activeElement:node(),body:node(),createElement:node,
    addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:(type,fn)=>{if(listeners.get(type)===fn)listeners.delete(type);}};
  const window={setTimeout:fn=>{timers.set(++next,fn);return next;},clearTimeout:id=>timers.delete(id)};
  return {document,window,listeners,timers};
}
async function fixture(overrides={}) {
  const Controller=await load(),browser=dom(),calls=[],user={uid:'student'};
  const controller=new Controller({...browser,getUser:()=>user,now:()=>10000,
    api:{call:async(action,body)=>{calls.push({action,body});return action==='read'?{registered:false}:{image:'data:image/jpeg;base64,YWJj',fileId:'reference_123'};}},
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
test('existing reference preparation uses only the saved photo, does not start camera and submits pending template',async()=>{
  let media=0;const f=await fixture({getMedia:async()=>{media++;}});
  await f.controller.open({existing:true});f.controller.dialog.querySelector('[data-consent]').checked=true;
  await f.controller.prepareExisting(f.controller.generation);assert.equal(media,0);
  assert.equal(f.controller.fileId,'reference_123');assert.equal(f.controller.source,'existing');
  await f.controller.save(f.controller.generation);
  const submit=f.calls.find(call=>call.action==='submit');assert.equal(submit.body.source,'existing');assert.equal(submit.body.clientChecksPassed,false);
  assert.equal(submit.body.embedding.length,1024);assert.equal(f.controller.embedding,null);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent,/Waiting for administrator/);f.controller.close();
});
test('failed template submission retries the same request without uploading or changing the stored photo',async()=>{
  let attempts=0,uploads=0;const submits=[];
  const f=await fixture({upload:async()=>uploads++,api:{call:async(action,body)=>{
    if(action==='read')return {registered:true};if(action==='reference')return {image:'data:image/jpeg;base64,YWJj',fileId:'reference_123'};
    if(action==='submit'){submits.push(body);if(++attempts===1)throw Error('connection interrupted');return {};}
  }}});
  await f.controller.open({existing:true});f.controller.dialog.querySelector('[data-consent]').checked=true;
  await f.controller.prepareExisting(f.controller.generation);await f.controller.save(f.controller.generation);
  assert.equal(f.controller.dialog.querySelector('[data-save]').disabled,false);
  await f.controller.save(f.controller.generation);assert.equal(uploads,0);assert.equal(attempts,2);assert.equal(submits[0].requestId,submits[1].requestId);f.controller.close();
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
