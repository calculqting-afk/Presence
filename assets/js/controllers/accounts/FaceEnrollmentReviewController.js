import { FACE_MODEL, FACE_CONSENT } from '../../core/accounts/FaceEnrollmentPolicy.js';
import { FaceRecognitionEngine } from './FaceRecognitionEngine.js';
import { FaceEnrollmentApi } from './FaceEnrollmentApi.js';

export class FaceEnrollmentReviewController {
  constructor({document=globalThis.document,getUser,requireRecent,api=new FaceEnrollmentApi({getUser}),loadEngine=()=>FaceRecognitionEngine.load()}={}) {
    Object.assign(this,{document,getUser,requireRecent,api,loadEngine});this.generation=0;
  }
  valid(generation) {
    if(this.dialog && this.getUser()?.uid!==this.actorUid)this.close();
    return this.dialog && generation===this.generation;
  }
  async open(student) {
    this.close();const generation=this.generation;this.actorUid=this.getUser()?.uid;
    if(!student?.uid||!this.actorUid)return;
    this.student=student;const dialog=this.document.createElement('dialog');dialog.className='face-enrollment-dialog';dialog.setAttribute('aria-label','Review face registration');
    dialog.innerHTML=`<header><h2>Review registered face</h2><button type="button" class="outline-button" data-close aria-label="Close face review">×</button></header>
      <p data-student></p><img alt="Student’s registered face" hidden><p data-status role="status" aria-live="polite"></p>
      <p class="face-enrollment-note">Compare this photo with the student in person or a trusted school reference. A stored photo cannot prove liveness.</p>
      <label><input type="checkbox" data-confirm>I verified this student’s identity and confirmed permission to prepare their face template.</label>
      <label>Review reason<textarea data-reason maxlength="500" placeholder="How did you verify the identity?"></textarea></label>
      <div class="face-enrollment-actions"><button type="button" class="outline-button" data-prepare hidden>Prepare existing photo</button>
      <button type="button" class="primary-button" data-approve hidden>Approve face template</button>
      <button type="button" class="outline-button" data-decline hidden>Decline</button></div>`;
    dialog.querySelector('[data-student]').textContent=[student.firstName,student.middleName,student.lastName].filter(Boolean).join(' ')+' · '+student.accountId;
    this.dialog=dialog;this.previousFocus=this.document.activeElement;this.document.body.append(dialog);
    dialog.querySelector('[data-close]').onclick=()=>this.close();dialog.addEventListener('cancel',event=>{event.preventDefault();this.close();});
    dialog.querySelector('[data-prepare]').onclick=()=>void this.prepare(generation);
    dialog.querySelector('[data-approve]').onclick=()=>void this.review(generation,'approved');
    dialog.querySelector('[data-decline]').onclick=()=>void this.review(generation,'declined');
    this.onHide=()=>{if(this.document.hidden)this.close();};
    this.document.addEventListener('visibilitychange',this.onHide);
    dialog.showModal();await this.load(generation);
  }
  message(text) {this.dialog?.querySelector('[data-status]') && (this.dialog.querySelector('[data-status]').textContent=text);}
  async load(generation) {
    this.message('Loading registered photo…');this.busy=true;
    try {
      const state=await this.api.call('read',{studentUid:this.student.uid});if(!this.valid(generation))return;
      if(!state.registered)throw Error('This student has no saved registration photo.');
      const photo=await this.api.call('reference',{studentUid:this.student.uid});if(!this.valid(generation))return;
      this.photo=photo;this.template=state.template;
      const image=this.dialog.querySelector('img');image.src=photo.image;image.hidden=false;
      this.dialog.querySelector('[data-prepare]').hidden=Boolean(state.template && ['pending','approved'].includes(state.template.status));
      this.dialog.querySelector('[data-approve]').hidden=state.template?.status!=='pending';
      this.dialog.querySelector('[data-decline]').hidden=state.template?.status!=='pending';
      this.message(state.template?.status==='approved'?'Approved. Reset face registration to replace it.':state.template?.status==='pending'?'Awaiting identity review.':state.template?.status==='declined'?'Previously declined. Prepare the photo again only after resolving the review reason.':'Existing photo has no recognition template yet.');
    } catch(error){if(this.valid(generation))this.message(error.message);}
    finally{if(this.valid(generation))this.busy=false;}
  }
  async descriptor(generation) {
    this.message('Checking registered photo quality…');const engine=await this.loadEngine();if(!this.valid(generation))return;this.engine=engine;
    const embedding=await engine.reference(this.photo.image,this.document);if(!this.valid(generation))return;
    return embedding;
  }
  async prepare(generation) {
    if(this.busy)return;
    if(!this.dialog.querySelector('[data-confirm]').checked){this.message('Confirm identity and permission first.');return;}
    this.busy=true;
    try {
      const embedding=await this.descriptor(generation);if(!embedding)return;
      const requestId=this.prepareRequestId ||= crypto.randomUUID();
      await this.api.call('submit',{studentUid:this.student.uid,source:'existing',embedding,model:FACE_MODEL,consent:FACE_CONSENT,fileId:this.photo.fileId,requestId});
      if(this.valid(generation))await this.load(generation);
    } catch(error){if(this.valid(generation))this.message(error.message);}
    finally{if(this.valid(generation))this.busy=false;}
  }
  async review(generation,status) {
    if(this.busy)return;
    const reason=this.dialog.querySelector('[data-reason]').value.trim();
    if(!this.dialog.querySelector('[data-confirm]').checked||reason.length<5){this.message('Confirm identity and enter a reason of at least five characters.');return;}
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
      if(this.valid(generation))await this.load(generation);
    } catch(error){if(this.valid(generation))this.message(error.message);}
    finally{if(this.valid(generation))this.busy=false;}
  }
  close() {
    this.generation++;this.busy=false;this.prepareRequestId=null;this.photo=null;this.template=null;this.student=null;
    this.engine?.clear?.();this.engine=null;
    this.document.removeEventListener('visibilitychange',this.onHide);
    if(this.dialog){this.dialog.querySelector('img').removeAttribute('src');this.dialog.close();this.dialog.remove();this.dialog=null;this.previousFocus?.focus?.();}
  }
  dispose(){this.close();}
}
