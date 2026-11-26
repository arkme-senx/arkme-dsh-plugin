import { createHash } from 'node:crypto'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const clean = value => String(value ?? '').replace(/[\r\n[\]`]/g, ' ').replaceAll('@', '＠').trim()

function formatDuration(seconds) {
  const sec = Math.max(0, Math.floor(seconds))
  if (sec < 60) return `${sec} 秒`
  const mins = Math.floor(sec / 60)
  const rem = sec % 60
  return rem > 0 ? `约 ${mins} 分 ${rem} 秒` : `约 ${mins} 分钟`
}

function resolveEnvironmentLabel(envName) {
  const normalized = clean(envName).toLowerCase()
  if (normalized === 'production' || normalized === 'prod') return 'production（正式版）'
  if (normalized === 'pre-release' || normalized === 'test') return 'pre-release（测试版）'
  return normalized || '未知环境'
}

export function resolveOverallResult(env) {
  const explicit = clean(env.ARKME_BUILD_RESULT).toLowerCase()
  if (explicit) return explicit
  const publishState = clean(env.ARKME_PUBLISH_JOB_RESULT).toLowerCase()
  const states = [
    env.ARKME_TESTS_RESULT,
    env.ARKME_BUILD_JOB_RESULT,
    env.ARKME_PUBLISH_JOB_RESULT,
  ]
    .map(value => clean(value).toLowerCase())
    .filter(Boolean)
  if (states.includes('failure')) return 'failure'
  if (states.includes('cancelled')) return 'cancelled'
  if (publishState && publishState !== 'success') return 'unknown'
  if (states.includes('success') && states.every(s => s === 'success' || s === 'skipped')) return 'success'
  return 'unknown'
}

export function buildPluginNotification({ env, phase, startedAtMs, nowMs = Date.now() }) {
  if (!['start', 'finish'].includes(phase)) {
    throw new Error('Invalid notification phase')
  }
  const envName = clean(env.ARKME_CI_ENV || 'production')
  const result = phase === 'start' ? 'start' : resolveOverallResult(env)
  const labelMap = {
    start: '🚀 开始构建',
    success: '✅ 发布成功',
    failure: '❌ 构建失败',
    cancelled: '⏹ 构建已取消',
  }
  const statusLabel = labelMap[result] ?? 'ℹ️ 构建已结束（状态未知）'
  const version = clean(env.ARKME_RELEASE_VERSION || env.VERSION)
  const creator = clean(env.ARKME_BUILD_CREATOR || env.GITHUB_ACTOR || '未知')
  const repo = clean(env.GITHUB_REPOSITORY)
  const runId = clean(env.GITHUB_RUN_ID)
  const attempt = clean(env.GITHUB_RUN_ATTEMPT || '1')
  const refName = clean(env.GITHUB_REF_NAME)

  if (!repo || !runId) {
    throw new Error('Missing GitHub Actions run identity')
  }

  const lines = [
    `arkme-dsh-plugin 桌面插件 ${statusLabel}`,
    '平台：Arkme 桌面端插件（Runtime）',
    `环境：${resolveEnvironmentLabel(envName)}`,
  ]
  if (version) {
    lines.push(`版本：${version.startsWith('v') ? version : `v${version}`}`)
  } else if (refName) {
    lines.push(`分支：${refName}`)
  }
  lines.push(`触发人：${creator}`)

  if (phase === 'finish' && Number.isFinite(startedAtMs) && nowMs >= startedAtMs) {
    lines.push(`耗时：${formatDuration((nowMs - startedAtMs) / 1000)}`)
  }
  if (result === 'success') {
    const isProd = envName.toLowerCase() === 'production' || envName.toLowerCase() === 'prod'
    lines.push(
      isProd
        ? '发布状态：生产 Runtime 已上传激活并发布 Tag 与 Release'
        : '发布状态：测试 Runtime 已构建上传并激活',
    )
  }
  lines.push(`🔗 查看构建详情：https://github.com/${repo}/actions/runs/${runId}/attempts/${attempt}`)

  const identity = [repo, runId, attempt, envName, phase]
  return {
    message: lines.join('\n'),
    external_message_id: `arkme-plugin-build-${createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 48)}`,
  }
}

export function parseStartedAtMs(env, markerData) {
  const currentAttempt = clean(env.GITHUB_RUN_ATTEMPT || '1')
  const raw = String(env.ARKME_BUILD_STARTED_AT ?? '').trim()
  if (raw) {
    const match = /^(\d+):(\d+)$/.exec(raw)
    if (!match) return undefined
    const [, recordedAttempt, msText] = match
    const ms = Number(msText)
    if (recordedAttempt !== currentAttempt || !Number.isSafeInteger(ms) || ms <= 0) {
      return undefined
    }
    return ms
  }
  if (markerData && typeof markerData === 'object') {
    const recordedAttempt = clean(markerData.attempt)
    const ms = Number(markerData.startedAtMs)
    if (recordedAttempt === currentAttempt && Number.isSafeInteger(ms) && ms > 0) {
      return ms
    }
  }
  return undefined
}

// Never log request bodies, URLs, credentials or raw fetch/server errors.
export async function sendPluginNotification({
  env,
  payload,
  fetchImpl = fetch,
  wait = ms => new Promise(resolveWait => setTimeout(resolveWait, ms)),
}) {
  const rawUrl = String(env.ARKME_BUILD_WEBHOOK_URL ?? '').trim()
  if (!rawUrl) return 'unconfigured'
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    return 'invalid_config'
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    return 'invalid_config'
  }
  // Enforce strict ASCII identifier characters so JS trim() and Go strings.TrimSpace
  // (e.g. U+0085 NEL) can never disagree, and always send explicit single-element target_groups
  // so jotmo-bot fails closed instead of falling back to multi-group broadcast.
  const rawSubjectUid = String(env.ARKME_BUILD_WEBHOOK_SUBJECT_UID ?? '')
  const subjectUid = rawSubjectUid.trim()
  if (!subjectUid) return 'missing_subject_uid'
  if (!/^[A-Za-z0-9_.:-]+$/.test(subjectUid)) return 'invalid_subject_uid'

  const bodyObj = {
    ...payload,
    subject_uid: subjectUid,
    target_groups: [{ subject_uid: subjectUid }],
  }
  const token = String(env.ARKME_BUILD_WEBHOOK_TOKEN ?? '').trim()
  if (token) bodyObj.token = token
  const body = JSON.stringify(bodyObj)

  for (let attempt = 0; attempt < 3; attempt++) {
    let retry = false
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(10000),
      })
      if (response.ok) {
        const envelope = await response.json()
        const data = envelope?.data && typeof envelope.data === 'object' ? envelope.data : envelope
        if (data?.accepted === true) return 'accepted'
        // jotmo-bot returns HTTP 200 with business code 1002 (ServerBusy) on transient DB/write failures.
        if (Number(envelope?.code) === 1002) {
          retry = true
        } else {
          return 'rejected'
        }
      } else {
        retry = [408, 429].includes(response.status) || response.status >= 500
        if (!retry) return 'rejected'
      }
    } catch {
      retry = true
    }
    if (retry && attempt < 2) {
      await wait(1000 * 2 ** attempt)
    }
  }
  return 'unavailable'
}

