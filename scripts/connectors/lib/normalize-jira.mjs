/**
 * Pure normalizer for Jira issues → ingestion payload.
 * Feeds delivery throughput and cycle time (goal evidence) without
 * storing issue descriptions or comments.
 */
import { areaFor, normalizeStatusCategory } from "./signals.mjs";

/**
 * JQL for the sync window. Explicit jira.jql wins; otherwise build from
 * jira.projects and jira.sync_days. Returns null when nothing is configured.
 */
export function buildJql(jiraConfig = {}) {
  if (jiraConfig.jql) return jiraConfig.jql;
  const projects = jiraConfig.projects ?? [];
  const days = jiraConfig.sync_days ?? 30;
  if (projects.length === 0) return null;
  return `project in (${projects.join(",")}) AND updated >= -${days}d ORDER BY updated DESC`;
}

/**
 * @param {object} issue - Jira REST issue (search/jql result item)
 * @param {object} ctx
 * @param {string} ctx.site - e.g. https://yourorg.atlassian.net
 * @param {Map<string, object>} ctx.byJira - roster map keyed by jira_account_id (lowercase)
 * @param {Record<string, string>} ctx.areas - project key → area
 */
export function normalizeJiraIssue(issue, ctx = {}) {
  const fields = issue.fields ?? {};
  const projectKey = fields.project?.key ?? String(issue.key).split("-")[0];
  const assigneeId = fields.assignee?.accountId ?? "";
  const person = assigneeId
    ? ctx.byJira?.get(assigneeId.toLowerCase()) ?? null
    : null;
  const site = String(ctx.site ?? "").replace(/\/$/, "");

  return {
    source: "jira",
    event_type: "issue",
    dedupe_key: `jira:issue:${issue.key}`,
    actor_id: person?.id ?? null,
    actor_name: person?.name ?? null,
    title: `${issue.key}: ${fields.summary ?? ""}`.trim(),
    repo: projectKey,
    url: site ? `${site}/browse/${issue.key}` : null,
    opened_at: fields.created ?? null,
    resolved_at: fields.resolutiondate ?? null,
    issue_status_category: normalizeStatusCategory(
      fields.status?.statusCategory?.key,
    ),
    area: areaFor(projectKey, ctx.areas),
  };
}
