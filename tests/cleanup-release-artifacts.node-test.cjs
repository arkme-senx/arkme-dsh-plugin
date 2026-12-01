const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const cleanup = require('../.github/scripts/cleanup-release-artifacts.cjs');
function fixture(artifacts, errors = {}) {
  const calls = [], warnings = [];
  const list = () => {};
  return {
    calls, warnings,
    args: {
      environment: 'pre-release', context: {repo: {owner: 'owner', repo: 'client'}, runId: 42},
      core: {info() {}, warning(message) {warnings.push(message);}},
      github: {
        paginate: async (endpoint, params) => {
          assert.equal(endpoint, list);
          assert.deepEqual(params, {owner: 'owner', repo: 'client', run_id: 42, per_page: 100});
          calls.push('snapshot'); return artifacts;
        },
        rest: {actions: {
          listWorkflowRunArtifacts: list,
          deleteArtifact: async params => {
            assert.equal(params.owner, 'owner'); assert.equal(params.repo, 'client');
            calls.push(params.artifact_id);
            if (errors[params.artifact_id]) throw errors[params.artifact_id];
          },
        }},
      },
    },
  };
}
test('test publication removes only Runtime and Web artifacts from this run', async () => {
  const f = fixture([
    {id: 1, name: 'arkme-pre-release-runtime', size_in_bytes: 100},
    {id: 2, name: 'arkme-pre-release-web', size_in_bytes: 200},
    {id: 3, name: 'test-results-42-1-1'},
    {id: 4, name: 'production-release-notes-3.0.89-1'},
    {id: 5, name: 'arkme-pre-release-web', expired: true},
    {id: 6, name: 'arkme-pre-release-runtime', workflow_run: {id: 99}},
  ]);
  assert.deepEqual(await cleanup(f.args), {deleted: 2, bytes: 300});
  assert.deepEqual(f.calls, ['snapshot', 1, 2]);
});
test('production removes only exact version notes across attempts', async () => {
  const f = fixture([
    {id: 1, name: 'production-release-notes-3.0.89-1'},
    {id: 2, name: 'production-release-notes-3.0.89-2'},
    {id: 3, name: 'production-release-notes-3.0.88-1'},
    {id: 4, name: 'production-release-notes-3.0.89-1-backup'},
    {id: 5, name: 'arkme-pre-release-web'},
  ]);
  await cleanup({...f.args, environment: 'production', version: '3.0.89'});
  assert.deepEqual(f.calls, ['snapshot', 1, 2]);
});
test('404 is idempotent; other errors are reported without stopping remaining deletions', async () => {
  const items = [{id: 1, name: 'arkme-pre-release-runtime'}, {id: 2, name: 'arkme-pre-release-web'}];
  const missing = fixture(items, {1: {status: 404}});
  assert.deepEqual(await cleanup(missing.args), {deleted: 1, bytes: 0});
  const denied = fixture(items, {1: {status: 403}});
  await assert.rejects(cleanup(denied.args), /Failed to delete 1/);
  assert.deepEqual(denied.calls, ['snapshot', 1, 2]);
  assert.equal(denied.warnings.length, 1);
});
test('invalid scope and list failures perform no deletions', async () => {
  const f = fixture([]);
  await assert.rejects(cleanup({...f.args, environment: 'other'}), /Invalid environment/);
  await assert.rejects(cleanup({...f.args, environment: 'production', version: ''}), /Invalid release version/);
  f.args.github.paginate = async () => {throw new Error('unavailable');};
  await assert.rejects(cleanup(f.args), /unavailable/);
  assert.deepEqual(f.calls, []);
});
test('both workflow cleanup jobs require successful publication and no cancellation', () => {
  for (const env of ['pre-release', 'production']) {
    const workflow = readFileSync(`.github/workflows/publish-${env}-runtime.yml`, 'utf8');
    const job = workflow.split('  cleanup-artifacts:\n')[1].split('  notify-finish:\n')[0];
    assert.match(job, /needs: publish-runtime/);
    assert.ok(job.includes("if: ${{ !cancelled() && needs.publish-runtime.result == 'success' }}"));
    assert.match(job, /continue-on-error: true/);
    assert.match(job, /actions: write/);
    assert.ok(job.includes(`RELEASE_ENVIRONMENT: ${env}`));
    assert.doesNotMatch(job, /secrets\./);
  }
});
