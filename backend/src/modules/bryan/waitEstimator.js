const MIN_HISTORICAL_GAPS = 3;
const ESTIMATE_SOURCES = Object.freeze(['historical', 'configured']);
const MINUTE_MS = 60 * 1000;

function qualifyingGaps(served) {
  const gaps = [];
  for (let i = 1; i < served.length; i += 1) {
    const previousServe = Date.parse(served[i - 1].finishedAt);
    const gap = (Date.parse(served[i].finishedAt) - previousServe) / MINUTE_MS;
    if (gap > 0 && Date.parse(served[i].joinedAt) <= previousServe) gaps.push(gap);
  }
  return gaps;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function perPersonEstimate(served, expectedDurationMinutes) {
  const gaps = qualifyingGaps(served);
  if (gaps.length >= MIN_HISTORICAL_GAPS) return { minutes: median(gaps), source: 'historical' };
  return { minutes: expectedDurationMinutes, source: 'configured' };
}

function estimateWait(position, perPerson) {
  return {
    estimatedWaitMinutes: Math.max(0, Math.round(perPerson.minutes * (position - 1))),
    estimateSource: perPerson.source,
  };
}

function createWaitEstimator({ entries }) {
  const perPersonFor = (queueId, expectedDurationMinutes, conn) =>
    perPersonEstimate(entries.listRecentServed(queueId, conn), expectedDurationMinutes);

  const estimateFor = (queueId, expectedDurationMinutes, position, conn) =>
    estimateWait(position, perPersonFor(queueId, expectedDurationMinutes, conn));

  return { perPersonFor, estimateFor };
}

module.exports = {
  MIN_HISTORICAL_GAPS, ESTIMATE_SOURCES, qualifyingGaps, median, perPersonEstimate, estimateWait,
  createWaitEstimator,
};