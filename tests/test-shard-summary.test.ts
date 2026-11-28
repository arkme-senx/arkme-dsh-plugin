import { describe, expect, it } from 'vitest'
import { testShardSummary } from '../scripts/test-shard-summary.mjs'

const valid = { success: true, numTotalTests: 4, numPassedTests: 3, numFailedTests: 0, numPendingTests: 1, numFailedTestSuites: 0 }
describe('test shard release gate', () => {
  it('retains counts in a non-artifact summary', () => {
    expect(testShardSummary(valid, 6)).toEqual({ passed: true, text: expect.stringContaining('3 passed, 0 failed, 1 skipped') })
  })
  it.each([
    { ...valid, success: false },
    { ...valid, numFailedTestSuites: 1 },
    { ...valid, numPassedTests: 2, numFailedTests: 1 },
  ])('never passes failed tests or suites', report => {
    expect(testShardSummary(report, 1).passed).toBe(false)
  })
  it.each([
    {}, { ...valid, numTotalTests: 0 }, { ...valid, numPassedTests: 4 },
    { ...valid, numFailedTests: -1 }, { ...valid, numPendingTests: NaN },
  ])('rejects missing or inconsistent reports', report => {
    expect(() => testShardSummary(report, 1)).toThrow()
  })
  it.each([0, 9, 1.5])('rejects invalid shard %s', shard => {
    expect(() => testShardSummary(valid, shard)).toThrow()
  })
})
