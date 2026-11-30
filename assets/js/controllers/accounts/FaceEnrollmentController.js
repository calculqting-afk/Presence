import { FACE_MODEL, FACE_CONSENT, assessFace, FaceCaptureChallenge } from '../../core/accounts/FaceEnrollmentPolicy.js';
import { FaceEnrollmentApi } from './FaceEnrollmentApi.js';
import { FaceRecognitionEngine } from './FaceRecognitionEngine.js';
import { cameraLighting, assessAlignment, assessCaptureAngle } from '../../core/accounts/FaceCameraQuality.js';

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
  message(text) { if(this.dialog && this.dialog.querySelector('[data-status]').textContent!==text)this.dialog.querySelector('[data-status]').textContent=text; }
  feedback({state='adjust',lighting='Checking lighting',position='Place face in oval',live='Follow the guide',progress=0,step='Fit your face in the oval',message}={}) {
    if(!this.dialog)return;
    this.dialog.querySelector('[data-camera-stage]').dataset.state=state;
    this.dialog.querySelector('[data-lighting]').textContent=lighting;
    this.dialog.querySelector('[data-position]').textContent=position;
    this.dialog.querySelector('[data-live]').textContent=live;
    const value=state==='ready'?100:Math.max(0,Math.min(85,Number(progress)||0));
    this.dialog.querySelector('[data-ring-fill]').style.setProperty('stroke-dashoffset',100-value);
    this.dialog.querySelector('[data-progress]').setAttribute('aria-valuenow',String(value));
    this.dialog.querySelector('[data-progress]').setAttribute('aria-valuetext',`${value}% — ${step}`);
    this.dialog.querySelector('[data-progress-percent]').textContent=`${value}%`;
    this.dialog.querySelector('[data-progress-step]').textContent=step;
    this.dialog.querySelector('[data-guide-label]').textContent=state==='ready'?'Ready to capture':state==='adjust'?'Adjust your camera':'Follow the instruction';
    if(message)this.message(message);
  }
  mount(title) {
    this.close();this.uid=this.getUser()?.uid;
    if(!this.uid)throw Error('Sign in again.');
    const dialog=this.document.createElement('dialog');dialog.className='face-enrollment-dialog face-enrollment-student';
    dialog.setAttribute('aria-label',title);
    dialog.innerHTML=`<header><div><span class="face-enrollment-eyebrow">FACE REGISTRATION</span><h2></h2></div><button type="button" class="outline-button" data-close aria-label="Close face registration">×</button></header>
      <div class="face-enrollment-content">
      <div class="face-camera-stage" data-camera-stage data-state="adjust" hidden>
        <video playsinline muted hidden></video>
        <div class="face-camera-guide" aria-hidden="true"><span class="face-camera-oval"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><circle class="face-ring-track" cx="50" cy="50" r="48"/><circle class="face-ring-fill" data-ring-fill cx="50" cy="50" r="48" pathLength="100" transform="rotate(-90 50 50)"/></svg></span><span data-guide-label>Place face in oval</span></div>
      </div>
      <img alt="Registered face photo" hidden>
      <div class="face-camera-progress" data-camera-progress hidden><span data-progress role="progressbar" aria-label="Camera check progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><strong data-progress-step>Fit your face in the oval</strong><b data-progress-percent>0%</b></span></div>
      <p class="face-enrollment-note" data-auto-hint hidden>Photo capture is automatic. You can review or retake it before saving.</p>
      <div class="face-camera-feedback" data-camera-feedback hidden aria-label="Camera checks">
        <div><span>Lighting</span><strong data-lighting>Checking lighting</strong></div>
        <div><span>Position</span><strong data-position>Place face in oval</strong></div>
        <div><span>Live check</span><strong data-live>Follow the guide</strong></div>
      </div>
      <p data-status role="status" aria-live="polite"></p>
      <p class="face-enrollment-note">Your face template is linked to your account. Registration does not independently verify identity.</p>
      <label class="face-enrollment-consent" data-consent-label><input type="checkbox" data-consent>I agree to create a face template linked to my student account.</label>
      </div><div class="face-enrollment-actions"><button class="primary-button" type="button" data-start>Start camera checks</button>
      <button class="primary-button" type="button" data-capture hidden disabled>Capture photo</button>
      <button class="primary-button" type="button" data-save hidden disabled>Use photo</button>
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
    const generation=this.mount(existing?'Prepare your saved photo':'Register your face');
    const start=this.dialog.querySelector('[data-start]');start.disabled=true;
    start.textContent=existing?'Confirm consent and prepare template':'Start camera checks';
    this.dialog.querySelector('[data-retake]').onclick=()=>void this.startCamera(generation);
    this.dialog.querySelector('[data-save]').onclick=()=>void this.save(generation);
    start.onclick=()=>void (existing?this.finishExisting(generation):this.startCamera(generation));
    this.message(existing?'Confirm consent once to prepare your saved photo. No camera or new photo is needed.':'Follow the camera guide. Your photo is taken automatically when the checks pass.');
    try {
      const state=await this.api.call('read');
      if(!this.current(generation))return;
      this.registration=state;
      start.disabled=false;
      if(state.registered && !existing) {
        start.textContent='Confirm consent and prepare template';
        start.onclick=()=>void this.finishExisting(generation);
        this.message('Your photo is saved. Confirm consent once to prepare its template. No retake needed.');
      }
      if(state.template?.status==='pending') {
        start.textContent='Confirm consent and prepare template';
        start.onclick=()=>void this.finishExisting(generation);
        this.message('Confirm consent to finish preparing your saved photo. No retake needed.');
      }
      if(state.template?.status==='declined') {
        start.hidden=true;this.dialog.querySelector('[data-consent-label]').hidden=true;
        this.message('Face registration is suspended. Ask an administrator to reset it or resolve the exception.');
      }
      if(state.template && ['ready','approved'].includes(state.template.status)) {
        start.hidden=true;this.dialog.querySelector('[data-consent-label]').hidden=true;
        this.message(state.template.source==='existing'?'Face registered from your saved photo. Template ready; this photo does not prove past liveness.':'Face registered. Your account-linked template is ready.');
      }
    } catch(error) { if(this.current(generation)){start.disabled=true;this.message(error.message);} }
  }
  consent() { return this.dialog?.querySelector('[data-consent]').checked===true; }
  async finishExisting(generation) {
    if(!this.current(generation)||this.busy)return;
    await this.prepareExisting(generation);
    if(this.current(generation)&&this.source==='existing'&&this.embedding&&this.consent())await this.save(generation);
  }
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
      const save=this.dialog.querySelector('[data-save]');save.hidden=false;save.disabled=false;save.textContent='Register face';
      this.message('Photo quality checked. Choose Register face to finish. A saved photo does not prove past liveness.');
    } catch(error){if(this.current(generation))this.message(error.message);}
    finally {if(this.current(generation))this.busy=false;}
  }
  async startCamera(generation) {
    if(!this.consent()){this.message('Please confirm consent first.');return;}
    if(this.busy)return;this.busy=true;this.stopCamera();this.photo=null;this.embedding=null;this.fileId=null;this.source=null;this.requestId=null;
    this.dialog.querySelector('img').removeAttribute('src');this.dialog.querySelector('img').hidden=true;
    this.dialog.querySelector('[data-save]').hidden=true;this.dialog.querySelector('[data-save]').disabled=true;
    this.dialog.querySelector('[data-retake]').hidden=true;
    try {
      this.message('Loading face checks…');
      const engine=await this.loadEngine();if(!this.current(generation))return;this.engine=engine;
      const stream=await this.getMedia();if(!this.current(generation)){stream.getTracks().forEach(track=>track.stop());return;}
      this.stream=stream;const video=this.dialog.querySelector('video');video.srcObject=stream;video.hidden=false;
      this.dialog.querySelector('[data-camera-stage]').hidden=false;
      this.dialog.querySelector('[data-camera-feedback]').hidden=false;
      this.dialog.querySelector('[data-camera-progress]').hidden=false;
      this.dialog.querySelector('[data-auto-hint]').hidden=false;
      this.feedback({state:'working',message:'Starting the camera…'});
      this.dialog.querySelector('img').hidden=true;
      await video.play();if(!this.current(generation))return;
      if(video.videoWidth && video.videoHeight)this.dialog.querySelector('[data-camera-stage]').style.setProperty('--camera-ratio',video.videoWidth/video.videoHeight);
      this.challenge=new FaceCaptureChallenge({now:this.now,maxGapMs:12000,stableFrames:2,pauseMs:5000});this.deadline=this.now()+30000;
      const cameraGeneration=this.cameraGeneration;
      this.finalStageStarted=false;this.armSessionTimeout(generation,cameraGeneration);
      this.dialog.querySelector('[data-start]').hidden=true;
      this.dialog.querySelector('[data-save]').hidden=true;
      this.dialog.querySelector('[data-retake]').hidden=true;
      this.dialog.querySelector('[data-capture]').hidden=true;
      this.readyUntil=0;this.dialog.querySelector('[data-capture]').disabled=true;void this.loop(generation);
    } catch(error){if(this.current(generation)){this.stopCamera();this.message(error.name==='NotAllowedError'?'Allow camera access and try again.':error.message);this.dialog.querySelector('[data-start]').hidden=false;}}
    finally {if(this.current(generation))this.busy=false;}
  }
  async loop(generation, cameraGeneration=this.cameraGeneration) {
    if(!this.current(generation)||!this.stream||cameraGeneration!==this.cameraGeneration)return;
    const button=this.dialog.querySelector('[data-capture]');
    let frame;
    try {
      if(this.now()>this.deadline)throw Error(this.lastCaptureBlocker||'Camera checks could not finish. Retry camera checks.');
      const video=this.dialog.querySelector('video');
      // Read pixels once. Pose, lighting and any resulting photo must refer to
      // this exact frame, not a video that changes while inference is running.
      if(!(video.videoWidth>0&&video.videoHeight>0)) {
        this.message('Waiting for the camera image…');
        this.timer=this.window.setTimeout(()=>void this.loop(generation,cameraGeneration),150);return;
      }
      frame=this.document.createElement('canvas');const scale=Math.min(1,640/video.videoWidth);
      frame.width=Math.round(video.videoWidth*scale);frame.height=Math.round(video.videoHeight*scale);
      frame.getContext('2d').drawImage(video,0,0,frame.width,frame.height);
      const checkLiveness=this.challenge.step>=2;
      const result=await this.engine.analyze(frame,{embedding:false,liveness:checkLiveness});if(!this.current(generation)||!this.stream||cameraGeneration!==this.cameraGeneration)return;
      const face=result.face?.length===1?result.face[0]:null;
      const lighting=cameraLighting(this.document,frame,face),alignment=assessAlignment(face,frame.width,frame.height,{turning:this.challenge.step===1});
      const base=assessFace(result,frame.width,frame.height,{live:false,embedding:false});
      const trackable=face?.boxScore>=.7&&Number.isFinite(face.rotation?.angle?.yaw);
      const quality=!face?base:!lighting.ready?{...lighting,pause:trackable}:!alignment.ready?{...alignment,pause:trackable}:{...base,pause:!base.ready&&trackable};
      // Let students perform the movement even when a liveness score fluctuates.
      // Capture still needs BOTH completed movement and a passing current score.
      // Once calibrated, follow a clearly detected face through natural turns.
      // Strict portrait alignment/exposure belongs to final capture, not each
      // intermediate pose. Missing/multiple/unclear faces still stop progress.
      const movementInput=this.challenge.step>0?{...base,pause:!base.ready&&trackable}:quality;
      const movement=this.challenge.update(movementInput);
      const live=checkLiveness?assessFace(result,frame.width,frame.height,{embedding:false}):{ready:false,message:'Complete the head movement first.'};
      const angle=assessCaptureAngle(face);
      if(movement.ready&&!this.finalStageStarted) {
        // Reserve time for the final check instead of expiring immediately after a slow turn.
        this.finalStageStarted=true;this.deadline=Math.max(this.deadline,this.now()+15000);
        this.armSessionTimeout(generation,cameraGeneration);
      }
      const assessment={ready:quality.ready&&movement.ready&&live.ready&&angle.ready&&this.consent(),message:!this.consent()?'Confirm consent to continue camera checks.'
        :movement.ready&&!quality.ready?quality.message:movement.ready&&!angle.ready?angle.message:movement.ready&&!live.ready?'Movement complete. '+live.message:movement.message};
      // The return step already confirms stable forward frames; do not add a
      // second countdown that restarts on each fluctuating classifier score.
      const autoReady=assessment.ready;
      this.lastCaptureBlocker=!quality.ready?quality.message:!this.consent()?'Confirm consent to continue camera checks.'
        :movement.ready&&!angle.ready?angle.message:movement.ready&&!live.ready?live.message:'Movement checks could not finish. Follow the head-turn instruction and retry.';
      const step=movement.paused?'Paused · Your steps are saved':!quality.ready&&movement.ready?'Steps saved · Adjust for photo':!quality.ready&&movement.step===0?(!lighting.ready?'Improve lighting':'Fit your face in the oval')
        :autoReady?'Complete · Taking photo':movement.ready&&!angle.ready?'4 of 4 · Adjust head angle':movement.ready?'4 of 4 · Confirming live face':movement.step===1?'2 of 4 · Turn slightly':movement.step===2?'3 of 4 · Face forward':'1 of 4 · Hold still';
      this.feedback({state:autoReady?'ready':movementInput.ready||movement.paused?'working':'adjust',lighting:lighting.label,
        progress:movement.progress,step,
        position:result.face?.length>1?'One person only':alignment.label,
        live:movement.paused?'Paused':!quality.ready?'Adjust first':!movement.ready?'Checking movement':live.ready?'Checks passed':'Not confirmed',message:assessment.ready?'Hold still. Taking your photo automatically…':assessment.message});
      if(movementInput.ready&&movement.step===1)this.dialog.querySelector('[data-guide-label]').textContent=`Turn ${this.challenge.direction===1?'left':'right'} · ${movement.turnPercent||0}%`;
      else if(movementInput.ready&&movement.step===2)this.dialog.querySelector('[data-guide-label]').textContent='Turn detected · Face forward';
      this.readyUntil=autoReady?this.now()+1200:0;
      button.disabled=true;
      if(autoReady) {await this.capture(generation,frame);return;}
      this.timer=this.window.setTimeout(()=>void this.loop(generation,cameraGeneration),150);
    } catch(error){if(this.current(generation)&&cameraGeneration===this.cameraGeneration)this.cameraRetry(error.message);}
    finally {if(frame){frame.width=0;frame.height=0;}}
  }
  cameraRetry(message) {
    this.stopCamera();this.busy=false;this.feedback({state:'adjust',live:'Retry needed',message});
    const start=this.dialog.querySelector('[data-start]');start.hidden=false;start.textContent='Retry camera checks';
  }
  armSessionTimeout(generation,cameraGeneration) {
    this.window.clearTimeout(this.sessionTimer);
    this.sessionTimer=this.window.setTimeout(()=>{
      if(this.current(generation)&&cameraGeneration===this.cameraGeneration)this.cameraRetry(this.lastCaptureBlocker||'Camera checks could not finish. Retry camera checks.');
    },Math.max(0,this.deadline-this.now()));
  }
  resumeCaptureChecks(generation,cameraGeneration,message,{resetMovement=false}={}) {
    if(!this.current(generation)||cameraGeneration!==this.cameraGeneration||!this.stream)return;
    this.window.clearTimeout(this.captureTimer);this.busy=false;this.readyUntil=0;
    if(resetMovement)this.challenge.reset();
    this.lastCaptureBlocker=message;
    if(this.now()>=this.deadline){this.cameraRetry(message);return;}
    this.feedback({state:'working',progress:resetMovement?0:85,live:'Checking again',step:resetMovement?'Fit one face in the oval':'Adjust · Movement steps saved',message});
    this.armSessionTimeout(generation,cameraGeneration);
    this.timer=this.window.setTimeout(()=>void this.loop(generation,cameraGeneration),150);
  }
  async capture(generation,acceptedFrame) {
    if(this.busy||!this.stream||!this.consent()||this.now()>this.readyUntil)return;
    this.busy=true;this.cameraGeneration++;const cameraGeneration=this.cameraGeneration;
    this.window.clearTimeout(this.timer);this.window.clearTimeout(this.sessionTimer);this.dialog.querySelector('[data-capture]').disabled=true;
    this.message('Checking your captured photo…');
    this.captureTimer=this.window.setTimeout(()=>{
      if(this.current(generation)&&cameraGeneration===this.cameraGeneration)this.cameraRetry('Photo checks could not finish. Retry camera checks.');
    },15000);
    let canvas;
    try {
      const video=this.dialog.querySelector('video');canvas=this.document.createElement('canvas');
      const source=acceptedFrame||video;
      const width=acceptedFrame?.width||video.videoWidth,height=acceptedFrame?.height||video.videoHeight;
      const scale=Math.min(1,640/width);canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
      canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
      const result=await this.engine.analyze(canvas);if(!this.current(generation)||cameraGeneration!==this.cameraGeneration)return;
      if(!this.consent())throw Error('Confirm consent, then retry camera checks.');
      const assessment=assessFace(result,canvas.width,canvas.height);
      if(!assessment.ready)return this.resumeCaptureChecks(generation,cameraGeneration,assessment.message,{resetMovement:result.face?.length!==1});
      const lighting=cameraLighting(this.document,canvas,assessment.face),alignment=assessAlignment(assessment.face,canvas.width,canvas.height);
      if(!lighting.ready)return this.resumeCaptureChecks(generation,cameraGeneration,lighting.message);
      if(!alignment.ready)return this.resumeCaptureChecks(generation,cameraGeneration,alignment.message);
      const angle=assessCaptureAngle(assessment.face);if(!angle.ready)return this.resumeCaptureChecks(generation,cameraGeneration,angle.message);
      // Camera inference stays in sensor coordinates. Mirror only the encoded
      // photo so review/upload match the selfie preview without a second CSS flip.
      const portrait=this.document.createElement('canvas');portrait.width=canvas.width;portrait.height=canvas.height;
      try {
        const context=portrait.getContext('2d');context.translate(portrait.width,0);context.scale(-1,1);
        context.drawImage(canvas,0,0,portrait.width,portrait.height);
        this.photo=portrait.toDataURL('image/jpeg',.85);
      } finally {portrait.width=0;portrait.height=0;}
      this.embedding=assessment.face.embedding;this.source='live';this.requestId=crypto.randomUUID();
      this.stopCamera();const image=this.dialog.querySelector('img');image.src=this.photo;image.hidden=false;video.hidden=true;
      this.dialog.querySelector('[data-capture]').hidden=true;
      const save=this.dialog.querySelector('[data-save]');save.hidden=false;save.disabled=false;save.textContent='Use photo';
      this.dialog.querySelector('[data-retake]').hidden=false;
      this.busy=false;this.message('Photo captured. Choose Use photo to finish registration, or Retake.');
    } catch(error){if(this.current(generation)&&cameraGeneration===this.cameraGeneration)this.cameraRetry(error.message);}
    finally{if(canvas){canvas.width=0;canvas.height=0;}if(this.current(generation)&&cameraGeneration===this.cameraGeneration)this.busy=false;}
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
      const result=await this.api.call('submit',{model:FACE_MODEL,consent:FACE_CONSENT,embedding:this.embedding,fileId:this.fileId,
        source:this.source,clientChecksPassed:this.source==='live',requestId:this.requestId});
      if(!this.current(generation))return;
      if(!['ready','approved'].includes(result?.template?.status)) {
        this.dialog.querySelector('[data-save]').hidden=true;this.dialog.querySelector('[data-retake]').hidden=true;
        this.embedding=null;this.photo=null;
        this.message('Your template was saved, but automatic registration is not active on the server yet. Reopen Face Registration after the backend is updated.');return;
      }
      this.dialog.querySelector('[data-save]').hidden=true;this.dialog.querySelector('[data-retake]').hidden=true;
      this.dialog.querySelector('[data-consent-label]').hidden=true;
      this.message(this.source==='existing'?'Face registered from your saved photo. Template ready; no new liveness check was performed.':'Face registered. Your account-linked template is ready.');
      this.embedding=null;this.photo=null;this.notify('Face registered','Your account-linked face template is ready.');
    } catch(error){if(this.current(generation)){this.message(error.message);this.dialog.querySelector('[data-save]').disabled=false;}}
    finally{if(this.current(generation))this.busy=false;}
  }
  stopCamera() {
    this.cameraGeneration=(this.cameraGeneration||0)+1;this.window.clearTimeout(this.timer);this.window.clearTimeout(this.sessionTimer);this.window.clearTimeout(this.captureTimer);this.stream?.getTracks().forEach(track=>track.stop());this.stream=null;this.readyUntil=0;this.lastCaptureBlocker=null;
    if(this.dialog) {
      this.dialog.querySelector('[data-camera-stage]').hidden=true;
      this.dialog.querySelector('[data-camera-feedback]').hidden=true;
      this.dialog.querySelector('[data-camera-progress]').hidden=true;
      this.dialog.querySelector('[data-auto-hint]').hidden=true;
      this.dialog.querySelector('[data-capture]').hidden=true;
      this.dialog.querySelector('[data-capture]').disabled=true;
    }
  }
  close() {
    this.generation++;this.stopCamera();this.busy=false;this.embedding=null;this.photo=null;this.fileId=null;this.registration=null;
    this.engine?.clear?.();this.engine=null;
    this.document.removeEventListener('visibilitychange',this.onHide);
    if(this.dialog){this.dialog.querySelector('video').srcObject=null;this.dialog.querySelector('img').removeAttribute('src');this.dialog.close();this.dialog.remove();this.dialog=null;this.previousFocus?.focus?.();}
  }
  dispose() { this.close(); }
}
