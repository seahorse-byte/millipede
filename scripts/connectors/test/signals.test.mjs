import { test } from "node:test";
import assert from "node:assert/strict";
import {
  areaFor,
  isAiAssisted,
  normalizeCiStatus,
  normalizeReviewState,
  normalizeStatusCategory,
  UNASSIGNED_AREA,
} from "../lib/signals.mjs";
import { normalizeGithubRun, normalizeGitlabPipeline } from "../lib/normalize-ci.mjs";
import { buildJql, normalizeJiraIssue } from "../lib/normalize-jira.mjs";
import { isAdrFile, normalizeAdr } from "../lib/normalize-adr.mjs";

test("areaFor matches case-insensitively and falls back to unassigned", () => {
  const areas = { "snyk/Saw-MCP": "saw", FAW: "eve" };
  assert.equal(areaFor("snyk/saw-mcp", areas), "saw");
  assert.equal(areaFor("faw", areas), "eve");
  assert.equal(areaFor("other/repo", areas), UNASSIGNED_AREA);
  assert.equal(areaFor(undefined, areas), UNASSIGNED_AREA);
});

test("isAiAssisted reads string and object labels", () => {
  assert.equal(isAiAssisted([{ name: "AI-Assisted" }], ["ai-assisted"]), true);
  assert.equal(isAiAssisted(["ai-assisted"], ["ai-assisted"]), true);
  assert.equal(isAiAssisted([{ name: "bugfix" }], ["ai-assisted"]), false);
  assert.equal(isAiAssisted([], ["ai-assisted"]), false);
});

test("normalizeReviewState keeps only known review states", () => {
  assert.equal(normalizeReviewState("approved"), "APPROVED");
  assert.equal(normalizeReviewState("CHANGES_REQUESTED"), "CHANGES_REQUESTED");
  assert.equal(normalizeReviewState("COMMENTED"), "COMMENTED");
  assert.equal(normalizeReviewState("PENDING"), null);
});

test("normalizeCiStatus maps GitHub and GitLab vocabularies", () => {
  assert.equal(normalizeCiStatus("success"), "success");
  assert.equal(normalizeCiStatus("failure"), "failure");
  assert.equal(normalizeCiStatus("failed"), "failure");
  assert.equal(normalizeCiStatus("timed_out"), "failure");
  assert.equal(normalizeCiStatus("canceled"), "cancelled");
  assert.equal(normalizeCiStatus("neutral"), "other");
  assert.equal(normalizeCiStatus(null), "other");
});

test("normalizeStatusCategory defaults unknown keys to new", () => {
  assert.equal(normalizeStatusCategory("done"), "done");
  assert.equal(normalizeStatusCategory("indeterminate"), "indeterminate");
  assert.equal(normalizeStatusCategory("weird"), "new");
});

test("GitHub run normalizes to a stable ci event", () => {
  const event = normalizeGithubRun(
    {
      id: 42,
      name: "CI",
      conclusion: "failure",
      head_branch: "main",
      html_url: "https://github.com/snyk/saw-mcp/actions/runs/42",
      run_started_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:05:00Z",
    },
    "snyk/saw-mcp",
    { areas: { "snyk/saw-mcp": "saw" } },
  );
  assert.equal(event.event_type, "ci");
  assert.equal(event.dedupe_key, "github:ci:snyk/saw-mcp:42");
  assert.equal(event.ci_status, "failure");
  assert.equal(event.branch, "main");
  assert.equal(event.area, "saw");
});

test("GitLab pipeline normalizes to a stable ci event", () => {
  const event = normalizeGitlabPipeline(
    { id: 7, status: "success", ref: "main", web_url: "https://gitlab.com/p/-/pipelines/7" },
    "probely/enterprise-frontend",
    {},
  );
  assert.equal(event.dedupe_key, "gitlab:ci:probely/enterprise-frontend:7");
  assert.equal(event.ci_status, "success");
  assert.equal(event.area, UNASSIGNED_AREA);
});

test("buildJql prefers explicit jql, then projects + window", () => {
  assert.equal(buildJql({ jql: "project = FAW" }), "project = FAW");
  assert.equal(buildJql({ projects: [] }), null);
  assert.equal(
    buildJql({ projects: ["FAW", "SAW"], sync_days: 14 }),
    "project in (FAW,SAW) AND updated >= -14d ORDER BY updated DESC",
  );
});

test("Jira issue maps roster assignee, status category, and dates", () => {
  const byJira = new Map([["acc-1", { id: "alex", name: "Alex" }]]);
  const event = normalizeJiraIssue(
    {
      key: "FAW-1392",
      fields: {
        summary: "Reviewed-MR workflow",
        status: { statusCategory: { key: "done" } },
        created: "2026-11-01T09:00:00.000+0000",
        resolutiondate: "2026-11-10T09:00:00.000+0000",
        assignee: { accountId: "ACC-1" },
        project: { key: "FAW" },
      },
    },
    { site: "https://example.atlassian.net/", byJira, areas: { FAW: "eve" } },
  );
  assert.equal(event.dedupe_key, "jira:issue:FAW-1392");
  assert.equal(event.actor_id, "alex");
  assert.equal(event.issue_status_category, "done");
  assert.equal(event.resolved_at, "2026-11-10T09:00:00.000+0000");
  assert.equal(event.url, "https://example.atlassian.net/browse/FAW-1392");
  assert.equal(event.area, "eve");
});

test("Jira issue without roster match has no actor", () => {
  const event = normalizeJiraIssue(
    { key: "X-1", fields: { summary: "s", status: { statusCategory: { key: "new" } } } },
    { byJira: new Map() },
  );
  assert.equal(event.actor_id, null);
  assert.equal(event.resolved_at, null);
});

test("ADR files are detected and normalized with a date from the filename", () => {
  assert.equal(isAdrFile("0001-use-kafka.md"), true);
  assert.equal(isAdrFile("README.md"), false);
  assert.equal(isAdrFile("template.md"), false);
  assert.equal(isAdrFile("notes.txt"), false);

  const event = normalizeAdr({
    relPath: "docs/adr/2026-11-05-use-kafka.md",
    text: "# Use Kafka for events\n\nBody",
  });
  assert.equal(event.event_type, "decision");
  assert.equal(event.title, "Use Kafka for events");
  assert.equal(event.dedupe_key, "adr:docs/adr/2026-11-05-use-kafka.md");
  assert.equal(event.opened_at, "2026-11-05T00:00:00.000Z");
  assert.equal(event.area, UNASSIGNED_AREA);
});
