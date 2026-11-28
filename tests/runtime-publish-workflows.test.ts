import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workflow = (name: string) => readFile(path.join(repositoryRoot, '.github', 'workflows', name), 'utf8')

describe('Arkme runtime publish workflow boundaries', () => {
  it('keeps only the notes artifact backup optional in the production runtime', async () => {
    const definition = parse(await workflow('publish-production-runtime.yml'))
    const job = definition.jobs['publish-runtime']
    const backup = job.steps.find((step: any) => step.name === '保存说明与证据')
    expect(backup['continue-on-error']).toBe(true)
    expect(job['continue-on-error']).toBeUndefined()
    expect(job.steps.filter((step: any) => step['continue-on-error'] === true).map((step: any) => step.name)).toEqual(['通知生产构建开始', '保存说明与证据'])
  })

  it('covers all eight shards without cancelling siblings and keeps tests away from publishing secrets', async () => {
    const definition = parse(await workflow('test-shards.yml'))
    const job = definition.jobs.test
    expect(job.strategy).toMatchObject({ 'fail-fast': false, 'max-parallel': 8, matrix: { shard: [1, 2, 3, 4, 5, 6, 7, 8] } })
    expect(definition.permissions).toEqual({ contents: 'read' })
    expect(job.if).toBe('inputs.enabled')
    const checkout = job.steps.find((step: any) => step.uses === 'actions/checkout@v4')
    expect(checkout.with.ref).toBe('${{ inputs.ref }}')
    expect(checkout.with['persist-credentials']).toBe(false)
    const test = job.steps.find((step: any) => step.name === '执行全量测试分片')
    expect(test.run).toContain('--shard=${{ matrix.shard }}/8 --maxWorkers=4')
    expect(test.run).not.toMatch(/continue-on-error|passWithNoTests/)
    expect(JSON.stringify(job)).not.toContain('secrets.')
    const report = job.steps.find((step: any) => step.uses === 'actions/upload-artifact@v4')
    expect(report.if).toBe('${{ !cancelled() }}')
    expect(report.with['if-no-files-found']).toBe('error')
    expect(report['continue-on-error']).toBe(true)
    expect(job['continue-on-error']).toBeUndefined()
    expect(test['continue-on-error']).toBeUndefined()
    const summary = job.steps.find((step: any) => step.name === '写入分片结果摘要')
    expect(summary.run).toContain('node scripts/test-shard-summary.mjs')
    expect(summary['continue-on-error']).toBeUndefined()
  })

  it.each([
    ['publish-production-runtime.yml', 'publish-runtime', '验证生产版本与提交'],
    ['test-shards.yml', 'test', '校验并检出生产发布提交'],
  ])('validates private repository history from authenticated checkout in %s', async (file, jobName, validationName) => {
    const definition = parse(await workflow(file))
    const steps = definition.jobs[jobName].steps
    const validationIndex = steps.findIndex((step: any) => step.name === validationName)
    const checkout = steps.slice(0, validationIndex).findLast((step: any) => step.uses === 'actions/checkout@v4')
    expect(checkout.with).toMatchObject({ ref: 'master', 'fetch-depth': 0, 'persist-credentials': false })
    if (file === 'test-shards.yml') expect(checkout.if).toBe(steps[validationIndex].if)
    expect(steps[validationIndex].run).toContain('git merge-base --is-ancestor "$RELEASE_SHA" origin/master')
    expect(steps[validationIndex].run).not.toMatch(/git\s+fetch/)
    expect(steps[validationIndex].run).toContain('git show "${RELEASE_SHA}:package.json"')
  })

  it.each(['publish-pre-release-runtime.yml', 'publish-production-runtime.yml'])('passes the optional persisted range from the publishing Environment in %s', async file => {
    const definition = parse(await workflow(file))
    const steps = Object.values(definition.jobs).flatMap((job: any) => job.steps ?? [])
    const publish = steps.find((step: any) => /node scripts\/(publish-runtime-artifact\.mjs|production-runtime-release\.mjs publish)$/.test(step.run ?? ''))
    expect(publish?.env.ARKME_HARNESS_VERSION_CODE_RANGE).toBe('${{ vars.ARKME_HARNESS_VERSION_CODE_RANGE }}')
  })
  it.each([
    ['publish-plugin-release.yml', 'prepare'],
    ['publish-plugin-release.yml', 'publish'],
    ['publish-production-runtime.yml', 'publish-runtime'],
    ['publish-pre-release-runtime.yml', 'build-runtime'],
    ['prepare-plugin-release.yml', 'prepare'],
  ])('builds explicitly once and skips lifecycle builds in %s / %s', async (file, jobName) => {
    const definition = parse(await workflow(file))
    const job = definition.jobs[jobName]
    const commands: string[] = []
    for (const step of job.steps) {
      if (!step.run) continue
      const env = { ...definition.env, ...job.env, ...step.env }
      if (/pnpm (?:--config\.verifyDepsBeforeRun=warn )?(install|test|run)/.test(step.run)) {
        expect(env.ARKME_SKIP_PREPARE_BUILD).toBe('true')
      }
      commands.push(...step.run.split('\n').map((line: string) => line.trim().replace(/^pnpm --config\.verifyDepsBeforeRun=warn /,'pnpm ')))
    }
    expect(commands.filter(line => line === 'pnpm run build')).toHaveLength(1)
    expect(commands.filter(line => line.startsWith('pnpm install'))).toEqual(file === 'publish-production-runtime.yml'
      ? ['pnpm install --frozen-lockfile --ignore-scripts', 'pnpm install --frozen-lockfile']
      : ['pnpm install --frozen-lockfile'])
    const build = commands.indexOf('pnpm run build')
    const pack = commands.findIndex(line => /^(pnpm (?:--config\.\S+ )*(?:run pack:runtime|pack)|npm pack)/.test(line))
    if (pack !== -1) expect(pack).toBeGreaterThan(build)
  })

  it('uses the locked pnpm packer for bundled dependencies and preserves npm provenance/integrity publishing', async () => {
    const source = await workflow('publish-plugin-release.yml')
    const definition = parse(source)
    const prepare = definition.jobs.prepare.steps.map((step: any) => step.run ?? '').join('\n')
    const publish = definition.jobs.publish.steps.map((step: any) => step.run ?? '').join('\n')
    const npmStep = definition.jobs.publish.steps.find((step: any) => step.id === 'npm')
    const readbackStep = definition.jobs.publish.steps.find((step: any) => step.run?.includes('wait-for-npm-release.mjs'))
    const pack = 'pnpm --config.verifyDepsBeforeRun=warn --config.ignore-scripts=true pack --pack-destination "$pack_directory"'
    expect(prepare).toContain(pack)
    expect(publish).toContain(pack)
    expect(source).not.toMatch(/\bnpm pack\b/)
    expect(publish).toContain('npm publish "$RELEASE_TARBALL" --access public "$provenance_flag"')
    expect(publish).toContain('provenance_flag=--provenance=false')
    expect(publish).toContain('provenance_flag=--provenance')
    expect(npmStep.env.REPO_PRIVATE).toBe('${{ github.event.repository.private }}')
    expect(readbackStep.env.REQUIRE_PROVENANCE).toBe("${{ github.event.repository.private && 'false' || 'true' }}")
    expect(publish).toContain('registry_integrity')
    expect(publish).toContain('RELEASE_INTEGRITY')
    expect(prepare.indexOf('pnpm run build')).toBeLessThan(prepare.indexOf(pack))

    const miniapp = parse(await workflow('publish-miniapp-cli.yml'))
    const miniappNpmStep = miniapp.jobs.publish.steps.find((step: any) => step.id === 'npm')
    const miniappReadbackStep = miniapp.jobs.publish.steps.find((step: any) => step.run?.includes('wait-for-npm-release.mjs'))
    expect(miniappNpmStep.env.REPO_PRIVATE).toBe('${{ github.event.repository.private }}')
    expect(miniappNpmStep.run).toContain('npm publish "$RELEASE_TARBALL" --access public "$provenance_flag"')
    expect(miniappNpmStep.run).toContain('provenance_flag=--provenance=false')
    expect(miniappReadbackStep.env.REQUIRE_PROVENANCE).toBe("${{ github.event.repository.private && 'false' || 'true' }}")
  })

  it.each(['publish-plugin-release.yml', 'prepare-plugin-release.yml'])(
    'writes release metadata before dependency installation in %s', async (file) => {
      const definition = parse(await workflow(file))
      const steps = definition.jobs.prepare.steps
      const version = steps.findIndex((step: { run?: string }) => step.run?.includes('node scripts/prepare-plugin-release.mjs'))
      const install = steps.findIndex((step: { run?: string }) => step.run?.includes('pnpm install'))
      expect(version).toBeGreaterThan(-1)
      expect(install).toBeGreaterThan(version)
      expect(definition.jobs.prepare.needs).toBe('tests')
      expect(definition.jobs.tests.with.ref).toBe('${{ github.sha }}')
      expect(steps.some((step: { run?: string }) => step.run?.includes('pnpm test'))).toBe(false)
    },
  )

  it.each([
    ['publish-production-runtime.yml', 'publish-runtime', 'false'],
    ['publish-pre-release-runtime.yml', 'build-runtime', 'true'],
  ])('keeps the independent Runtime test switch in %s', async (file, jobName, defaultValue) => {
    const definition = parse(await workflow(file))
    expect(definition.jobs.tests.with.enabled).toBe(defaultValue === 'true')
    expect(definition.jobs.tests.uses).toBe('./.github/workflows/test-shards.yml')
    expect(definition.jobs[jobName].needs).toBe('tests')
    expect(definition.jobs[jobName].if).toBe("${{ !cancelled() && (needs.tests.result == 'success' || needs.tests.result == 'skipped') }}")
  })

  it('runs tests while preparing the release but not while publishing npm', async () => {
    const release = await workflow('publish-plugin-release.yml')

    const definition = parse(release)
    expect(definition.jobs.tests.uses).toBe('./.github/workflows/test-shards.yml')
    expect(definition.jobs.prepare.needs).toBe('tests')
    expect(definition.jobs.publish.needs).toBe('prepare')
    expect(release).not.toContain('pnpm test')
  })

  it('starts npm publishing and production runtime dispatch independently after prepare', async () => {
    const release = await workflow('publish-plugin-release.yml')
    const definition = parse(release)
    const dispatchJob = definition.jobs['dispatch-runtime-publish']
    const dispatch = dispatchJob.steps[0]

    expect(release).toContain('  pull_request:\n')
    expect(release).not.toContain('pull_request_target:')
    expect(definition.jobs.publish.needs).toBe('prepare')
    expect(dispatchJob.needs).toBe('prepare')
    expect(dispatchJob.if).toBe("needs.prepare.result == 'success'")
    expect(definition.jobs.prepare.outputs.version).toBe('${{ steps.result.outputs.version }}')
    expect(dispatch.env.RELEASE_SHA).toBe('${{ needs.prepare.outputs.release_sha }}')
    expect(dispatch.env.VERSION).toBe('${{ needs.prepare.outputs.version }}')
    expect(JSON.stringify(dispatchJob)).not.toMatch(/needs\.publish|secrets\./)
    const production = parse(await workflow('publish-production-runtime.yml'))
    expect(production.on.repository_dispatch.types).toContain('arkme-plugin-release-prepared')
    expect(dispatch.env.BUILD_CREATOR).toBe('${{ github.event.pull_request.merged_by.login }}')
    expect(dispatch.run).toContain('build_creator: $build_creator')
    expect(production['run-name']).toContain('github.event.client_payload.build_creator')
    expect(dispatch.run).toContain('arkme-plugin-release-prepared')
  })

  it('validates the trusted production release before building its exact SHA', async () => {
    const production = await workflow('publish-production-runtime.yml')
    const validation = production.indexOf('name: 验证生产版本与提交')
    const exactCheckout = production.indexOf('name: 检出精确发布提交')
    const publish = production.indexOf('node scripts/production-runtime-release.mjs publish')

    expect(production).toContain('repository_dispatch:')
    expect(parse(production).on.repository_dispatch.types).toContain('arkme-plugin-release-published')
    expect(production).toContain('group: plugin-production-runtime-publish')
    expect(production).toContain('queue: max')
    expect(production).toContain('cancel-in-progress: false')
    expect(production).toContain('environment: production')
    expect(production).toContain('contents: read')
    expect(production).toContain('ref: master')
    expect(production).toContain('persist-credentials: false')
    expect(production).toContain('git merge-base --is-ancestor "$RELEASE_SHA" origin/master')
    expect(validation).toBeGreaterThan(0)
    expect(exactCheckout).toBeGreaterThan(validation)
    expect(publish).toBeGreaterThan(exactCheckout)
    expect(parse(production).jobs.tests.uses).toBe('./.github/workflows/test-shards.yml')
    expect(production).toContain('pnpm run typecheck')
    expect(production).toContain('pnpm run build')
    expect(production).toContain('pnpm run pack:runtime')
    expect(production).toContain('ARKME_RELEASE_SOURCE_SHA: ${{ github.event.client_payload.release_sha }}')
    expect(production).toContain('ARKME_BACKEND_BASE_URL: ${{ secrets.ARKME_BACKEND_BASE_URL }}')
    expect(production).toContain('ARKME_CI_TRIGGER_SECRET: ${{ secrets.ARKME_CI_TRIGGER_SECRET }}')
    expect(production).toContain('DEBUG: ""')
    const steps = parse(production).jobs['publish-runtime'].steps
    const source = steps.find((step: any) => step.name === '检出精确发布提交')
    expect(source.with.ref).toBe('${{ github.event.client_payload.release_sha }}')
    expect(source.with.path).toBe('runtime-source')
    expect(steps.find((step: any) => step.name === '校验、构建并打包 Runtime 与 Web 制品')['working-directory']).toBe('runtime-source')
    expect(steps.filter((step: any) => step.env?.OPENAI_API_KEY)).toHaveLength(1)
    expect(production).not.toContain('vars.ARKME_BACKEND_BASE_URL')
    expect(production).not.toContain('request-arkme-build.sh')
    expect(production).not.toContain('/arkme-plugin/build')
  })

  it('builds a serial next-patch pre-release from the exact pushed SHA without npm publishing', async () => {
    const preRelease = await workflow('publish-pre-release-runtime.yml')
    const buildStart = preRelease.indexOf('  build-runtime:')
    const publishStart = preRelease.indexOf('  publish-runtime:')
    const buildJob = preRelease.slice(buildStart, publishStart)
    const publishJob = preRelease.slice(publishStart)

    expect(preRelease).toContain('push:')
    expect(preRelease).toContain('branches: [pre-release]')
    expect(preRelease).toContain('group: plugin-pre-release-runtime-publish')
    expect(preRelease).toContain('queue: max')
    expect(preRelease).toContain('cancel-in-progress: false')
    expect(buildStart).toBeGreaterThan(0)
    expect(publishStart).toBeGreaterThan(buildStart)
    expect(buildJob).not.toContain('environment: pre-release')
    expect(buildJob).not.toContain('secrets.')
    expect(buildJob).toContain('uses: actions/upload-artifact@v4')
    expect(publishJob).toContain('needs: build-runtime')
    expect(publishJob).toContain('environment: pre-release')
    expect(publishJob).toContain('ref: master')
    expect(publishJob).toContain('uses: actions/download-artifact@v4')
    expect(publishJob).toContain('ARKME_RUNTIME_ARTIFACT_DIR: trusted-runtime-artifact')
    expect(preRelease).toContain('contents: read')
    expect(preRelease).toContain('ref: ${{ github.sha }}')
    expect(preRelease).toContain('persist-credentials: false')
    expect(preRelease).toContain('node scripts/prepare-runtime-version.mjs --run-number "$GITHUB_RUN_NUMBER"')
    expect(parse(preRelease).jobs['build-runtime'].needs).toBe('tests')
    expect(preRelease).toContain('pnpm run typecheck')
    expect(buildJob).toContain('pnpm install --frozen-lockfile')
    expect(buildJob).toContain('pnpm --config.verifyDepsBeforeRun=warn run build')
    expect(buildJob).toContain('pnpm --config.verifyDepsBeforeRun=warn run pack:runtime')
    expect(preRelease).toContain('node scripts/publish-runtime-artifact.mjs')
    expect(preRelease).toContain('ARKME_RELEASE_SOURCE_SHA: ${{ github.sha }}')
    expect(preRelease).toContain('ARKME_BACKEND_BASE_URL: ${{ secrets.ARKME_BACKEND_BASE_URL }}')
    expect(preRelease).toContain('ARKME_CI_TRIGGER_SECRET: ${{ secrets.ARKME_CI_TRIGGER_SECRET }}')
    expect(publishJob).toContain('DEBUG: ""')
    expect(preRelease).not.toContain('pull_request_target')
    expect(preRelease).not.toContain('vars.ARKME_BACKEND_BASE_URL')
    expect(preRelease).not.toContain('npm publish')
    expect(preRelease).not.toContain('request-arkme-build.sh')
    expect(preRelease).not.toContain('/arkme-plugin/build')
    expect(parse(preRelease).jobs.tests.with.ref).toBe('${{ github.sha }}')
    expect(preRelease.indexOf('node scripts/prepare-runtime-version.mjs')).toBeLessThan(
      preRelease.indexOf('pnpm --config.verifyDepsBeforeRun=warn run build'),
    )
  })

  it('requires code-owner review for workflows and scripts that can access publishing secrets', async () => {
    const codeOwners = await readFile(path.join(repositoryRoot, '.github', 'CODEOWNERS'), 'utf8')

    expect(codeOwners).toContain('/.github/CODEOWNERS @SimonHe-1D3E')
    expect(codeOwners).toContain('/.github/workflows/ @SimonHe-1D3E')
    expect(codeOwners).toContain('/.github/scripts/ @SimonHe-1D3E')
    expect(codeOwners).toContain('/scripts/publish-runtime-artifact.mjs @SimonHe-1D3E')
    expect(codeOwners).toContain('/scripts/production-runtime-release.mjs @SimonHe-1D3E')
    expect(codeOwners).toContain('/scripts/runtime-release-notes.mjs @SimonHe-1D3E')
    expect(codeOwners).toContain('/package.json @SimonHe-1D3E')
    expect(codeOwners).toContain('/pnpm-lock.yaml @SimonHe-1D3E')
  })

  it('wires plugin build webhook notifications only in trusted non-deploying fault-tolerant jobs without hardcoding webhook URLs', async () => {
    const productionRaw = await workflow('publish-production-runtime.yml')
    const preReleaseRaw = await workflow('publish-pre-release-runtime.yml')
    for (const content of [productionRaw, preReleaseRaw]) {
      expect(content).not.toContain('bot.jotmo.cc/api/public/v1/bot/webhook/')
    }

    const assertTrustedNotifyJob = (job: any, envName: string, expectedPhase: 'start' | 'finish') => {
      expect(job['continue-on-error']).toBe(true)
      expect(job['timeout-minutes']).toBeLessThanOrEqual(2)
      expect(job.permissions).toEqual({ contents: 'read' })
      expect(job.environment).toEqual({ name: envName, deployment: false })
      const checkout = job.steps.find((step: any) => step.uses === 'actions/checkout@v4')
      expect(checkout.with.ref).toBe('master')
      expect(checkout.with['persist-credentials']).toBe(false)
      const notifyStep = job.steps.find((step: any) => String(step.run ?? '').includes(`.github/scripts/notify-plugin-build.mjs ${expectedPhase}`))
      expect(notifyStep).toBeDefined()
      expect(notifyStep['continue-on-error']).toBe(true)
      expect(notifyStep.env.ARKME_BUILD_WEBHOOK_URL).toBe('${{ secrets.ARKME_BUILD_WEBHOOK_URL }}')
      expect(notifyStep.env.ARKME_BUILD_WEBHOOK_TOKEN).toBe('${{ secrets.ARKME_BUILD_WEBHOOK_TOKEN }}')
      expect(notifyStep.env.ARKME_BUILD_WEBHOOK_SUBJECT_UID).toBe('${{ secrets.ARKME_BUILD_WEBHOOK_SUBJECT_UID }}')
    }

    const production = parse(productionRaw)
    const prodStartStep = production.jobs['publish-runtime'].steps.find((step: any) =>
      String(step.run ?? '').includes('.github/scripts/notify-plugin-build.mjs start'),
    )
    expect(prodStartStep).toBeDefined()
    expect(prodStartStep['continue-on-error']).toBe(true)
    expect(prodStartStep.env.ARKME_BUILD_WEBHOOK_URL).toBe('${{ secrets.ARKME_BUILD_WEBHOOK_URL }}')
    expect(prodStartStep.env.ARKME_BUILD_WEBHOOK_SUBJECT_UID).toBe('${{ secrets.ARKME_BUILD_WEBHOOK_SUBJECT_UID }}')
    assertTrustedNotifyJob(production.jobs['notify-finish'], 'production', 'finish')
    expect(production.jobs['notify-finish'].needs).toEqual(['tests', 'publish-runtime'])
    expect(production.jobs['notify-finish'].if).toBe('always()')
    expect(production.jobs['publish-runtime'].outputs.started_at).toBe('${{ steps.notify-start.outputs.started_at }}')
    expect(production.jobs['notify-finish'].steps.at(-1).env.ARKME_BUILD_STARTED_AT).toBe('${{ needs.publish-runtime.outputs.started_at }}')

    const preRelease = parse(preReleaseRaw)
    expect(JSON.stringify(preRelease.jobs['build-runtime'])).not.toContain('ARKME_BUILD_WEBHOOK')
    expect(JSON.stringify(preRelease.jobs.tests)).not.toContain('notify-start')
    expect(JSON.stringify(preRelease.jobs['build-runtime'].needs)).not.toContain('notify-start')
    expect(JSON.stringify(preRelease.jobs['publish-runtime'].needs)).not.toContain('notify-start')
    assertTrustedNotifyJob(preRelease.jobs['notify-start'], 'pre-release', 'start')
    assertTrustedNotifyJob(preRelease.jobs['notify-finish'], 'pre-release', 'finish')
    expect(preRelease.jobs['notify-start'].outputs.started_at).toBe('${{ steps.notify.outputs.started_at }}')
    expect(preRelease.jobs['notify-finish'].steps.at(-1).env.ARKME_BUILD_STARTED_AT).toBe('${{ needs.notify-start.outputs.started_at }}')
    expect(preRelease.jobs['notify-finish'].needs).toEqual(['notify-start', 'tests', 'build-runtime', 'publish-runtime'])
    expect(preRelease.jobs['notify-finish'].if).toBe('always()')
  })
})
