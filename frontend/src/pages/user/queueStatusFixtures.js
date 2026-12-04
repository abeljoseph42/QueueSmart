// Queue status payloads shaped like GET /api/services/:serviceId/queue/me
// with the final plan's estimate fields. Used by tests and by the dev-only
// preview at /queue-status?fixture=<name> (for example ?fixture=historical).
const fixtureService = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Academic Advising (preview)',
  description: 'Fixture data for the customer ETA screen.',
  expectedDurationMinutes: 10,
  priority: 'low',
  isOpen: true,
}

const status = (position, estimatedWaitMinutes, estimateSource) => ({
  entry: {
    id: `00000000-0000-4000-8000-00000000010${position}`,
    serviceId: fixtureService.id,
    userId: '00000000-0000-4000-8000-000000000200',
    priority: 'low',
    joinedAt: '2026-12-01T15:00:00.000Z',
    status: 'waiting',
  },
  position,
  estimatedWaitMinutes,
  estimateSource,
})

export const queueStatusFixtures = {
  // Position 4 with a 4-minute historical median: 3 × 4 = 12.
  historical: status(4, 12, 'historical'),
  // After one serve-next, position 3 with the same median: 2 × 4 = 8.
  afterServe: status(3, 8, 'historical'),
  // Little history: falls back to expectedDurationMinutes, 1 × 10 = 10.
  configured: status(2, 10, 'configured'),
  next: status(1, 0, 'historical'),
}

export function fixtureQueueData(name) {
  const fixture = queueStatusFixtures[name]
  if (!fixture) return null
  return { list: [fixtureService], queues: { [fixtureService.id]: fixture } }
}
