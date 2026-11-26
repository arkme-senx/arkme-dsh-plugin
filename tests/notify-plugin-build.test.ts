import { describe, expect, it, vi } from 'vitest'
import {
  buildPluginNotification,
  parseStartedAtMs,
  resolveOverallResult,
  sendPluginNotification,
} from '../.github/scripts/notify-plugin-build.mjs'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('arkme-dsh-plugin CI build notification script', () => {
  it('formats start and success production notifications with plugin keyword and deterministic idempotency key', () => {
    const baseEnv = {
      ARKME_CI_ENV: 'production',
      ARKME_RELEASE_VERSION: '3.0.81',
      ARKME_BUILD_CREATOR: 'SimonHe-1D3E',
      GITHUB_REPOSITORY: 'arkme-senx/arkme-dsh-plugin',
      GITHUB_RUN_ID: '99887766',
      GITHUB_RUN_ATTEMPT: '1',
    }
    const start = buildPluginNotification({ env: baseEnv, phase: 'start' })
    expect(start.message).toContain('arkme-dsh-plugin')
    expect(start.message).toContain('🚀 开始构建')
    expect(start.message).toContain('production（正式版）')
    expect(start.message).toContain('v3.0.81')
    expect(start.message).toContain('SimonHe-1D3E')
    expect(start.external_message_id.length).toBeLessThanOrEqual(128)

    const finish = buildPluginNotification({
      env: { ...baseEnv, ARKME_BUILD_RESULT: 'success' },
      phase: 'finish',
      startedAtMs: 1_000,
      nowMs: 193_000,
    })
    expect(finish.message).toContain('arkme-dsh-plugin')
    expect(finish.message).toContain('✅ 发布成功')
    expect(finish.message).toContain('约 3 分 12 秒')
    expect(finish.message).toContain('生产 Runtime 已上传激活')
    expect(finish.external_message_id).not.toBe(start.external_message_id)
  })

  it('resolves cross-job pre-release failure and cancellation states accurately', () => {
    expect(resolveOverallResult({
      ARKME_TESTS_RESULT: 'success',
      ARKME_BUILD_JOB_RESULT: 'failure',
      ARKME_PUBLISH_JOB_RESULT: 'skipped',
    })).toBe('failure')
    expect(resolveOverallResult({
      ARKME_TESTS_RESULT: 'skipped',
      ARKME_BUILD_JOB_RESULT: 'success',
      ARKME_PUBLISH_JOB_RESULT: 'success',
    })).toBe('success')
    expect(resolveOverallResult({
      ARKME_TESTS_RESULT: 'cancelled',
      ARKME_BUILD_JOB_RESULT: 'skipped',
      ARKME_PUBLISH_JOB_RESULT: 'skipped',
    })).toBe('cancelled')
    expect(resolveOverallResult({
      ARKME_TESTS_RESULT: 'skipped',
      ARKME_PUBLISH_JOB_RESULT: 'skipped',
    })).toBe('unknown')
    expect(resolveOverallResult({
      ARKME_TESTS_RESULT: 'success',
      ARKME_BUILD_JOB_RESULT: 'skipped',
      ARKME_PUBLISH_JOB_RESULT: 'skipped',
    })).toBe('unknown')
  })

  it('skips cleanly when webhook URL or target subject_uid is missing/invalid without calling fetch', async () => {
    const fetchImpl = vi.fn()
    const payload = { message: 'arkme-dsh-plugin test', external_message_id: 'id-1' }
    expect(await sendPluginNotification({ env: {}, payload, fetchImpl })).toBe('unconfigured')
    expect(await sendPluginNotification({
      env: {
        ARKME_BUILD_WEBHOOK_URL: 'http://insecure.example/hook',
        ARKME_BUILD_WEBHOOK_SUBJECT_UID: 'example_group_uid_0001',
      },
      payload,
      fetchImpl,
    })).toBe('invalid_config')
    expect(await sendPluginNotification({
      env: { ARKME_BUILD_WEBHOOK_URL: 'https://bot.jotmo.cc/api/public/v1/bot/webhook/example-bot-id' },
      payload,
      fetchImpl,
    })).toBe('missing_subject_uid')
    expect(await sendPluginNotification({
      env: {
        ARKME_BUILD_WEBHOOK_URL: 'https://bot.jotmo.cc/api/public/v1/bot/webhook/example-bot-id',
        ARKME_BUILD_WEBHOOK_SUBJECT_UID: '   ',
      },
      payload,
      fetchImpl,
    })).toBe('missing_subject_uid')
    // U+0085 (NEL) is not trimmed by JS String.trim() but IS trimmed by Go strings.TrimSpace().
    expect(await sendPluginNotification({
      env: {
        ARKME_BUILD_WEBHOOK_URL: 'https://bot.jotmo.cc/api/public/v1/bot/webhook/example-bot-id',
        ARKME_BUILD_WEBHOOK_SUBJECT_UID: '\u0085',
      },
      payload,
      fetchImpl,
    })).toBe('invalid_subject_uid')
    expect(await sendPluginNotification({
      env: {
        ARKME_BUILD_WEBHOOK_URL: 'https://bot.jotmo.cc/api/public/v1/bot/webhook/example-bot-id',
        ARKME_BUILD_WEBHOOK_SUBJECT_UID: 'example_group\u0085uid',
      },
      payload,
      fetchImpl,
    })).toBe('invalid_subject_uid')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('ignores stale started_at outputs from earlier run attempts during partial re-runs', () => {
    expect(parseStartedAtMs({ GITHUB_RUN_ATTEMPT: '1', ARKME_BUILD_STARTED_AT: '1:1700000000000' })).toBe(1700000000000)
    expect(parseStartedAtMs({ GITHUB_RUN_ATTEMPT: '2', ARKME_BUILD_STARTED_AT: '1:1700000000000' })).toBeUndefined()
    expect(parseStartedAtMs({ GITHUB_RUN_ATTEMPT: '2' }, { attempt: '1', startedAtMs: 1700000000000 })).toBeUndefined()
    expect(parseStartedAtMs({ GITHUB_RUN_ATTEMPT: '2' }, { attempt: '2', startedAtMs: 1700000005000 })).toBe(1700000005000)
    const finish = buildPluginNotification({
      env: {
        ARKME_CI_ENV: 'pre-release',
        ARKME_BUILD_RESULT: 'success',
        ARKME_BUILD_CREATOR: 'tester',
        GITHUB_REPOSITORY: 'arkme-senx/arkme-dsh-plugin',
        GITHUB_RUN_ID: '12345',
        GITHUB_RUN_ATTEMPT: '2',
      },
      phase: 'finish',
      startedAtMs: parseStartedAtMs({ GITHUB_RUN_ATTEMPT: '2', ARKME_BUILD_STARTED_AT: '1:1000' }),
      nowMs: 9_000_000,
    })
    expect(finish.message).not.toContain('耗时：')
  })

  it('retries HTTP 5xx and jotmo-bot ServerBusy (HTTP 200 code=1002) with identical idempotency key, and does not retry permanent rejections', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ code: 500 }, 500))
      .mockResolvedValueOnce(jsonResponse({ code: 1002, message: 'server busy' }, 200))
      .mockResolvedValueOnce(jsonResponse({ code: 200, data: { accepted: true, message_id: 'msg-1' } }, 200))
    const wait = vi.fn(async () => {})
    const payload = { message: 'arkme-dsh-plugin test', external_message_id: 'id-2' }

    const status = await sendPluginNotification({
      env: {
        ARKME_BUILD_WEBHOOK_URL: 'https://bot.jotmo.cc/api/public/v1/bot/webhook/example-bot-id',
        ARKME_BUILD_WEBHOOK_TOKEN: 'secret-tok',
        ARKME_BUILD_WEBHOOK_SUBJECT_UID: 'example_group_uid_0001',
      },
      payload,
      fetchImpl,
      wait,
    })

    expect(status).toBe('accepted')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(wait).toHaveBeenCalledTimes(2)
    const expectedBody = {
      message: 'arkme-dsh-plugin test',
      external_message_id: 'id-2',
      token: 'secret-tok',
      subject_uid: 'example_group_uid_0001',
      target_groups: [{ subject_uid: 'example_group_uid_0001' }],
    }
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual(expectedBody)
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual(expectedBody)
    expect(JSON.parse(fetchImpl.mock.calls[2][1].body)).toEqual(expectedBody)

    const permFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ code: 1001, message: 'invalid params' }, 200))
    const permWait = vi.fn(async () => {})
    expect(await sendPluginNotification({
      env: {
        ARKME_BUILD_WEBHOOK_URL: 'https://bot.jotmo.cc/api/public/v1/bot/webhook/example-bot-id',
        ARKME_BUILD_WEBHOOK_SUBJECT_UID: 'example_group_uid_0001',
      },
      payload,
      fetchImpl: permFetch,
      wait: permWait,
    })).toBe('rejected')
    expect(permFetch).toHaveBeenCalledTimes(1)
    expect(permWait).not.toHaveBeenCalled()
  })
})
