import { FACE_MODEL, FACE_CONSENT } from '../../core/accounts/FaceEnrollmentPolicy.js';
import { FaceRecognitionEngine } from './FaceRecognitionEngine.js';
import { FaceEnrollmentApi } from './FaceEnrollmentApi.js';

export class FaceEnrollmentReviewController {
  constructor({document=globalThis.document,window=globalThis.window,getUser,requireRecent,api=new FaceEnrollmentApi({getUser}),loadEngine=()=>FaceRecognitionEngine.load(),now=Date.now}={}) {
    Object.assign(this,{document,window,getUser,requireRecent,api,loadEngine,now});this.generation=0;this.cooldowns={};this.cache=new Map();
    this.onSignOut=()=>{this.invalidate();this.close();};this.window.addEventListener?.('presence:device-signing-out',this.onSignOut);
  }
  valid(generation) {
    if(this.dialog && this.getUser()?.uid!==this.actorUid){this.invalidate();this.close();this.cooldowns={};this.limitActor=null;}
    return this.dialog && generation===this.generation;
  }
  async open(student) {
    this.close();const generation=this.generation;this.actorUid=this.getUser()?.uid;
    if(this.limitActor!==this.actorUid){this.invalidate();this.cooldowns={};}this.limitActor=this.actorUid;
    if(!student?.uid||!this.actorUid)return;
    this.student=student;const dialog=this.document.createElement('dialog');dialog.className='face-enrollment-dialog face-enrollment-review';dialog.setAttribute('aria-label','Manage face registration');
    dialog.innerHTML=`<header><div><span class="face-enrollment-eyebrow">STUDENT FACE</span><h2>Face registration</h2></div><button type="button" class="outline-button" data-close aria-label="Close face registration">×</button></header>
      <div class="face-review-content"><div class="face-review-overview"><div class="face-review-photo"><img alt="Student’s registered face" hidden></div>
      <section class="face-review-info"><p data-student class="face-review-student"></p><span data-badge class="face-review-badge" hidden></span><p data-status role="status" aria-live="polite"></p>
      <p class="face-enrollment-note" data-note>Saved photos do not confirm liveness.</p>
      <label data-permission-label hidden><input type="checkbox" data-permission>I have the student’s consent to prepare this photo.</label>
      <button type="button" class="primary-button" data-prepare hidden>Prepare existing photo</button></section></div>
      <details class="face-review-exceptions" data-exceptions hidden><summary data-exception-title>Report a registration issue</summary>
      <p class="face-enrollment-note">Suspension keeps the saved photo. Use Reset face registration for a replacement photo.</p>
      <label data-confirm-label hidden><input type="checkbox" data-confirm><span data-confirm-text>I checked the reported issue.</span></label>
      <label data-reason-label hidden><span data-reason-title>Reason for suspension</span><textarea data-reason maxlength="500" placeholder="Briefly explain the issue"></textarea></label>
      <div class="face-enrollment-actions"><button type="button" class="primary-button" data-approve hidden>Verify identity</button>
      <button type="button" class="outline-button face-review-danger" data-decline hidden>Suspend face registration</button></div></details></div>
      <footer class="face-review-footer"><span class="face-enrollment-note" data-freshness></span><button type="button" class="outline-button" data-refresh>Refresh</button><button type="button" class="outline-button" data-retry hidden>Retry</button><button type="button" class="primary-button" data-done>Done</button></footer>`;
    dialog.querySelector('[data-student]').textContent=[student.firstName,student.middleName,student.lastName].filter(Boolean).join(' ')+' · '+student.accountId;
    this.dialog=dialog;this.previousFocus=this.document.activeElement;this.document.body.append(dialog);
    dialog.querySelector('[data-close]').onclick=()=>this.close();dialog.addEventListener('cancel',event=>{event.preventDefault();this.close();});
    dialog.querySelector('[data-done]').onclick=()=>this.close();
    dialog.querySelector('[data-prepare]').onclick=()=>void this.prepare(generation);
    dialog.querySelector('[data-approve]').onclick=()=>void this.review(generation,'approved');
    dialog.querySelector('[data-decline]').onclick=()=>void this.review(generation,'declined');
    dialog.querySelector('[data-retry]').onclick=()=>void this.load(generation,false,true);
    dialog.querySelector('[data-refresh]').onclick=()=>void this.load(generation,false,true);
    dialog.showModal();await this.load(generation);
  }
  message(text) {this.dialog?.querySelector('[data-status]') && (this.dialog.querySelector('[data-status]').textContent=text);}
  invalidate(uid,close=false) {
    for(const key of uid?[uid]:[...this.cache.keys()]){const entry=this.cache.get(key);if(entry)this.window.clearTimeout(entry.timer);this.cache.delete(key);}
    if(close&&this.dialog&&(!uid||this.student?.uid===uid))this.close();
  }
  remember(uid,state,photo) {
    this.invalidate(uid);const entry={state,photo,at:this.now()};this.cache.set(uid,entry);
    entry.timer=this.window.setTimeout(()=>{if(this.cache.get(uid)===entry)this.invalidate(uid);},60000);
    while(this.cache.size>2)this.invalidate(this.cache.keys().next().value);
    return entry;
  }
  remaining(operation){return Math.max(0,Math.ceil(((this.cooldowns[operation]||0)-this.now())/1000));}
  retry(generation) {
    this.window.clearTimeout(this.retryTimer);this.retryTimer=null;if(!this.valid(generation))return;
    const seconds=this.remaining('view'),button=this.dialog.querySelector('[data-retry]');button.hidden=false;button.disabled=this.busy||seconds>0;button.textContent=seconds?`Retry (${seconds}s)`:'Retry';
    if(seconds){this.viewLimited=true;this.message(`Viewing limit reached. Retry in ${seconds} seconds.`);this.retryTimer=this.window.setTimeout(()=>this.retry(generation),1000);}
    else if(this.viewLimited){this.viewLimited=false;this.message('Viewing is available again. Select Retry to load this registration.');}
  }
  failure(error,operation='view') {
    if(error.status===429){this.cooldowns[operation]=this.now()+Math.max(1,Math.min(3600,Number(error.retryAfterSeconds)||60))*1000;this.message(`${operation==='view'?'Viewing':operation==='submit'?'Saving':'Review'} limit reached. Try again in ${this.remaining(operation)} seconds.`);}
    else this.message(error.message);
  }
  async load(generation,afterAction=false,force=false) {
    if(!this.valid(generation)||this.busy&&!afterAction)return;
    const uid=this.student.uid;
    if(force||afterAction)this.invalidate(uid);
    const cached=this.cache.get(uid),reuse=cached&&this.now()-cached.at>=0&&this.now()-cached.at<60000;
    if(!reuse&&this.remaining('view')){this.retry(generation);return;}
    this.window.clearTimeout(this.retryTimer);this.retryTimer=null;this.dialog.querySelector('[data-retry]').hidden=true;
    for(const key of ['prepare','permission-label','confirm-label','reason-label','approve','decline','exceptions','badge'])this.dialog.querySelector(`[data-${key}]`).hidden=true;
    this.photo=null;this.template=null;const image=this.dialog.querySelector('img');image.removeAttribute('src');image.hidden=true;
    this.message('Loading registered photo…');this.busy=true;this.dialog.querySelector('[data-refresh]').disabled=true;this.dialog.querySelector('[data-freshness]').textContent='';
    try {
      const state=reuse?cached.state:await this.api.call('read',{studentUid:uid});if(!this.valid(generation))return;
      if(!state.registered)throw Error('This student has no saved registration photo.');
      const photo=reuse?cached.photo:await this.api.call('reference',{studentUid:uid});if(!this.valid(generation))return;
      if(state.fileId&&state.fileId!==photo.fileId)throw Error('Registered photo changed. Refresh to load its latest template.');
      if(!reuse)this.remember(uid,state,photo);
      const checkedAt=new Date(reuse?cached.at:this.cache.get(uid).at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
      this.dialog.querySelector('[data-freshness]').textContent=reuse?`Recent check · cached up to 60s · ${checkedAt}`:`Checked at ${checkedAt}`;
      this.photo=photo;this.template=state.template;
      const image=this.dialog.querySelector('img');image.src=photo.image;image.hidden=false;
      const status=state.template?.status,preparable=!state.template||status==='pending';
      const reviewable=['pending','ready','approved','declined'].includes(status);
      const complete=['ready','approved'].includes(status),details=this.dialog.querySelector('[data-exceptions]'),badge=this.dialog.querySelector('[data-badge]');
      badge.hidden=false;badge.dataset.state=complete?'ready':status==='declined'?'suspended':'pending';badge.textContent=complete?'Template ready':status==='declined'?'Suspended':'Needs preparation';
      details.hidden=!reviewable;details.open=reviewable&&!complete;
      this.dialog.querySelector('[data-exception-title]').textContent=complete?'Report a registration issue':'Review registration';
      this.dialog.querySelector('[data-confirm-text]').textContent=complete?'I checked the reported issue.':'I checked this student’s identity or registration issue.';
      this.dialog.querySelector('[data-reason-title]').textContent=complete?'Reason for suspension':'Review reason';
      this.dialog.querySelector('[data-prepare]').hidden=!preparable;
      this.dialog.querySelector('[data-permission-label]').hidden=!preparable;
      this.dialog.querySelector('[data-confirm-label]').hidden=!reviewable;
      this.dialog.querySelector('[data-reason-label]').hidden=!reviewable;
      this.dialog.querySelector('[data-approve]').hidden=!reviewable||['ready','approved'].includes(status);
      this.dialog.querySelector('[data-decline]').hidden=!reviewable||status==='declined';
      this.dialog.querySelector('[data-note]').textContent=complete?'No further verification is needed.':'Saved photos do not confirm liveness.';
      this.message(status==='approved'?'Face registered. Identity verified.':status==='ready'?'Face registered. Template ready.':status==='pending'?'Finish preparing this saved photo.':status==='declined'?'Face registration suspended. Review the issue before restoring it.':'Photo saved. Confirm consent to prepare its template.');
    } catch(error){if(this.valid(generation)){this.invalidate(uid);this.failure(error);this.dialog.querySelector('[data-retry]').hidden=false;}}
    finally{if(this.valid(generation)){this.busy=false;this.dialog.querySelector('[data-refresh]').disabled=false;if(!this.dialog.querySelector('[data-retry]').hidden)this.retry(generation);}}
  }
  async descriptor(generation) {
    this.message('Checking registered photo quality…');const engine=await this.loadEngine();if(!this.valid(generation))return;this.engine=engine;
    const embedding=await engine.reference(this.photo.image,this.document);if(!this.valid(generation))return;
    return embedding;
  }
  async prepare(generation) {
    if(!this.valid(generation)||this.busy||!this.photo)return;
    if(this.remaining('submit')){this.message(`Saving limit reached. Try again in ${this.remaining('submit')} seconds.`);return;}
    if(!this.dialog.querySelector('[data-permission]').checked){this.message('Confirm the student’s consent first.');return;}
    this.invalidate(this.student.uid);
    this.busy=true;
    try {
      const embedding=await this.descriptor(generation);if(!embedding)return;
      const requestId=this.prepareRequestId ||= crypto.randomUUID();
      await this.api.call('submit',{studentUid:this.student.uid,source:'existing',embedding,model:FACE_MODEL,consent:FACE_CONSENT,fileId:this.photo.fileId,requestId});
      if(this.valid(generation))await this.load(generation,true);
    } catch(error){if(this.valid(generation))this.failure(error,'submit');}
    finally{if(this.valid(generation))this.busy=false;}
  }
  async review(generation,status) {
    if(!this.valid(generation)||this.busy||!this.photo||!this.template)return;
    if(status==='approved'&&['ready','approved'].includes(this.template.status)){this.message('Template already ready. Further verification is not required.');return;}
    if(this.remaining('review')){this.message(`Review limit reached. Try again in ${this.remaining('review')} seconds.`);return;}
    const reason=this.dialog.querySelector('[data-reason]').value.trim();
    if(!this.dialog.querySelector('[data-confirm]').checked||reason.length<5){this.message('Confirm identity and enter a reason of at least five characters.');return;}
    this.invalidate(this.student.uid);
    this.busy=true;
    try {
      const referenceEmbedding=status==='approved'?await this.descriptor(generation):undefined;
      if(!this.valid(generation))return;
      // The existing password confirmation uses a backdrop div. Release the
      // native top layer while it runs so the password prompt is reachable.
      this.dialog.close();
      try { await this.requireRecent(); }
      finally { if(this.valid(generation))this.dialog.showModal(); }
      if(!this.valid(generation))return;
      await this.api.call('review',{studentUid:this.student.uid,status,reason,identityConfirmed:true,requestId:this.template.requestId,referenceEmbedding});
      if(this.valid(generation))await this.load(generation,true);
    } catch(error){if(this.valid(generation))this.failure(error,'review');}
    finally{if(this.valid(generation))this.busy=false;}
  }
  close() {
    this.window.clearTimeout(this.retryTimer);this.retryTimer=null;this.viewLimited=false;
    this.generation++;this.busy=false;this.prepareRequestId=null;this.photo=null;this.template=null;this.student=null;
    this.engine?.clear?.();this.engine=null;
    if(this.dialog){this.dialog.querySelector('img').removeAttribute('src');this.dialog.close();this.dialog.remove();this.dialog=null;this.previousFocus?.focus?.();}
  }
  dispose(){this.invalidate();this.close();this.cooldowns={};this.limitActor=null;this.window.removeEventListener?.('presence:device-signing-out',this.onSignOut);}
}
