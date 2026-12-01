// Called only after the backend confirms publication. No OSS credentials or API.
module.exports = async function cleanupArtifacts({github, context, core, environment, version}) {
  if (!['pre-release', 'production'].includes(environment)) throw new Error('Invalid environment');
  if (environment === 'production' && !/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('Invalid release version');
  const scope = {owner: context.repo.owner, repo: context.repo.repo};
  // Snapshot all pages before deleting: deletion changes pagination offsets.
  const artifacts = await github.paginate(github.rest.actions.listWorkflowRunArtifacts, {
    ...scope, run_id: context.runId, per_page: 100,
  });
  const matches = environment === 'pre-release'
    ? name => ['arkme-pre-release-runtime', 'arkme-pre-release-web'].includes(name)
    : name => name.startsWith(`production-release-notes-${version}-`) && /^\d+$/.test(name.slice(`production-release-notes-${version}-`.length));
  let deleted = 0, bytes = 0, failures = 0;
  for (const artifact of artifacts) {
    if (artifact.expired || !matches(artifact.name)) continue;
    // Also fail closed if the API returns evidence from another run.
    if (artifact.workflow_run?.id && artifact.workflow_run.id !== context.runId) continue;
    try {
      await github.rest.actions.deleteArtifact({...scope, artifact_id: artifact.id});
      deleted++;
      bytes += artifact.size_in_bytes || 0;
      core.info(`Deleted GitHub artifact: ${artifact.name} (${artifact.size_in_bytes || 0} bytes)`);
    } catch (error) {
      if (error.status === 404) {
        core.info(`GitHub artifact already removed: ${artifact.name}`);
      } else {
        failures++;
        core.warning(`Failed to delete GitHub artifact ${artifact.id} (HTTP ${error.status || 'unknown'})`);
      }
    }
  }
  core.info(`GitHub artifact cleanup: deleted=${deleted}, bytes=${bytes}, failed=${failures}`);
  if (failures) throw new Error(`Failed to delete ${failures} GitHub artifacts; rerun cleanup`);
  return {deleted, bytes};
};
