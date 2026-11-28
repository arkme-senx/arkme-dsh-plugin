import { readFileSync, appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function testShardSummary(report, shard) {
  if (!Number.isInteger(shard) || shard < 1 || shard > 8) throw new Error('Invalid shard')
  const keys = ['numTotalTests', 'numPassedTests', 'numFailedTests', 'numPendingTests']
  for (const key of keys) {
    if (!Number.isSafeInteger(report[key]) || report[key] < 0) throw new Error(`Invalid ${key}`)
  }
  if (report.numTotalTests === 0 || report.numPassedTests + report.numFailedTests + report.numPendingTests !== report.numTotalTests) {
    throw new Error('Missing or inconsistent shard results')
  }
  const passed = report.success === true && report.numFailedTests === 0 && report.numFailedTestSuites === 0
  return { passed, text: `### Test shard ${shard}/8\n\n${report.numPassedTests} passed, ${report.numFailedTests} failed, ${report.numPendingTests} skipped.\n\nResult: ${passed ? 'PASS' : 'FAIL'}\n` }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = testShardSummary(JSON.parse(readFileSync(process.argv[2], 'utf8')), Number(process.argv[3]))
  console.log(result.text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, result.text)
  if (!result.passed) process.exitCode = 1
}
