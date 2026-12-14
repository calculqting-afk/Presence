// Render only permitted actions; authorization remains in action handlers/backend.
export class StudentActionsPresenter {
  constructor({ can, escapeHtml }) {
    this.can = can;
    this.escapeHtml = escapeHtml;
  }
  render({ uid, hasFaceRegistration, profile = false }) {
    const id = this.escapeHtml(uid);
    const button = (permission, attribute, label, classes) =>
      this.can(permission)
        ? `<button class="${classes}" type="button" ${attribute}="${id}">${label}</button>`
        : '';
    const standard = profile ? 'outline-button' : 'small-button';
    const actions = [
      profile
        ? button('editStudents', 'data-edit-student', 'Edit information', 'primary-button')
        : button('viewStudents', 'data-view-student', 'Profile', standard),
      hasFaceRegistration && profile
        ? button('resetFace', 'data-review-face', 'Manage face registration', standard)
        : '',
      hasFaceRegistration
        ? button(
            'resetFace',
            'data-reset-face',
            profile ? 'Reset face registration' : 'Reset face',
            profile ? standard : 'small-button danger'
          )
        : profile
          ? button('resetFace', 'data-reset-face', 'Check for leftover photo', standard)
          : '',
      button('changePasswords', 'data-password-student', 'Reset password', standard),
      button('correctStudentId', 'data-correct-student-id', 'Correct ID', standard),
      button(
        'deleteStudents',
        'data-delete-student',
        'Clear account',
        profile ? 'small-button danger modal-danger-button' : 'small-button danger'
      ),
    ];
    if (profile) return actions.join('');
    const secondary = actions.slice(1).join('');
    return `${actions[0]}${secondary ? `<details class="admin-student-account-actions"><summary>Account actions</summary><div>${secondary}</div></details>` : ''}`;
  }
}
