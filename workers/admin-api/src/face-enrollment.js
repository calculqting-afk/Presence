import { SafeError } from './firebase.js';
import { ResetService, isSuperAuthority } from './service.js';
import { FACE_MODEL, FACE_CONSENT, validFaceEmbedding } from '../../../assets/js/core/accounts/FaceEnrollmentPolicy.js';

const summary = template => template ? {...Object.fromEntries(['status','model','source','requestId','submittedAt','readyAt','enrollmentMode','verificationLevel','clientChecksPassed','reviewedAt','reviewerName','reason','migrationVersion','migrationBasis','legacyConsentInferred','migratedBy','migratedAt'].map(key=>[key,template[key] ?? null])),identityVerified:template.status==='approved'} : null;
export class FaceEnrollmentService {
  constructor(db, { now=Date.now, reference, id=()=>crypto.randomUUID() }={}) { Object.assign(this,{db,now,reference,id}); }
  async access(claims, body, recent=false) {
    const actor=await new ResetService(this.db,this.now).authenticate(claims,recent);
    const profile=await this.db.get('students/'+claims.sub);
    const admin=isSuperAuthority(claims,actor) || profile?.active===true && ['head_admin','student_manager'].includes(profile.role);
    const uid=body.studentUid || claims.sub;
    if (typeof uid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new SafeError(400,'Choose a student.');
    if (!admin && (uid!==claims.sub || profile?.active!==true || !['student',undefined].includes(profile.role)
      || profile.mustChangePassword===true || profile.passwordResetRequired===true)) throw new SafeError(403,'An active student account or student-management permission is required.');
    return {uid,admin,actor,profile};
  }
  async read(claims,body) {
    const {uid}=await this.access(claims,body);
    const [registration,template]=await Promise.all([this.db.get('faceRegistrations/'+uid),this.db.get('faceTemplates/'+uid)]);
    const current=registration?.registered===true && registration.driveFileId;
    return { registered:Boolean(current), fileId:current?registration.driveFileId:null,
      template:current && template?.driveFileId===registration.driveFileId && template.model===FACE_MODEL ? summary(template) : null };
  }
  async photo(claims,body) {
    const {uid}=await this.access(claims,body);
    const registration=await this.db.get('faceRegistrations/'+uid);
    if (!registration?.registered || !registration.driveFileId) throw new SafeError(409,'Register a photo first.');
    return this.loadPhoto(uid,registration.driveFileId);
  }
  async loadPhoto(uid,fileId) {
    if (!this.reference) throw new SafeError(503,'Private face-photo access is awaiting backend setup.');
    const image=await this.reference(uid,fileId);
    if (typeof image!=='string'||image.length>1500000||!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(image)) throw new SafeError(503,'Registered photo could not be retrieved. Ask an administrator to check Drive access.');
    return {image,fileId};
  }
  async submit(claims,body) {
    const access=await this.access(claims,body);
    if (body.model!==FACE_MODEL || !validFaceEmbedding(body.embedding) || body.consent!==FACE_CONSENT
      || !['live','existing'].includes(body.source) || typeof body.fileId!=='string'
      || !/^[a-f0-9-]{36}$/.test(body.requestId||'')) throw new SafeError(400,'A supported face template and consent are required.');
    if (body.source==='live' && body.clientChecksPassed!==true) throw new SafeError(400,'Complete the live capture checks first.');
    let result;
    await this.db.transaction(async get=>{
      const registration=await get('faceRegistrations/'+access.uid),previous=await get('faceTemplates/'+access.uid);
      const profile=await get('students/'+access.uid);
      if (profile?.active!==true || profile.passwordResetRequired===true || profile.mustChangePassword===true) throw new SafeError(403,'An active unrestricted student account is required.');
      if (!registration?.registered || registration.driveFileId!==body.fileId) throw new SafeError(409,'The registered photo changed. Refresh before submitting.');
      const samePhoto=previous?.driveFileId===body.fileId;
      if(samePhoto && previous.status==='declined')throw new SafeError(409,'Face registration is suspended. Ask an administrator to reset it or resolve the exception.');
      if (samePhoto && previous.model===FACE_MODEL && previous.requestId===body.requestId && ['ready','approved'].includes(previous.status)) { result=summary(previous);return []; }
      if (samePhoto && previous.model===FACE_MODEL && ['ready','approved'].includes(previous.status)) throw new SafeError(409,'This photo already has a ready or verified template.');
      const template={studentUid:access.uid,driveFileId:body.fileId,embedding:body.embedding,model:FACE_MODEL,
        status:'ready',readyAt:new Date(this.now()),enrollmentMode:'automatic',identityVerified:false,
        source:body.source,clientChecksPassed:body.source==='live',
        verificationLevel:'client-assessed-academic',consentVersion:FACE_CONSENT,submittedBy:claims.sub,
        submittedAt:new Date(this.now()),requestId:body.requestId};
      result=summary(template);
      return [this.db.write('faceTemplates/'+access.uid,template)];
    });
    return {template:result};
  }
  async review(claims,body) {
    const access=await this.access(claims,body,true);
    if (!access.admin) throw new SafeError(403,'Student-management permission is required.');
    if (!['approved','declined'].includes(body.status) || typeof body.reason!=='string' || body.reason.trim().length<5 || body.reason.length>500
      || body.identityConfirmed!==true || typeof body.requestId!=='string') throw new SafeError(400,'Confirm the student identity and enter a review reason (5–500 characters).');
    if (body.status==='approved' && !validFaceEmbedding(body.referenceEmbedding)) throw new SafeError(400,'Check the registered reference photo before approval.');
    let result;
    await this.db.transaction(async get=>{
      const registration=await get('faceRegistrations/'+access.uid),template=await get('faceTemplates/'+access.uid),profile=await get('students/'+access.uid),reviewer=await get('students/'+claims.sub);
      if (!isSuperAuthority(claims,access.actor) && !(reviewer?.active===true && ['head_admin','student_manager'].includes(reviewer.role))) throw new SafeError(403,'Student-management permission is required.');
      if (profile?.active!==true || !registration?.registered || registration.driveFileId!==template?.driveFileId
        || template?.requestId!==body.requestId || template.model!==FACE_MODEL) throw new SafeError(409,'The photo or template changed. Reopen the review.');
      if (!['pending','ready','approved','declined'].includes(template.status) || template.status===body.status) throw new SafeError(409,'This registration was already reviewed.');
      if(body.status==='approved'&&template.status==='ready')throw new SafeError(409,'Template already ready. Further verification is not required.');
      const actorName=[access.profile?.firstName,access.profile?.middleName,access.profile?.lastName].filter(Boolean).join(' ') || access.actor.displayName || 'School administrator';
      const patch={status:body.status,identityVerified:body.status==='approved',reviewedAt:new Date(this.now()),reviewerUid:claims.sub,reviewerName:actorName,reason:body.reason.trim()};
      result=summary({...template,...patch});
      return [this.db.write('faceTemplates/'+access.uid,{...patch,...(body.status==='approved'?{embedding:body.referenceEmbedding}:{})},{merge:true,exists:true}),
        this.db.write('faceEnrollmentReviews/'+this.id(),{studentUid:access.uid,requestId:template.requestId,driveFileId:template.driveFileId,...patch},{exists:false})];
    });
    return {template:result};
  }
}
