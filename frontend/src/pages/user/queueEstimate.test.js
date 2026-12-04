import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeEstimate, HISTORICAL_NOTE } from './queueEstimate.js'
import { fixtureQueueData, queueStatusFixtures } from './queueStatusFixtures.js'

test('position 1 shows the next-in-line state without a wait', () => {
  assert.deepEqual(describeEstimate(queueStatusFixtures.next),
    { isNext: true, headline: 'You’re next', short: 'You’re next', note: null })
})

test('historical estimates show the minutes and the source note', () => {
  const estimate = describeEstimate(queueStatusFixtures.historical)
  assert.equal(estimate.headline, 'Estimated wait: about 12 min')
  assert.equal(estimate.short, 'about 12 min')
  assert.equal(estimate.note, HISTORICAL_NOTE)
  assert.equal(describeEstimate(queueStatusFixtures.afterServe).headline, 'Estimated wait: about 8 min')
})

test('configured estimates show the minutes without the source note', () => {
  const estimate = describeEstimate(queueStatusFixtures.configured)
  assert.equal(estimate.headline, 'Estimated wait: about 10 min')
  assert.equal(estimate.note, null)
})

test('responses without estimateSource are treated as configured', () => {
  const estimate = describeEstimate({ position: 3, estimatedWaitMinutes: 20 })
  assert.equal(estimate.headline, 'Estimated wait: about 20 min')
  assert.equal(estimate.note, null)
})

test('missing or odd values never show a negative or fractional wait', () => {
  assert.equal(describeEstimate(null), null)
  assert.equal(describeEstimate({ position: 2 }).headline, 'Estimated wait: unavailable')
  assert.equal(describeEstimate({ position: 2, estimatedWaitMinutes: -3 }).short, 'about 0 min')
  assert.equal(describeEstimate({ position: 2, estimatedWaitMinutes: 7.6 }).short, 'about 8 min')
})

test('fixture data has the same shape the queue status page loads', () => {
  const { list, queues } = fixtureQueueData('historical')
  assert.equal(list.length, 1)
  assert.deepEqual(Object.keys(queues), [list[0].id])
  assert.equal(fixtureQueueData('nope'), null)
})
