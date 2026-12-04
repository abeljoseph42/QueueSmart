const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const chicagoClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Chicago',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }

  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return null;
  }

  return date;
}

function chicagoMidnight(date) {
  // At 06:00 UTC, Chicago is just at or past midnight on the same date.
  const reference = date.getTime() + 6 * HOUR_MS;
  const [hours, minutes, seconds] = chicagoClock.format(reference).split(':').map(Number);
  const elapsedMs = (hours * 3600 + minutes * 60 + seconds) * 1000;
  return new Date(reference - elapsedMs).toISOString();
}

function parseReportFilters({ serviceId, from, to }) {
  if (
    serviceId !== undefined
    && (typeof serviceId !== 'string' || !serviceId.trim() || serviceId.length > 100)
  ) {
    return { error: 'serviceId must be a nonempty string of at most 100 characters.' };
  }

  const start = from === undefined ? null : parseDate(from);
  const end = to === undefined ? null : parseDate(to);

  if ((from !== undefined && !start) || (to !== undefined && !end)) {
    return { error: 'from and to must be valid dates in YYYY-MM-DD format.' };
  }
  if (start && end && start > end) {
    return { error: 'from must be on or before to.' };
  }

  return {
    filters: {
      serviceId: serviceId ?? null,
      joinedFrom: start ? chicagoMidnight(start) : null,
      joinedBefore: end && to !== '9999-12-31'
        ? chicagoMidnight(new Date(end.getTime() + DAY_MS))
        : null,
    },
  };
}

module.exports = { parseReportFilters };