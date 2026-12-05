// Dry-run by default. Apply only during the coordinated roster-privacy rollout.
const PROJECT = 'presence-a873f';
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;

function migrationWrites(event, privateRoster) {
  const fields = event.fields || {},
    id = event.name.split('/').at(-1);
  if (fields.geofence)
    throw Error('Move the legacy embedded geofence before migrating this event.');
  if (!fields.attendanceRoster && fields.rosterPrivacy?.booleanValue === true) {
    if (fields.rosterId) {
      const saved = privateRoster?.fields;
      if (
        fields.rosterId.stringValue !== id ||
        saved?.eventId?.stringValue !== id ||
        saved.rosterVersion?.integerValue !== fields.rosterVersion?.integerValue ||
        saved.rosterCapturedAt?.timestampValue !== fields.rosterCapturedAt?.timestampValue ||
        !saved.attendanceRoster?.mapValue
      )
        throw Error('A migrated event has a missing or mismatched private roster.');
    }
    return [];
  }
  const publicFields = { ...fields, rosterPrivacy: { booleanValue: true } };
  const writes = [];
  if (fields.attendanceRoster) {
    if (!fields.rosterCapturedAt?.timestampValue)
      throw Error('An event roster is missing its capture timestamp.');
    if (privateRoster)
      throw Error(
        'A private roster already exists beside an embedded roster. Resolve this conflict first.'
      );
    const version = fields.rosterVersion || { integerValue: '0' };
    writes.push({
      update: {
        name: `${BASE}/eventRosters/${id}`.split('https://firestore.googleapis.com/v1/')[1],
        fields: {
          eventId: { stringValue: id },
          attendanceRoster: fields.attendanceRoster,
          rosterVersion: version,
          rosterCapturedAt: fields.rosterCapturedAt,
        },
      },
      currentDocument: { exists: false },
    });
    delete publicFields.attendanceRoster;
    publicFields.rosterId = { stringValue: id };
    publicFields.rosterVersion = version;
  }
  writes.push({
    update: { name: event.name, fields: publicFields },
    currentDocument: { updateTime: event.updateTime },
  });
  return writes;
}

async function main() {
  const apply = process.argv.includes('--apply'),
    token = process.env.FIRESTORE_MIGRATION_TOKEN;
  if (process.argv.slice(2).some((arg) => arg !== '--apply'))
    throw Error('Only --apply is supported.');
  if (!token)
    throw Error('Set FIRESTORE_MIGRATION_TOKEN to a short-lived authorized Google OAuth token.');
  async function call(url, body, missing = false) {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30000),
    });
    if (missing && response.status === 404) return null;
    if (!response.ok)
      throw Error(
        `Migration request failed (${response.status}); no automatic retry was performed.`
      );
    return response.json();
  }
  let pageToken = '',
    checked = 0,
    changed = 0;
  do {
    const params = new URLSearchParams({ pageSize: '100', ...(pageToken ? { pageToken } : {}) });
    const page = await call(`${BASE}/events?${params}`);
    for (const event of page.documents || []) {
      const id = event.name.split('/').at(-1);
      const privateRoster =
        event.fields?.attendanceRoster || event.fields?.rosterId
          ? await call(`${BASE}/eventRosters/${id}`, undefined, true)
          : null;
      const writes = migrationWrites(event, privateRoster);
      checked++;
      if (!writes.length) continue;
      if (apply) await call(`${BASE}:commit`, { writes });
      changed++;
    }
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  console.log(JSON.stringify({ mode: apply ? 'applied' : 'dry-run', checked, changed }));
}
module.exports = { migrationWrites };
if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
