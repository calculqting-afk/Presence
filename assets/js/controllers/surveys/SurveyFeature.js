import { SurveyController } from './SurveyController.js?v=20261122-feature-folders';
import { SurveyReadRepository } from './SurveyReadRepository.js';
import { auth } from '../../../../config/firebase-config.js';
import { SurveyDeletionService } from './SurveyDeletionService.js';
import { SurveyLocationService } from './SurveyLocationService.js?v=20261010-location-retry';
import { QrCodeLoader } from '../attendance/QrCodeLoader.js';
import { EventRosterRepository } from '../events/EventRosterRepository.js';
import { PasswordResetApi } from '../accounts/PasswordResetApi.js';

export function createSurveyFeature({ db, uid, profile, getRosterRepository, ...options }) {
  let ownRosters;
  const hydrateEvents = (events) => {
    if (auth.currentUser?.uid !== uid)
      throw new Error('Your sign-in changed. Reopen surveys after signing in.');
    const shared = getRosterRepository?.();
    if (shared?.uid === uid) return shared.hydrate(events);
    if (!ownRosters) {
      let storage;
      try {
        storage = options.window?.sessionStorage;
      } catch {
        // Storage is optional; eligibility can still be verified over the network.
      }
      const api = new PasswordResetApi();
      ownRosters = new EventRosterRepository({
        uid,
        storage,
        loadEligibility: (eventIds) =>
          api.call(
            '/v1/student/event-eligibility',
            auth.currentUser,
            { eventIds },
            { forceRefresh: false }
          ),
      });
    }
    return ownRosters.hydrate(events);
  };
  const repository = new SurveyReadRepository({
    db,
    uid,
    profile,
    getUser: () => auth.currentUser,
    canManage: options.canManage,
    hydrateEvents: options.canManage ? undefined : hydrateEvents,
  });
  const qrLoader = new QrCodeLoader({ document: options.document, window: options.window });
  return new SurveyController({
    ...options,
    repository,
    profile: () => ({ ...profile(), uid }),
    qr: () => qrLoader.load(),
    locationService: new SurveyLocationService({
      loadBoundary: (eventId) => repository.boundary(eventId),
    }),
    deletionService: new SurveyDeletionService({ repository }),
  });
}
