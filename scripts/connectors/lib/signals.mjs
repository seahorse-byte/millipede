/**
 * Shared normalization helpers for manager-question signals.
 *
 * Areas map a repo / project key to a team area (e.g. "saw", "eve").
 * Anything unmapped is "unassigned" so coverage gaps stay visible.
 */

export const UNASSIGNED_AREA = "unassigned";
export const DEFAULT_AI_LABELS = ["ai-assisted"];

/**
 * Resolve an area from config/team-sources.json → areas.
 * Keys are matched case-insensitively against repo paths or project keys.
 */
export function areaFor(key, areas = {}) {
  if (!key) return UNASSIGNED_AREA;
  const lowered = String(key).toLowerCase();
  for (const [candidate, area] of Object.entries(areas)) {
    if (candidate.toLowerCase() === lowered && area) return area;
  }
  return UNASSIGNED_AREA;
}

function labelNames(labels = []) {
  return labels.map((label) => (typeof label === "string" ? label : label?.name ?? ""));
}

/**
 * True when any PR/MR label marks the work as AI-assisted.
 * Labels are configured in team-sources.json → ai_assisted_labels.
 */
export function isAiAssisted(labels = [], aiLabels = DEFAULT_AI_LABELS) {
  const wanted = new Set(aiLabels.map((label) => label.toLowerCase()));
  return labelNames(labels).some((name) => wanted.has(String(name).toLowerCase()));
}

/** Map GitHub review states to the normalized vocabulary used by the analyzer. */
export function normalizeReviewState(state) {
  const upper = String(state ?? "").toUpperCase();
  if (upper === "APPROVED") return "APPROVED";
  if (upper === "CHANGES_REQUESTED") return "CHANGES_REQUESTED";
  if (upper === "COMMENTED") return "COMMENTED";
  if (upper === "DISMISSED") return "DISMISSED";
  return null;
}

/**
 * Normalize a CI conclusion into success | failure | cancelled | other.
 * GitHub conclusions and GitLab pipeline statuses both pass through here.
 */
export function normalizeCiStatus(status) {
  const value = String(status ?? "").toLowerCase();
  if (value === "success") return "success";
  if (["failure", "failed", "timed_out", "startup_failure", "action_required"].includes(value)) {
    return "failure";
  }
  if (["cancelled", "canceled", "skipped"].includes(value)) return "cancelled";
  return "other";
}

/** Jira status category keys are new | indeterminate | done. */
export function normalizeStatusCategory(key) {
  const value = String(key ?? "").toLowerCase();
  if (value === "done" || value === "indeterminate" || value === "new") return value;
  return "new";
}
