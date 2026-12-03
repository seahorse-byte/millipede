# Manager questions and signals

The Leadership view (`/leadership` in Team Radar) answers manager questions, not
just PR counts. Each question maps to a small set of team-level signals.

Rules that apply to every signal:

- **Team or area level only.** No per-person scores or rankings.
- **Small samples are gated.** Ratios and percentiles show `—` below `min_sample`
  (default 5), with a note explaining why.
- **Freshness is per stream.** A stream is `source:event_type` (for example
  `github:pr`, `github:activity` for reviews, `github:ci`, `jira:issue`).
  Each stream reports `fresh`, `stale`, or `empty`. The run is `fresh` only when
  every expected stream is fresh. One healthy stream never hides another
  stream's failure (`partial` or `blocked`). Platform-level freshness would hide a
  broken CI sync behind a working PR sync, so it is not used.
- **Team health is not automated.** It stays a manual 1:1 check-in and is parked
  in the UI.

## Questions and signals

| Question | Signals | Source |
|----------|---------|--------|
| Who carries review load? (ownership) | Active reviewers, top reviewer share of reviews | GitHub/GitLab reviews |
| Is work flowing or stuck? (capacity) | Open non-draft PRs, PRs idle 48h+ | PR/MR state |
| Are we working across areas? (coherence) | Reviews outside the reviewer's home area, areas with activity | PR/MR + `areas` mapping |
| Is main healthy? (reliability) | Default-branch CI pass rate and failures, reverts merged | CI runs (GitHub Actions, GitLab pipelines) |
| Is AI use changing review outcomes? (learning) | AI-assisted PR share, changes-requested rate AI vs human | PR labels (`ai_assisted_labels`) |
| Are we shipping faster? (speed) | Median PR/MR lead time (open to merge), PRs merged | PR/MR timestamps |
| Are we hitting goals? (goals) | Issues completed, median cycle time, WIP | Jira |
| Are decisions recorded? (judgment) | ADRs dated in the window | `docs/adr` in the repo |
| Is the team healthy? (team_health) | Parked: manual 1:1 check-in only | none |

## Definitions and caveats

- **Windows** use ingestion time (`created_at`) unless the event has a real
  timestamp (`merged_at`, `opened_at`, `resolved_at`). Ingestion time is within one
  poll interval of the real event time.
- **Lead time** is `opened_at` → `merged_at` for merged PRs and MRs.
- **Changes-requested rate** counts PRs that received at least one
  `changes_requested` review. Legacy rows without `review_state` are not counted.
- **AI-assisted** is a label match only. Rows ingested before the label was
  configured default to `ai_assisted = false`, which reads as "human-only" and
  is not a claim about how the PR was written.
- **Area coverage** shows what share of active PRs/MRs map to a team area. Until
  `areas` is filled in, every PR is `unassigned` and the area-based signals are
  gated (`—`).
- **Expected streams** come from `RADAR_EXPECTED_SOURCES` (default
  `github:pr,gitlab:pr`). Add `github:ci`, `gitlab:ci`, `jira:issue`, or
  `adr:decision` once those connectors run on your machine. An expected stream
  with no events shows as `empty` and makes the overall run `partial` (or
  `blocked` when no expected stream is fresh).

## Configuration

See `config/README.md` (section "Manager signals") for `areas`,
`ai_assisted_labels`, `ci.branch`, `adr.dir`, the Jira environment variables, and
`RADAR_EXPECTED_SOURCES`.

## Endpoints

- `GET /api/source-freshness?stale_hours=72` on the analyzer (`:8082`)
- `GET /api/manager/questions?days=30|90` on the analyzer (`:8082`)
