#!/usr/bin/env node
/**
 * Poll CI results on the default branch (GitHub Actions + GitLab pipelines).
 * Feeds the reliability signal: main-branch pass rate and recent failures.
 * Posts normalized events to ingestion /webhooks/github.
 */
import { loadEnv, envOr } from "./lib/env.mjs";
import { loadTeamSources } from "./lib/config.mjs";
import { postEvent } from "./lib/ingest.mjs";
import { refreshTeamBrain } from "./lib/brain.mjs";
import { warnIfPipelineDown } from "./lib/pipeline.mjs";
import {
  normalizeGithubRun,
  normalizeGitlabPipeline,
} from "./lib/normalize-ci.mjs";

loadEnv();

const dryRun = process.argv.includes("--dry-run");
const GITHUB_API = "https://api.github.com";
const FINISHED_GITLAB = new Set(["success", "failed", "canceled"]);

async function fetchJson(url, headers) {
  const response = await fetch(url, { headers });
  if (response.status === 404) {
    console.warn(`  ⚠ not found: ${url}`);
    return null;
  }
  if (response.status === 401 || response.status === 403) {
    console.warn(`  ⚠ access denied (${response.status}): ${url}`);
    return null;
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}: ${await response.text()}`);
  }
  return response.json();
}

async function syncGithub(sources, branch, ctx) {
  const repos = sources.github?.repos ?? [];
  const token = process.env.GITHUB_TOKEN;
  if (repos.length === 0 || !token) return 0;

  let posted = 0;
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };

  for (const repo of repos) {
    console.log(`\n→ CI github ${repo} (${branch})`);
    const data = await fetchJson(
      `${GITHUB_API}/repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&status=completed&per_page=20`,
      headers,
    );
    for (const run of data?.workflow_runs ?? []) {
      await postEvent(normalizeGithubRun(run, repo, ctx), { dryRun });
      posted++;
      console.log(`  ✓ run ${run.id} — ${run.conclusion}`);
    }
  }
  return posted;
}

async function syncGitlab(sources, branch, ctx) {
  const projects = sources.gitlab?.projects ?? [];
  const token = process.env.GITLAB_TOKEN;
  const host = (process.env.GITLAB_HOST ?? sources.gitlab?.host ?? "https://gitlab.com").replace(/\/$/, "");
  if (projects.length === 0 || !token) return 0;

  let posted = 0;
  for (const project of projects) {
    console.log(`\n→ CI gitlab ${project} (${branch})`);
    const encoded = encodeURIComponent(project);
    const pipelines = await fetchJson(
      `${host}/api/v4/projects/${encoded}/pipelines?ref=${encodeURIComponent(branch)}&per_page=20`,
      { "PRIVATE-TOKEN": token, Accept: "application/json" },
    );
    for (const pipeline of pipelines ?? []) {
      if (!FINISHED_GITLAB.has(pipeline.status)) continue;
      await postEvent(normalizeGitlabPipeline(pipeline, project, ctx), { dryRun });
      posted++;
      console.log(`  ✓ pipeline ${pipeline.id} — ${pipeline.status}`);
    }
  }
  return posted;
}

async function main() {
  const sources = loadTeamSources();
  const branch = sources.ci?.branch ?? "main";
  const ctx = { areas: sources.areas ?? {} };

  console.log(`CI sync → ${envOr("INGESTION_URL", "http://127.0.0.1:8081")}/webhooks/github`);
  console.log(`Default branch: ${branch}`);
  if (dryRun) console.log("(dry-run — no POSTs)");

  const posted =
    (await syncGithub(sources, branch, ctx)) + (await syncGitlab(sources, branch, ctx));

  console.log(`\nDone. Posted ${posted} CI run(s).`);
  warnIfPipelineDown({ posted, dryRun });
  if (!dryRun && posted > 0) {
    await refreshTeamBrain();
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
