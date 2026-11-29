import { FACE_MODEL, FACE_CONSENT, assessFace, FaceCaptureChallenge } from '../../core/accounts/FaceEnrollmentPolicy.js';
import { FaceEnrollmentApi } from './FaceEnrollmentApi.js';
import { FaceRecognitionEngine } from './FaceRecognitionEngine.js';

export class FaceEnrollmentController {
  constructor({document=globalThis.document,window=globalThis.window,getUser,upload,wait,notify=()=>{},
    api=new FaceEnrollmentApi({getUser}),loadEngine=()=>FaceRecognitionEngine.load(),getMedia=()=>navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:640},height:{ideal:480}},audio:false}),
    now=Date.now}={}) {
    Object.assign(this,{document,window,getUser,upload,wait,notify,api,loadEngine,getMedia,now});this.generation=0;
  }
  current(generation) {
    if(this.dialog && this.getUser()?.uid!==this.uid)this.close();
    return this.dialog && this.generation===generation;
  }
  message(text) { if(this.dialog)this.dialog.querySelector('[data-status]').textContent=text; }
  mount(title) {
    this.close();this.uid=this.getUser()?.uid;
    if(!this.uid)throw Error('Sign in again.');
    const dialog=this.document.createElement('dialog');dialog.className='face-enrollment-dialog';
    dialog.setAttribute('aria-label',title);
    dialog.innerHTML=`<header><h2></h2><button type="button" class="outline-button" data-close aria-label="Close face registration">×</button></header>
      <video playsinline muted hidden></video><img alt="Registered face for review" hidden>
      <p data-status role="status" aria-live="polite"></p>
      <p class="face-enrollment-note">Academic face checks help assess camera input. An administrator must confirm whose face is registered.</p>
      <label data-consent-label><input type="checkbox" data-consent>I consent to preparing a face template linked to my student account for face recognition.</label>
      <div class="face-enrollment-actions"><button class="primary-button" type="button" data-start>Start camera checks</button>
      <button class="outline-button" type="button" data-capture hidden disabled>Capture photo</button>
      <button class="primary-button" type="button" data-save hidden disabled>Submit for review</button>
      <button class="outline-button" type="button" data-retake hidden>Retake</button></div>`;
    dialog.querySelector('h2').textContent=title;this.dialog=dialog;
    this.previousFocus=this.document.activeElement;this.document.body.append(dialog);
    dialog.querySelector('[data-close]').onclick=()=>this.close();
    dialog.addEventListener('cancel',event=>{event.preventDefault();this.close();});
    this.onHide=()=>{if(this.document.hidden)this.close();};
    this.document.addEventListener('visibilitychange',this.onHide);
    dialog.showModal();return this.generation;
  }
  async open({existing=false}={}) {
    const generation=this.mount(existing?'Prepare registered face':'Register your face');
    const start=this.dialog.querySelector('[data-start]');start.disabled=true;
    start.textContent=existing?'Prepare existing photo':'Start camera checks';
    this.dialog.querySelector('[data-retake]').onclick=()=>void this.startCamera(generation);
    this.dialog.querySelector('[data-capture]').onclick=()=>void this.capture(generation);
    this.dialog.querySelector('[data-save]').onclick=()=>void this.save(generation);
    start.onclick=()=>void (existing?this.prepareExisting(generation):this.startCamera(generation));
    this.message(existing?'Your saved photo will be checked without replacing it. Approval remains separate.':'Allow camera access, then follow the short head-movement instructions.');
    try {
      const state=await this.api.call('read');
      if(!this.current(generation))return;
      this.registration=state;
      start.disabled=false;
      if(state.registered && !existing) {
        start.textContent='Prepare existing photo';
        start.onclick=()=>void this.prepareExisting(generation);
        this.message('A photo is already registered. Prepare that saved photo without replacing it.');
      }
      if(state.template && ['pending','approved'].includes(state.template.status)) {
        start.hidden=true;this.dialog.querySelector('[data-consent-label]').hidden=true;
        this.message(state.template.status==='approved'?'Face template approved.':'Face template submitted. Waiting for administrator identity review.');
      }
    } catch(error) { if(this.current(generation)){start.disabled=true;this.message(error.message);} }
  }
  consent() { return this.dialog?.querySelector('[data-consent]').checked===true; }
  async prepareExisting(generation) {
    if(!this.consent()){this.message('Please confirm consent first.');return;}
    if(this.busy)return;this.busy=true;
    try {
      this.message('Loading your registered photo and recognition model…');
      const photo=await this.api.call('reference');
      if(!this.current(generation))return;
      const engine=await this.loadEngine();if(!this.current(generation))return;this.engine=engine;
      const embedding=await engine.reference(photo.image,this.document);if(!this.current(generation))return;
      this.photo=photo.image;this.embedding=embedding;this.fileId=photo.fileId;this.source='existing';this.requestId=crypto.randomUUID();
      const image=this.dialog.querySelector('img');image.src=photo.image;image.hidden=false;
      this.dialog.querySelector('[data-start]').hidden=true;
      const save=this.dialog.querySelector('[data-save]');save.hidden=false;save.disabled=false;
      this.message('Photo quality checked. Submit it for administrator identity review. A saved photo cannot prove past liveness.');
    } catch(error){if(this.current(generation))this.message(error.message);}
    finally {if(this.current(generation))this.busy=false;}
  }
  async startCamera(generation) {
    if(!this.consent()){this.message('Please confirm consent first.');return;}
    if(this.busy)return;this.busy=true;this.stopCamera();this.photo=null;this.embedding=null;this.fileId=null;
    try {
      this.message('Loading face checks…');
      const engine=await this.loadEngine();if(!this.current(generation))return;this.engine=engine;
      const stream=await this.getMedia();if(!this.current(generation)){stream.getTracks().forEach(track=>track.stop());return;}
      this.stream=stream;const video=this.dialog.querySelector('video');video.srcObject=stream;video.hidden=false;
      this.dialog.querySelector('img').hidden=true;
      await video.play();if(!this.current(generation))return;
      this.challenge=new FaceCaptureChallenge({now:this.now});this.deadline=this.now()+45000;
      this.dialog.querySelector('[data-start]').hidden=true;
      this.dialog.querySelector('[data-save]').hidden=true;
      this.dialog.querySelector('[data-retake]').hidden=true;
      this.dialog.querySelector('[data-capture]').hidden=false;
      this.readyUntil=0;void this.loop(generation);
    } catch(error){if(this.current(generation)){this.stopCamera();this.message(error.name==='NotAllowedError'?'Allow camera access and try again.':error.message);this.dialog.querySelector('[data-start]').hidden=false;}}
    finally {if(this.current(generation))this.busy=false;}
  }
  async loop(generation, cameraGeneration=this.cameraGeneration) {
    if(!this.current(generation)||!this.stream||cameraGeneration!==this.cameraGeneration)return;
    const button=this.dialog.querySelector('[data-capture]');button.disabled=true;
    try {
      if(this.now()>this.deadline)throw Error('Camera check timed out. Choose Start camera checks to retry.');
      const video=this.dialog.querySelector('video');
      const result=await this.engine.analyze(video);if(!this.current(generation)||!this.stream||cameraGeneration!==this.cameraGeneration)return;
      const assessment=this.challenge.update(assessFace(result,video.videoWidth,video.videoHeight));
      this.message(assessment.message);this.readyUntil=assessment.ready?this.now()+1200:0;
      button.disabled=!assessment.ready;
      this.timer=this.window.setTimeout(()=>void this.loop(generation,cameraGeneration),250);
    } catch(error){if(this.current(generation)&&cameraGeneration===this.cameraGeneration){this.stopCamera();this.message(error.message);this.dialog.querySelector('[data-start]').hidden=false;}}
  }
  async capture(generation) {
    if(this.busy||!this.stream||!this.consent()||this.now()>this.readyUntil)return;
    this.busy=true;this.cameraGeneration++;this.window.clearTimeout(this.timer);this.dialog.querySelector('[data-capture]').disabled=true;
    try {
      const video=this.dialog.querySelector('video'),canvas=this.document.createElement('canvas');
      const scale=Math.min(1,640/video.videoWidth);canvas.width=Math.round(video.videoWidth*scale);canvas.height=Math.round(video.videoHeight*scale);
      canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
      const result=await this.engine.analyze(canvas);if(!this.current(generation))return;
      const assessment=assessFace(result,canvas.width,canvas.height);
      if(!assessment.ready)throw Error(assessment.message);
      this.photo=canvas.toDataURL('image/jpeg',.85);this.embedding=assessment.face.embedding;this.source='live';this.requestId=crypto.randomUUID();
      this.stopCamera();const image=this.dialog.querySelector('img');image.src=this.photo;image.hidden=false;video.hidden=true;
      this.dialog.querySelector('[data-capture]').hidden=true;
      const save=this.dialog.querySelector('[data-save]');save.hidden=false;save.disabled=false;
      this.dialog.querySelector('[data-retake]').hidden=false;
      this.message('Review your photo, then submit. An administrator will confirm your identity.');
    } catch(error){if(this.current(generation)){this.message(error.message);this.stopCamera();this.dialog.querySelector('[data-start]').hidden=false;}}
    finally{if(this.current(generation))this.busy=false;}
  }
  async save(generation) {
    if(this.busy||!this.embedding||!this.photo||!this.consent())return;
    this.busy=true;this.dialog.querySelector('[data-save]').disabled=true;
    try {
      this.message('Saving registration…');
      if(!this.fileId) {
        // Recheck before upload: a timed-out previous upload may have succeeded.
        let state=await this.api.call('read');if(!this.current(generation))return;
        const alreadyRegistered=state.registered;
        if(!state.registered) {
          await this.upload(this.photo);if(!this.current(generation))return;
          const registration=await this.wait(this.uid,true);if(!this.current(generation))return;
          if(!registration)throw Error('Photo confirmation is pending. Close and reopen before retrying.');
        }
        // Always derive the submitted template from the exact stored reference.
        const reference=await this.api.call('reference');if(!this.current(generation))return;
        const engine=await this.loadEngine();if(!this.current(generation))return;
        this.embedding=await engine.reference(reference.image,this.document);if(!this.current(generation))return;
        this.fileId=reference.fileId;
        if(alreadyRegistered) {
          this.source='existing';this.photo=reference.image;
          this.dialog.querySelector('img').src=reference.image;
        }
      }
      await this.api.call('submit',{model:FACE_MODEL,consent:FACE_CONSENT,embedding:this.embedding,fileId:this.fileId,
        source:this.source,clientChecksPassed:this.source==='live',requestId:this.requestId});
      if(!this.current(generation))return;
      this.dialog.querySelector('[data-save]').hidden=true;this.dialog.querySelector('[data-retake]').hidden=true;
      this.dialog.querySelector('[data-consent-label]').hidden=true;
      this.message('Submitted. Waiting for administrator identity review.');
      this.embedding=null;this.photo=null;this.notify('Face template submitted','Your identity review is pending.');
    } catch(error){if(this.current(generation)){this.message(error.message);this.dialog.querySelector('[data-save]').disabled=false;}}
    finally{if(this.current(generation))this.busy=false;}
  }
  stopCamera() { this.cameraGeneration=(this.cameraGeneration||0)+1;this.window.clearTimeout(this.timer);this.stream?.getTracks().forEach(track=>track.stop());this.stream=null;this.readyUntil=0; }
  close() {
    this.generation++;this.stopCamera();this.busy=false;this.embedding=null;this.photo=null;this.fileId=null;this.registration=null;
    this.engine?.clear?.();this.engine=null;
    this.document.removeEventListener('visibilitychange',this.onHide);
    if(this.dialog){this.dialog.querySelector('video').srcObject=null;this.dialog.querySelector('img').removeAttribute('src');this.dialog.close();this.dialog.remove();this.dialog=null;this.previousFocus?.focus?.();}
  }
  dispose() { this.close(); }
}
