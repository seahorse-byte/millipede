#!/usr/bin/env node
/**
 * Poll Jira issues matching a JQL window (delivery throughput + cycle time).
 * Jira stays the source of truth; this only mirrors status, dates, and project.
 *
 * Config: config/team-sources.json → jira.projects (project keys) or jira.jql
 * Env:    JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN (.env.local or 1Password)
 */
import { loadEnv, requireEnv, envOr } from "./lib/env.mjs";
import { loadDirectReports, buildRosterMaps } from "./lib/roster.mjs";
import { loadTeamSources } from "./lib/config.mjs";
import { postEvent } from "./lib/ingest.mjs";
import { refreshTeamBrain } from "./lib/brain.mjs";
import { warnIfPipelineDown } from "./lib/pipeline.mjs";
import { buildJql, normalizeJiraIssue } from "./lib/normalize-jira.mjs";

loadEnv();

const dryRun = process.argv.includes("--dry-run");
const MAX_PAGES = 10;
const FIELDS = ["summary", "status", "created", "resolutiondate", "assignee", "project"];

async function searchIssues(site, auth, jql) {
  const issues = [];
  let nextPageToken;

  for (let page = 0; page < MAX_PAGES; page++) {
    const body = { jql, maxResults: 100, fields: FIELDS };
    if (nextPageToken) body.nextPageToken = nextPageToken;

    const response = await fetch(`${site}/rest/api/3/search/jql`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(body),
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error(`Jira auth denied (${response.status}) — check JIRA_EMAIL / JIRA_API_TOKEN`);
    }
    if (!response.ok) {
      throw new Error(`Jira search ${response.status}: ${await response.text()}`);
    }

    const data = await response.json();
    issues.push(...(data.issues ?? []));
    if (data.isLast || !data.nextPageToken) break;
    nextPageToken = data.nextPageToken;
  }
  return issues;
}

async function main() {
  const sources = loadTeamSources();
  const jiraConfig = sources.jira ?? {};
  const site = requireEnv("JIRA_SITE").replace(/\/$/, "");
  const email = requireEnv("JIRA_EMAIL");
  const token = requireEnv("JIRA_API_TOKEN");
  const jql = buildJql(jiraConfig);

  if (!jql) {
    console.error("No Jira scope — set jira.projects or jira.jql in config/team-sources.json");
    process.exit(1);
  }

  const auth = Buffer.from(`${email}:${token}`).toString("base64");
  const { byJira } = buildRosterMaps(loadDirectReports());
  const ctx = { site, byJira, areas: sources.areas ?? {} };

  console.log(`Jira sync → ${envOr("INGESTION_URL", "http://127.0.0.1:8081")}/webhooks/github`);
  console.log(`JQL: ${jql}`);
  if (dryRun) console.log("(dry-run — no POSTs)");

  const issues = await searchIssues(site, auth, jql);
  let posted = 0;
  for (const issue of issues) {
    await postEvent(normalizeJiraIssue(issue, ctx), { dryRun });
    posted++;
  }

  console.log(`\nDone. Posted ${posted} Jira issue(s).`);
  warnIfPipelineDown({ posted, dryRun });
  if (!dryRun && posted > 0) {
    await refreshTeamBrain();
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
