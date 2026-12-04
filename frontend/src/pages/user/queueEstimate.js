// Customer-facing wording for the queue estimate. The backend calculates both the
// estimate and its source (see the final plan's historical wait-time contract);
// this file only turns that response into text.
export const HISTORICAL_NOTE = 'Based on recent queue activity'

export function describeEstimate(status) {
  if (!status) return null

  if (status.position === 1) {
    return { isNext: true, headline: 'You’re next', short: 'You’re next', note: null }
  }

  const { estimatedWaitMinutes, estimateSource } = status
  if (!Number.isFinite(estimatedWaitMinutes)) {
    return { isNext: false, headline: 'Estimated wait: unavailable', short: 'Unavailable', note: null }
  }

  const minutes = Math.max(0, Math.round(estimatedWaitMinutes))
  return {
    isNext: false,
    headline: `Estimated wait: about ${minutes} min`,
    short: `about ${minutes} min`,
    note: estimateSource === 'historical' ? HISTORICAL_NOTE : null,
  }
}
