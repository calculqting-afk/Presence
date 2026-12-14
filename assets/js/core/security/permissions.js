// Fixed policy. Changes here must be reviewed alongside firestore.rules.
const operations = [
  'viewStudents',
  'addStudents',
  'editStudents',
  'changePasswords',
  'correctStudentId',
  'viewActivityHistory',
  'deleteStudents',
  'resetFace',
  'viewAbsences',
  'viewAttendance',
  'correctAttendance',
  'manageEvents',
  'deleteEvents',
  'manageGeofences',
  'viewFines',
  'manageFines',
  'deleteFines',
  'changeRoles',
  'resetData',
  'adminProfile',
  'manageSurveys',
  'viewAccountApprovals',
  'approveAccounts',
];
const grants = {
  super_admin: operations,
  head_admin: [
    'viewStudents',
    'addStudents',
    'editStudents',
    'changePasswords',
    'correctStudentId',
    'resetFace',
    'viewAbsences',
    'viewAttendance',
    'correctAttendance',
    'manageEvents',
    'manageGeofences',
    'viewFines',
    'manageFines',
    'manageSurveys',
    'viewAccountApprovals',
    'approveAccounts',
  ],
  attendance_admin: [
    'viewAttendance',
    'correctAttendance',
    'manageEvents',
    'manageGeofences',
    'manageSurveys',
  ],
  student_manager: [
    'viewStudents',
    'addStudents',
    'editStudents',
    'resetFace',
    'viewAbsences',
    'viewAttendance',
    'viewFines',
    'viewAccountApprovals',
  ],
  student: [],
};
export const ROLE_PERMISSIONS = Object.freeze(
  Object.fromEntries(
    Object.entries(grants).map(([role, actions]) => [
      role,
      Object.freeze(
        Object.fromEntries(operations.map((action) => [action, actions.includes(action)]))
      ),
    ])
  )
);
export function hasPermission(role, action) {
  return ROLE_PERMISSIONS[role]?.[action] === true;
}
export function requirePermission(role, action) {
  if (!hasPermission(role, action)) {
    const error = new Error('Your role cannot perform this action.');
    error.code = 'permission-denied';
    throw error;
  }
}
const viewActions = {
  'students-menu': 'viewStudents', // Display-only navigation hubs; no additional operations.
  'events-menu': 'manageEvents',
  'add-student': 'addStudents',
  'modify-students': 'viewStudents',
  create: 'manageEvents',
  'modify-events': 'manageEvents',
  'past-events': 'manageEvents',
  'attendance-line': 'correctAttendance',
  'assign-fine': 'manageFines',
  'assigned-fines': 'viewFines',
  geofence: 'manageGeofences',
  surveys: 'manageSurveys',
  'account-approvals': 'viewAccountApprovals',
  'correction-requests': 'correctAttendance',
  'activity-history': 'viewActivityHistory',
  profile: 'adminProfile',
};
export const ROLE_VIEWS = Object.freeze(
  Object.fromEntries(
    Object.keys(grants).map((role) => [
      role,
      Object.freeze(
        role === 'student'
          ? [
              'dashboard',
              'events',
              'attendance-qr',
              'attendances',
              'more', // Student navigation page only; grants no additional operations.
              'history',
              'fines',
              'face',
              'surveys',
              'profile',
            ]
          : [
              'dashboard',
              'more', // Admin navigation page only; existing action grants remain authoritative.
              ...Object.entries(viewActions)
                .filter(([, action]) => hasPermission(role, action))
                .map(([view]) => view),
            ]
      ),
    ])
  )
);
