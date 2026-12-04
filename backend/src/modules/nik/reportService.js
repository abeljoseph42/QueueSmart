function getWaitMinutes(entry) {
  if (entry.status !== 'served' || !entry.finishedAt) return null;

  const elapsedMs = Date.parse(entry.finishedAt) - Date.parse(entry.joinedAt);
  return Number.isFinite(elapsedMs) && elapsedMs >= 0
    ? elapsedMs / 60_000
    : null;
}

function roundMinutes(minutes) {
  return minutes === null ? null : Math.round(minutes * 10) / 10;
}

function summarize(entries) {
  let servedCount = 0;
  let waitingCount = 0;
  let canceledCount = 0;
  let totalWaitMinutes = 0;
  let measuredVisits = 0;

  for (const entry of entries) {
    if (entry.status === 'served') servedCount += 1;
    if (entry.status === 'waiting') waitingCount += 1;
    if (entry.status === 'canceled') canceledCount += 1;

    if (entry.waitMinutes !== null) {
      totalWaitMinutes += entry.waitMinutes;
      measuredVisits += 1;
    }
  }

  return {
    entryCount: entries.length,
    servedCount,
    waitingCount,
    canceledCount,
    averageWaitMinutes: measuredVisits
      ? roundMinutes(totalWaitMinutes / measuredVisits)
      : null,
  };
}

function createReportService(repository) {
  function getQueueActivity(filters = {}) {
    const entries = repository.listQueueParticipation(filters).map(entry => ({
      ...entry,
      waitMinutes: getWaitMinutes(entry),
    }));

    const entriesByService = new Map();
    for (const entry of entries) {
      if (!entriesByService.has(entry.serviceId)) {
        entriesByService.set(entry.serviceId, []);
      }
      entriesByService.get(entry.serviceId).push(entry);
    }

    const services = repository.listReportServices(filters.serviceId).map(service => ({
      ...service,
      ...summarize(entriesByService.get(service.serviceId) ?? []),
    }));

    return {
      summary: summarize(entries),
      services,
      entries: entries.map(entry => ({
        ...entry,
        waitMinutes: roundMinutes(entry.waitMinutes),
      })),
    };
  }

  return { getQueueActivity };
}

module.exports = { createReportService };