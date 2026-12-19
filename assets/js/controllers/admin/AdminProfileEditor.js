// Local presentation state only. The dashboard retains profile writes and photo processing.
export class AdminProfileEditor {
  constructor({ document, window, can, busy, baseline, setPhoto }) {
    Object.assign(this, { document, window, can, busy, baseline, setPhoto });
    this.photoRevision = 0;
  }
  initialize() {
    this.overview = this.document.querySelector('#adminProfileOverview');
    this.editor = this.document.querySelector('#adminProfileEditor');
    if (!this.overview || !this.editor) return;
    this.openButton = this.document.querySelector('#openAdminProfileEditor');
    this.onOpen = () => this.open();
    this.onCancel = () => this.cancel();
    this.onView = ({ detail }) => {
      if (detail.viewName !== 'profile' && this.editing) this.cancel(false);
    };
    this.cancels = [...this.editor.querySelectorAll('[data-cancel-admin-profile]')];
    this.openButton.addEventListener('click', this.onOpen);
    this.cancels.forEach((button) => button.addEventListener('click', this.onCancel));
    this.window?.addEventListener('presence:viewchange', this.onView);
  }
  show(editing) {
    this.editing = editing;
    this.overview.hidden = editing;
    this.editor.hidden = !editing;
    this.openButton.setAttribute('aria-expanded', String(editing));
  }
  open() {
    if (!this.can() || this.busy() || this.editing || !this.editor) return;
    this.photoRevision++;
    this.show(true);
    this.document.querySelector('#adminDisplayName')?.focus();
  }
  resetDraft() {
    const saved = this.baseline();
    if (!saved) return;
    for (const id of ['adminDisplayName', 'adminProfileBirthday', 'adminProfilePhone']) {
      const field = this.document.querySelector('#' + id);
      if (field) field.value = saved[id] || '';
    }
    const file = this.document.querySelector('#adminProfilePhoto');
    if (file) file.value = '';
    this.setPhoto(saved.photo || '');
  }
  cancel(focus = true) {
    if (!this.editing || this.busy()) return;
    this.photoRevision++;
    this.resetDraft();
    this.show(false);
    if (focus) this.openButton.focus();
  }
  saved() {
    if (!this.editor) return;
    this.photoRevision++;
    const file = this.document.querySelector('#adminProfilePhoto');
    if (file) file.value = '';
    this.show(false);
  }
  dispose() {
    this.photoRevision++;
    this.openButton?.removeEventListener('click', this.onOpen);
    this.cancels?.forEach((button) => button.removeEventListener('click', this.onCancel));
    this.window?.removeEventListener('presence:viewchange', this.onView);
  }
}
