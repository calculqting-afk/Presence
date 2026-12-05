import { ControllerScope } from '../../core/shared/ControllerScope.js';

// Keep optional registration modules off the initial sign-in dependency path.
export class LazyRegistrationController {
  constructor({
    document = globalThis.document,
    create,
    prepare = () => Promise.resolve(),
    onError = () => {},
  } = {}) {
    Object.assign(this, { document, create, prepare, onError });
    this.scope = new ControllerScope();
  }

  initialize() {
    if (this.disposed || !this.scope.initialize()) return;
    for (const [selector, dialog] of [
      ['#openRegistration', 'registrationDialog'],
      ['#openRegistrationStatus', 'statusDialog'],
    ]) {
      this.scope.listen(this.document.querySelector(selector), 'click', () => this.open(dialog));
    }
  }

  load() {
    if (this.disposed) return Promise.reject(Error('Registration page closed.'));
    if (this.controller) return Promise.resolve(this.controller);
    return (this.pending ||= Promise.resolve()
      .then(() => this.create())
      .then((controller) => {
        if (this.disposed) {
          controller.dispose();
          throw Error('Registration page closed.');
        }
        try {
          controller.initialize();
        } catch (error) {
          controller.dispose();
          throw error;
        }
        this.controller = controller;
        return controller;
      })
      .finally(() => {
        this.pending = null;
      }));
  }

  async open(dialog) {
    const intent = (this.intent = {});
    const button = this.document.querySelector(
      dialog === 'registrationDialog' ? '#openRegistration' : '#openRegistrationStatus'
    );
    button?.setAttribute('aria-busy', 'true');
    try {
      if (dialog === 'registrationDialog') await this.prepare();
      const controller = await this.load();
      if (!this.disposed && this.intent === intent) controller.open(controller[dialog]);
    } catch {
      if (!this.disposed && this.intent === intent)
        this.onError('Unable to open registration', 'Check your connection and try again.');
    } finally {
      button?.removeAttribute('aria-busy');
    }
  }

  async completeApprovedRegistration(input) {
    return (await this.load()).completeApprovedRegistration(input);
  }

  dispose() {
    this.disposed = true;
    this.scope.dispose();
    this.controller?.dispose();
  }
}
