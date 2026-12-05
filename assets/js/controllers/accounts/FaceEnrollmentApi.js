import { PasswordResetApi } from './PasswordResetApi.js';
export class FaceEnrollmentApi {
  constructor({ api, getUser } = {}) {
    Object.assign(this, { api, getUser });
  }
  call(action, body = {}) {
    const user = this.getUser();
    if (!user) throw Error('Sign in again before continuing.');
    this.api ||= new PasswordResetApi();
    return this.api.call('/v1/face-enrollment', user, { ...body, action }, { forceRefresh: false });
  }
}
