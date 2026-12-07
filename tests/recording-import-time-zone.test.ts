import { expect, it } from 'vitest'
import { parseRecordingWallClock, recordingWallClockValue, recordingWallClockCandidates, recordingFileNameWallClock, recordingFileNameInstant, recordingImportTimeError } from '../src/recording-import-time.js'
it.each(['Asia/Shanghai', 'America/Los_Angeles', 'UTC', 'Pacific/Auckland', 'Asia/Kathmandu'])('round-trips explicit source zone %s independently of the OS', zone => {
 const input='2026-12-03T09:50:21';const stamp=parseRecordingWallClock(input,zone);expect(Number.isFinite(stamp)).toBe(true);expect(recordingWallClockValue(stamp,zone)).toBe(input)
})
it('keeps China Dec 3 on Dec 3 even on a US computer', () => {
 const stamp=parseRecordingWallClock('2026-12-03T09:50:21','Asia/Shanghai');expect(stamp).toBe(Date.parse('2026-12-03T01:50:21Z'));expect(recordingWallClockValue(stamp,'America/Los_Angeles')).toBe('2026-12-02T17:50:21')
})
it('rejects gaps and requires an explicit choice for repeated DST clocks', () => {
 expect(recordingWallClockCandidates('2026-03-08T02:30:00','America/Los_Angeles')).toEqual([])
 const clocks=recordingWallClockCandidates('2026-11-01T01:30:00','America/Los_Angeles');expect(clocks).toEqual([Date.parse('2026-11-01T08:30Z'),Date.parse('2026-11-01T09:30Z')]);expect(parseRecordingWallClock('2026-11-01T01:30:00','America/Los_Angeles')).toBeNaN();expect(parseRecordingWallClock('2026-11-01T01:30:00','America/Los_Angeles',-480)).toBe(clocks[1])
})
it.each(['2026-02-30T09:00:00','2026-13-03T09:00:00','2026-12-03T24:00:00'])('rejects invalid civil time %s', value=>expect(parseRecordingWallClock(value,'Asia/Shanghai')).toBeNaN())
it('parses filename clocks and honors explicit offsets without double conversion',()=>{expect(recordingFileNameWallClock('20261203095021.WAV')).toBe('2026-12-03T09:50:21');expect(recordingFileNameInstant('rec-2026-12-03T09_50_21+08_00.wav')).toBe(Date.parse('2026-12-03T01:50:21Z'));expect(recordingFileNameInstant('rec-2026-12-03T09:50:21Z.wav')).toBe(Date.parse('2026-12-03T09:50:21Z'))})
it('does not reinterpret a legacy queue without timezone confirmation',()=>expect(recordingImportTimeError('2026-12-03T09:50:21')).toContain('确认旧队列'))

it.each(['America/Los_Angeles', 'Asia/Shanghai', 'UTC', 'Pacific/Auckland'])('freezes a China source instant across OS changes to %s and a queue roundtrip', async os => {
 const original=process.env.TZ
 try {
  const {createRecordingTimeContext,recordingContextInstant}=await import('../src/recording-import-time.js')
  process.env.TZ='America/Los_Angeles'
  const clock='2026-12-03T23:59:59',context=createRecordingTimeContext(clock,'Asia/Shanghai','Asia/Shanghai','filename')
  const restored=JSON.parse(JSON.stringify(context));process.env.TZ=os
  expect(recordingContextInstant(clock,restored)).toBe(Date.parse('2026-12-03T15:59:59Z'))
  expect(recordingWallClockValue(recordingContextInstant(clock,restored)+2000,'Asia/Shanghai')).toBe('2026-12-04T00:00:01')
  expect(restored.archiveTimeZone).toBe('Asia/Shanghai')
 } finally { if(original===undefined)delete process.env.TZ;else process.env.TZ=original }
})
it('handles half-hour DST folds, skipped whole days and non-hour offsets',()=>{
 expect(recordingWallClockCandidates('2025-04-06T01:45:00','Australia/Lord_Howe')).toEqual([Date.parse('2025-04-05T14:45Z'),Date.parse('2025-04-05T15:15Z')])
 expect(recordingWallClockCandidates('2011-12-30T12:00:00','Pacific/Apia')).toEqual([])
 expect(parseRecordingWallClock('2026-12-03T09:50:21','Asia/Kathmandu')).toBe(Date.parse('2026-12-03T04:05:21Z'))
})
it('rejects corrupt cached instants and unknown-name suggestions instead of uploading them',async()=>{
 const {createRecordingTimeContext,recordingContextInstant,validRecordingTimeContext}=await import('../src/recording-import-time.js')
 const clock='2026-12-03T09:50:21',context=createRecordingTimeContext(clock,'Asia/Shanghai','UTC')
 expect(validRecordingTimeContext({...context,sourceTimeZone:'invalid'})).toBe(false)
 expect(validRecordingTimeContext({...context,startAtMillis:Infinity})).toBe(false)
 expect(recordingContextInstant(clock,{...context,startAtMillis:0})).toBe(context.startAtMillis)
 expect(recordingContextInstant(clock,createRecordingTimeContext(clock,'Asia/Shanghai','UTC','suggested'))).toBeNaN()
})
it('does not accept normalized invalid dates in offset-bearing filenames',()=>{
 expect(recordingFileNameInstant('2026-02-30T09:50:21+08:00.wav')).toBeUndefined()
 expect(recordingFileNameInstant('2026-12-03T09:50:21+25:00.wav')).toBeUndefined()
})
it('does not let a cached candidate bypass validation through an ambiguous cache key',()=>{
 recordingWallClockCandidates('2026-12-03T09:50:21','Asia/Shanghai')
 expect(parseRecordingWallClock('50:21','Asia/Shanghai:2026-12-03T09')).toBeNaN()
})
