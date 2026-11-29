import { assessFace } from '../../core/accounts/FaceEnrollmentPolicy.js';

let loading;
export class FaceRecognitionEngine {
  static load() {
    return loading ||= import('../../../vendor/human/human.esm.js').then(async ({ Human }) => {
      const human = new Human({ backend:'webgl', modelBasePath:new URL('../../../vendor/human/models/',import.meta.url).href,
        cacheModels:false, cacheSensitivity:0, async:false, warmup:'none', debug:false,
        face:{enabled:true,detector:{rotation:true,maxDetected:2,minConfidence:.7,return:false,skipFrames:0,skipTime:0},
          mesh:{enabled:true},iris:{enabled:false},description:{enabled:true,skipFrames:0,skipTime:0},emotion:{enabled:false},
          antispoof:{enabled:true,skipFrames:0,skipTime:0},liveness:{enabled:true,skipFrames:0,skipTime:0}},
        body:{enabled:false},hand:{enabled:false},object:{enabled:false},segmentation:{enabled:false},gesture:{enabled:false} });
      await human.load(); await human.init();
      if (human.models.stats().numLoadedModels !== 5) {
        human.models.reset();
        throw Error('Face checks could not load completely. Check your connection and retry.');
      }
      return new FaceRecognitionEngine(human);
    }).catch(error=>{loading=null;throw error;});
  }
  constructor(human) { this.human=human; this.queue=Promise.resolve(); }
  analyze(input, { embedding = true, liveness = true } = {}) {
    // One inference at a time, including when a dialog was closed mid-inference.
    const run=this.queue.then(async()=>{
      // Preview needs pose and liveness, not a new identity template every frame.
      // Explicitly restore description for captures and stored-photo preparation.
      const result=await this.human.detect(input,{face:{description:{enabled:embedding},antispoof:{enabled:liveness},liveness:{enabled:liveness}}});
      return { face:result.face.map(face=>({box:[...face.box],boxScore:face.boxScore,faceScore:face.faceScore,
        real:face.real,live:face.live,rotation:face.rotation,embedding:face.embedding ? [...face.embedding] : []})) };
    });
    this.queue=run.catch(()=>{});return run;
  }
  async reference(imageDataUrl, document=globalThis.document) {
    const image=document.createElement('img'); image.src=imageDataUrl; await image.decode();
    const result=await this.analyze(image,{liveness:false});
    const assessment=assessFace(result,image.naturalWidth,image.naturalHeight,{live:false});
    if(!assessment.ready)throw Error('Registered photo needs review: '+assessment.message);
    return assessment.face.embedding;
  }
  clear() {
    this.queue=this.queue.then(()=>{
      this.human.result.face=[];
      const image=this.human.process;
      if(image?.canvas)image.canvas.width=0;
      if(image?.tensor && !image.tensor.isDisposedInternal)this.human.tf.dispose(image.tensor);
      if(image){image.tensor=null;image.canvas=null;}
    });
  }
}