async function main() {
  const env = process.env
  const phase = process.argv[2]
  const envKey = clean(env.ARKME_CI_ENV || 'production').replace(/[^a-zA-Z0-9._-]/g, '_')
  const attempt = clean(env.GITHUB_RUN_ATTEMPT || '1')
  const marker = join(env.RUNNER_TEMP || '.', `arkme-plugin-build-start-${envKey}.json`)
  let startedAtMs
  if (phase === 'start') {
    const now = Date.now()
    try {
      await writeFile(marker, JSON.stringify({ attempt, startedAtMs: now }))
    } catch {
      // Marker write failure must never prevent sending the start notification.
    }
    if (env.GITHUB_OUTPUT) {
      try {
        await appendFile(env.GITHUB_OUTPUT, `started_at=${attempt}:${now}\n`, 'utf8')
      } catch {
        // Output export is best-effort.
      }
    }
  } else {
    let markerData
    try {
      markerData = JSON.parse(await readFile(marker, 'utf8'))
    } catch {
      // Cross-job finish notification may not share RUNNER_TEMP; omit elapsed duration cleanly.
    }
    startedAtMs = parseStartedAtMs(env, markerData)
  }

  const status = await sendPluginNotification({
    env,
    payload: buildPluginNotification({ env, phase, startedAtMs }),
  })
  if (status === 'accepted') {
    console.log('Plugin build notification accepted')
  } else {
    console.log(`::warning::Plugin build notification: ${status}. Check ARKME_BUILD_WEBHOOK_URL, ARKME_BUILD_WEBHOOK_SUBJECT_UID and bot configuration.`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.log('::warning::Plugin build notification failed; details suppressed to protect credentials.')
  })
}
