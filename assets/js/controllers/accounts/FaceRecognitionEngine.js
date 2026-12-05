let loading;
export class FaceRecognitionEngine {
  static load() {
    return (loading ||= import('../../../vendor/human/human.esm.js')
      .then(async ({ Human }) => {
        const human = new Human({
          backend: 'webgl',
          modelBasePath: new URL('../../../vendor/human/models/', import.meta.url).href,
          cacheModels: false,
          cacheSensitivity: 0,
          async: false,
          warmup: 'none',
          debug: false,
          face: {
            enabled: true,
            detector: {
              rotation: true,
              maxDetected: 2,
              minConfidence: 0.7,
              return: false,
              skipFrames: 0,
              skipTime: 0,
            },
            mesh: { enabled: true },
            iris: { enabled: false },
            description: { enabled: false, skipFrames: 0, skipTime: 0 },
            emotion: { enabled: false },
            antispoof: { enabled: true, skipFrames: 0, skipTime: 0 },
            liveness: { enabled: true, skipFrames: 0, skipTime: 0 },
          },
          body: { enabled: false },
          hand: { enabled: false },
          object: { enabled: false },
          segmentation: { enabled: false },
          gesture: { enabled: false },
        });
        await human.load();
        await human.init();
        if (human.models.stats().numLoadedModels !== 4) {
          human.models.reset();
          throw Error('Face checks could not load completely. Check your connection and retry.');
        }
        return new FaceRecognitionEngine(human);
      })
      .catch((error) => {
        loading = null;
        throw error;
      }));
  }
  constructor(human) {
    this.human = human;
    this.queue = Promise.resolve();
  }
  analyze(input, { liveness = true } = {}) {
    // One inference at a time, including when a dialog was closed mid-inference.
    const run = this.queue.then(async () => {
      // Local capture uses face pose and liveness only.
      // Keep descriptor generation disabled for every call.
      const result = await this.human.detect(input, {
        face: {
          description: { enabled: false },
          antispoof: { enabled: liveness },
          liveness: { enabled: liveness },
        },
      });
      return {
        face: result.face.map((face) => ({
          box: [...face.box],
          boxScore: face.boxScore,
          faceScore: face.faceScore,
          real: face.real,
          live: face.live,
          rotation: face.rotation,
        })),
      };
    });
    this.queue = run.catch(() => {});
    return run;
  }
  clear() {
    this.queue = this.queue.then(() => {
      this.human.result.face = [];
      const image = this.human.process;
      if (image?.canvas) image.canvas.width = 0;
      if (image?.tensor && !image.tensor.isDisposedInternal) this.human.tf.dispose(image.tensor);
      if (image) {
        image.tensor = null;
        image.canvas = null;
      }
    });
  }
}
