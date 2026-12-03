/**
 * Pure normalizers for CI pipeline runs on the default branch.
 * Output feeds the reliability signal (main-branch pass rate).
 */
import { areaFor, normalizeCiStatus } from "./signals.mjs";

/** GitHub Actions workflow run → ingestion payload. */
export function normalizeGithubRun(run, repo, ctx = {}) {
  return {
    source: "github",
    event_type: "ci",
    dedupe_key: `github:ci:${repo}:${run.id}`,
    title: run.name ?? `run ${run.id}`,
    repo,
    url: run.html_url,
    ci_status: normalizeCiStatus(run.conclusion),
    branch: run.head_branch ?? null,
    opened_at: run.run_started_at ?? run.created_at ?? null,
    updated_at: run.updated_at ?? null,
    area: areaFor(repo, ctx.areas),
  };
}

/** GitLab pipeline → ingestion payload. */
export function normalizeGitlabPipeline(pipeline, project, ctx = {}) {
  return {
    source: "gitlab",
    event_type: "ci",
    dedupe_key: `gitlab:ci:${project}:${pipeline.id}`,
    title: `pipeline #${pipeline.id}`,
    repo: project,
    url: pipeline.web_url,
    ci_status: normalizeCiStatus(pipeline.status),
    branch: pipeline.ref ?? null,
    opened_at: pipeline.created_at ?? null,
    updated_at: pipeline.updated_at ?? null,
    area: areaFor(project, ctx.areas),
  };
}
