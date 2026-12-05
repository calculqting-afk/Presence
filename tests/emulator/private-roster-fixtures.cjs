// Preserve existing test audiences while exercising the public/private layout.
function privateRosterEntries(entries) {
  return entries.flatMap(([path, data, mask]) => {
    if (!path.startsWith('events/') || !data?.attendanceRoster) return [[path, data, mask]];
    const id = path.split('/')[1],
      { attendanceRoster, ...event } = data;
    const publicEvent = {
      ...event,
      rosterId: id,
      rosterPrivacy: true,
      rosterVersion: data.rosterVersion || 0,
    };
    const publicMask = mask
      ? [
          ...mask.filter((key) => !key.replaceAll('`', '').startsWith('attendanceRoster')),
          'rosterId',
          'rosterPrivacy',
          'rosterVersion',
        ]
      : undefined;
    return [
      [path, publicEvent, publicMask],
      [
        'eventRosters/' + id,
        {
          eventId: id,
          attendanceRoster,
          rosterVersion: publicEvent.rosterVersion,
          rosterCapturedAt: data.rosterCapturedAt,
        },
      ],
    ];
  });
}
module.exports = { privateRosterEntries };
