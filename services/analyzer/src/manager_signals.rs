//! Manager-question signals: source freshness and the leadership metric set.
//!
//! Windows use ingestion time (`created_at`) unless a real event time exists
//! (`merged_at`, `opened_at`, `resolved_at`). Metrics are team- or area-level only;
//! no per-person scores. Team health is intentionally absent (manual check-in only).

use axum::{
    extract::{Query, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use tracing::warn;

use crate::signal_math::{
    classify_source, clamp_window_days, gate_value, overall_status, DEFAULT_STALE_HOURS,
};
use crate::AppState;

/// Streams that must be fresh for a run to count as fully fresh by default.
/// Add `github:ci`, `jira:issue`, `adr:decision`, etc. via `RADAR_EXPECTED_SOURCES`
/// once those connectors run on the machine.
const DEFAULT_EXPECTED_SOURCES: &str = "github:pr,gitlab:pr";

/// Latest state per PR/MR (one row per repo + number), with derived flags.
/// Referenced as `{prs}` in metric SQL and replaced at runtime.
const PRS_CTE: &str = r#"prs AS (
    SELECT DISTINCT ON (repo, pr_number)
        repo,
        pr_number,
        COALESCE(pr_state, 'open') AS state,
        COALESCE(pr_draft, FALSE) AS draft,
        COALESCE(area, 'unassigned') AS area,
        COALESCE(ai_assisted, FALSE) AS ai_assisted,
        title,
        opened_at,
        merged_at,
        COALESCE(pr_updated_at, created_at) AS updated_at,
        EXISTS (
            SELECT 1 FROM team_events cr
            WHERE cr.review_state = 'CHANGES_REQUESTED'
              AND cr.repo = team_events.repo
              AND cr.pr_number = team_events.pr_number
        ) AS has_changes_requested
    FROM team_events
    WHERE event_type = 'pr' AND repo IS NOT NULL AND pr_number IS NOT NULL
    ORDER BY repo, pr_number, created_at DESC
)"#;

struct QuestionSpec {
    id: &'static str,
    title: &'static str,
    question: &'static str,
    /// Parked questions are listed for completeness but have no automated metrics.
    parked: bool,
}

const QUESTIONS: &[QuestionSpec] = &[
    QuestionSpec {
        id: "ownership",
        title: "Ownership",
        question: "Is review and decision-making spreading beyond me?",
        parked: false,
    },
    QuestionSpec {
        id: "capacity",
        title: "Capacity",
        question: "Is the team's load sustainable?",
        parked: false,
    },
    QuestionSpec {
        id: "coherence",
        title: "SAW ↔ EVO coherence",
        question: "Is the cross-team bridge real, not just meetings?",
        parked: false,
    },
    QuestionSpec {
        id: "reliability",
        title: "Reliability",
        question: "Is E2E and quality delivery dependable?",
        parked: false,
    },
    QuestionSpec {
        id: "learning",
        title: "AI-era learning",
        question: "Is AI adoption improving outcomes, not just volume?",
        parked: false,
    },
    QuestionSpec {
        id: "speed",
        title: "Delivery speed",
        question: "How long does work take from open to merge?",
        parked: false,
    },
    QuestionSpec {
        id: "goals",
        title: "Delivery goals",
        question: "Is goal work in Jira moving and finishing?",
        parked: false,
    },
    QuestionSpec {
        id: "judgment",
        title: "Judgment",
        question: "Are decisions being made and recorded?",
        parked: false,
    },
    QuestionSpec {
        id: "team_health",
        title: "Team health",
        question: "Is the team okay?",
        parked: true,
    },
];

struct MetricSpec {
    id: &'static str,
    label: &'static str,
    unit: &'static str,
    question: &'static str,
    /// Minimum sample before a ratio or percentile is shown.
    min_sample: i64,
    /// SQL returning `(value float8, sample bigint)`. Use `{prs}` for the PR CTE.
    sql: &'static str,
}

const METRICS: &[MetricSpec] = &[
    // Ownership
    MetricSpec {
        id: "reviewers_active",
        label: "Active reviewers",
        unit: "count",
        question: "ownership",
        min_sample: 0,
        sql: "SELECT COUNT(DISTINCT actor_id)::float8, COUNT(*)::bigint FROM team_events \
              WHERE review_state IS NOT NULL AND actor_id IS NOT NULL \
                AND created_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    MetricSpec {
        id: "top_reviewer_share",
        label: "Share of reviews by the top reviewer",
        unit: "ratio",
        question: "ownership",
        min_sample: 5,
        sql: "WITH per_reviewer AS ( \
                SELECT actor_id, COUNT(*)::float8 AS n FROM team_events \
                WHERE review_state IS NOT NULL AND actor_id IS NOT NULL \
                  AND created_at::timestamptz >= NOW() - make_interval(days => $1) \
                GROUP BY actor_id) \
              SELECT MAX(n) / NULLIF(SUM(n), 0), COALESCE(SUM(n), 0)::bigint FROM per_reviewer",
    },
    // Capacity
    MetricSpec {
        id: "open_prs",
        label: "Open PRs/MRs (non-draft)",
        unit: "count",
        question: "capacity",
        min_sample: 0,
        sql: "WITH {prs} SELECT COUNT(*)::float8, COUNT(*)::bigint FROM prs \
              WHERE state = 'open' AND NOT draft",
    },
    MetricSpec {
        id: "idle_open_prs_48h",
        label: "Open PRs idle for 48h+",
        unit: "count",
        question: "capacity",
        min_sample: 0,
        sql: "WITH {prs} SELECT (COUNT(*) FILTER (WHERE updated_at::timestamptz < NOW() - INTERVAL '48 hours'))::float8, \
                COUNT(*)::bigint FROM prs WHERE state = 'open' AND NOT draft",
    },
    // Coherence
    MetricSpec {
        id: "cross_area_review_share",
        label: "Reviews outside the reviewer's home area",
        unit: "ratio",
        question: "coherence",
        min_sample: 5,
        sql: "WITH home AS ( \
                SELECT DISTINCT ON (actor_id) actor_id, area AS home_area FROM ( \
                  SELECT actor_id, COALESCE(area, 'unassigned') AS area, COUNT(*) AS n \
                  FROM team_events WHERE event_type = 'pr' AND actor_id IS NOT NULL \
                  GROUP BY actor_id, COALESCE(area, 'unassigned')) per_area \
                ORDER BY actor_id, n DESC), \
              reviews AS ( \
                SELECT actor_id, COALESCE(area, 'unassigned') AS area FROM team_events \
                WHERE review_state IS NOT NULL AND actor_id IS NOT NULL \
                  AND created_at::timestamptz >= NOW() - make_interval(days => $1)) \
              SELECT (COUNT(*) FILTER (WHERE reviews.area <> home.home_area))::float8 \
                / NULLIF(COUNT(*), 0)::float8, COUNT(*)::bigint \
              FROM reviews JOIN home ON home.actor_id = reviews.actor_id",
    },
    MetricSpec {
        id: "areas_covered",
        label: "Mapped areas with PR activity",
        unit: "count",
        question: "coherence",
        min_sample: 0,
        sql: "WITH {prs} SELECT COUNT(DISTINCT area) FILTER (WHERE area <> 'unassigned')::float8, \
                COUNT(*)::bigint FROM prs WHERE updated_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    // Reliability
    MetricSpec {
        id: "main_ci_pass_rate",
        label: "Default-branch CI pass rate",
        unit: "ratio",
        question: "reliability",
        min_sample: 5,
        sql: "SELECT (COUNT(*) FILTER (WHERE ci_status = 'success'))::float8 \
                / NULLIF(COUNT(*) FILTER (WHERE ci_status IN ('success', 'failure')), 0)::float8, \
                COUNT(*) FILTER (WHERE ci_status IN ('success', 'failure'))::bigint \
              FROM team_events WHERE event_type = 'ci' \
                AND created_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    MetricSpec {
        id: "main_ci_failures",
        label: "Default-branch CI failures",
        unit: "count",
        question: "reliability",
        min_sample: 0,
        sql: "SELECT (COUNT(*) FILTER (WHERE ci_status = 'failure'))::float8, \
                COUNT(*) FILTER (WHERE ci_status IN ('success', 'failure'))::bigint \
              FROM team_events WHERE event_type = 'ci' \
                AND created_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    MetricSpec {
        id: "reverts_merged",
        label: "Reverts merged",
        unit: "count",
        question: "reliability",
        min_sample: 0,
        sql: "WITH {prs} SELECT \
                (COUNT(*) FILTER (WHERE state = 'merged' AND title ILIKE 'revert%' \
                  AND merged_at::timestamptz >= NOW() - make_interval(days => $1)))::float8, \
                (COUNT(*) FILTER (WHERE state = 'merged' \
                  AND merged_at::timestamptz >= NOW() - make_interval(days => $1)))::bigint \
              FROM prs",
    },
    // Learning (AI-era)
    MetricSpec {
        id: "ai_assisted_pr_share",
        label: "Share of active PRs marked AI-assisted",
        unit: "ratio",
        question: "learning",
        min_sample: 5,
        sql: "WITH {prs} SELECT (COUNT(*) FILTER (WHERE ai_assisted))::float8 \
                / NULLIF(COUNT(*), 0)::float8, COUNT(*)::bigint \
              FROM prs WHERE updated_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    MetricSpec {
        id: "changes_requested_rate_ai",
        label: "AI-assisted PRs with changes requested",
        unit: "ratio",
        question: "learning",
        min_sample: 5,
        sql: "WITH {prs} SELECT (COUNT(*) FILTER (WHERE has_changes_requested))::float8 \
                / NULLIF(COUNT(*), 0)::float8, COUNT(*)::bigint \
              FROM prs WHERE ai_assisted AND updated_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    MetricSpec {
        id: "changes_requested_rate_human",
        label: "Human-only PRs with changes requested",
        unit: "ratio",
        question: "learning",
        min_sample: 5,
        sql: "WITH {prs} SELECT (COUNT(*) FILTER (WHERE has_changes_requested))::float8 \
                / NULLIF(COUNT(*), 0)::float8, COUNT(*)::bigint \
              FROM prs WHERE NOT ai_assisted AND updated_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    // Delivery speed
    MetricSpec {
        id: "median_lead_time_hours",
        label: "Median PR/MR lead time (open to merge)",
        unit: "hours",
        question: "speed",
        min_sample: 5,
        sql: "WITH {prs} SELECT \
                percentile_cont(0.5) WITHIN GROUP (ORDER BY \
                  (EXTRACT(EPOCH FROM (merged_at::timestamptz - opened_at::timestamptz)) / 3600.0)::float8)::float8, \
                COUNT(*)::bigint \
              FROM prs WHERE state = 'merged' AND merged_at IS NOT NULL AND opened_at IS NOT NULL \
                AND merged_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    MetricSpec {
        id: "prs_merged",
        label: "PRs/MRs merged",
        unit: "count",
        question: "speed",
        min_sample: 0,
        sql: "WITH {prs} SELECT COUNT(*)::float8, COUNT(*)::bigint FROM prs \
              WHERE state = 'merged' AND merged_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    // Delivery goals (Jira)
    MetricSpec {
        id: "issues_done",
        label: "Issues completed",
        unit: "count",
        question: "goals",
        min_sample: 0,
        sql: "SELECT COUNT(*)::float8, COUNT(*)::bigint FROM team_events \
              WHERE event_type = 'issue' AND issue_status_category = 'done' \
                AND resolved_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    MetricSpec {
        id: "median_cycle_time_days",
        label: "Median issue cycle time",
        unit: "days",
        question: "goals",
        min_sample: 5,
        sql: "SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY \
                (EXTRACT(EPOCH FROM (resolved_at::timestamptz - opened_at::timestamptz)) / 86400.0)::float8)::float8, \
                COUNT(*)::bigint FROM team_events \
              WHERE event_type = 'issue' AND issue_status_category = 'done' AND opened_at IS NOT NULL \
                AND resolved_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
    MetricSpec {
        id: "wip_issues",
        label: "Issues in progress",
        unit: "count",
        question: "goals",
        min_sample: 0,
        sql: "SELECT COUNT(*)::float8, COUNT(*)::bigint FROM team_events \
              WHERE event_type = 'issue' AND issue_status_category = 'indeterminate'",
    },
    // Judgment
    MetricSpec {
        id: "decisions_recorded",
        label: "Decision records (ADRs) dated in window",
        unit: "count",
        question: "judgment",
        min_sample: 0,
        sql: "SELECT COUNT(*)::float8, COUNT(*)::bigint FROM team_events \
              WHERE event_type = 'decision' AND opened_at::timestamptz >= NOW() - make_interval(days => $1)",
    },
];

#[derive(Deserialize)]
pub struct FreshnessQuery {
    stale_hours: Option<f64>,
}

#[derive(Deserialize)]
pub struct QuestionsQuery {
    days: Option<i32>,
}

/// One ingestion stream: `source:event_type`, e.g. `github:pr`, `github:ci`.
/// Streams are judged separately so a healthy PR sync cannot mask a failing CI sync.
#[derive(Serialize)]
pub struct SourceFreshness {
    stream: String,
    status: &'static str,
    expected: bool,
    events: i64,
    latest_at: Option<String>,
    age_hours: Option<f64>,
}

#[derive(Serialize)]
pub struct FreshnessResponse {
    overall: &'static str,
    stale_hours: f64,
    expected_sources: Vec<String>,
    sources: Vec<SourceFreshness>,
}

#[derive(Serialize)]
pub struct Metric {
    id: &'static str,
    label: &'static str,
    unit: &'static str,
    value: Option<f64>,
    sample: i64,
    note: Option<&'static str>,
}

#[derive(Serialize)]
pub struct Question {
    id: &'static str,
    title: &'static str,
    question: &'static str,
    status: &'static str,
    metrics: Vec<Metric>,
}

#[derive(Serialize)]
pub struct SourceWindow {
    stream: String,
    events: i64,
}

#[derive(Serialize)]
pub struct Coverage {
    /// Share of active PR/MRs mapped to a team area (see config/team-sources.json → areas).
    area_coverage: Option<f64>,
    area_coverage_sample: i64,
    sources_in_window: Vec<SourceWindow>,
}

#[derive(Serialize)]
pub struct QuestionsResponse {
    window_days: i32,
    coverage: Coverage,
    questions: Vec<Question>,
}

fn expected_sources() -> Vec<String> {
    std::env::var("RADAR_EXPECTED_SOURCES")
        .unwrap_or_else(|_| DEFAULT_EXPECTED_SOURCES.into())
        .split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

pub async fn source_freshness(
    State(state): State<AppState>,
    Query(params): Query<FreshnessQuery>,
) -> Result<Json<FreshnessResponse>, StatusCode> {
    let stale_hours = params
        .stale_hours
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or(DEFAULT_STALE_HOURS);

    let rows = sqlx::query_as::<_, (String, i64, Option<f64>, Option<String>)>(
        r#"
        SELECT
            source || ':' || COALESCE(event_type, 'activity') AS stream,
            COUNT(*)::BIGINT,
            (EXTRACT(EPOCH FROM (NOW() - MAX(created_at::timestamptz))) / 3600.0)::float8,
            to_char(MAX(created_at::timestamptz) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
        FROM team_events
        GROUP BY stream
        ORDER BY stream
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .map_err(|err| {
        warn!(error = %err, "source freshness query failed");
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    let expected = expected_sources();
    let mut sources: Vec<SourceFreshness> = Vec::new();

    for name in &expected {
        let found = rows.iter().find(|(stream, ..)| stream == name);
        let (events, age, latest) = match found {
            Some((_, events, age, latest)) => (*events, *age, latest.clone()),
            None => (0, None, None),
        };
        sources.push(SourceFreshness {
            stream: name.clone(),
            status: classify_source(events, age, stale_hours),
            expected: true,
            events,
            latest_at: latest,
            age_hours: age.map(round1),
        });
    }

    for (name, events, age, latest) in &rows {
        if expected.contains(name) {
            continue;
        }
        sources.push(SourceFreshness {
            stream: name.clone(),
            status: classify_source(*events, *age, stale_hours),
            expected: false,
            events: *events,
            latest_at: latest.clone(),
            age_hours: (*age).map(round1),
        });
    }

    let expected_statuses: Vec<&str> = sources
        .iter()
        .filter(|s| s.expected)
        .map(|s| s.status)
        .collect();

    Ok(Json(FreshnessResponse {
        overall: overall_status(&expected_statuses),
        stale_hours,
        expected_sources: expected,
        sources,
    }))
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn with_prs(sql: &str) -> String {
    sql.replace("{prs}", PRS_CTE)
}

async fn run_metric(pool: &PgPool, days: i32, spec: &MetricSpec) -> Metric {
    let sql = with_prs(spec.sql);
    let base = sqlx::query_as::<_, (Option<f64>, Option<i64>)>(&sql);
    let query = if spec.sql.contains("$1") {
        base.bind(days)
    } else {
        base
    };

    let (raw, sample, failed) = match query.fetch_one(pool).await {
        Ok((value, sample)) => (value, sample.unwrap_or(0), false),
        Err(err) => {
            warn!(metric = spec.id, error = %err, "manager metric query failed");
            (None, 0, true)
        }
    };

    let (value, note) = if failed {
        (None, Some("query failed — see analyzer logs"))
    } else {
        gate_value(raw, sample, spec.min_sample)
    };

    Metric {
        id: spec.id,
        label: spec.label,
        unit: spec.unit,
        value: value.map(round3),
        sample,
        note,
    }
}

fn round3(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

async fn coverage(pool: &PgPool, days: i32) -> Result<Coverage, sqlx::Error> {
    let sql = with_prs(
        "WITH {prs} SELECT (COUNT(*) FILTER (WHERE area <> 'unassigned'))::float8 \
           / NULLIF(COUNT(*), 0)::float8, COUNT(*)::bigint \
         FROM prs WHERE updated_at::timestamptz >= NOW() - make_interval(days => $1)",
    );
    let (area_coverage, area_coverage_sample) =
        sqlx::query_as::<_, (Option<f64>, Option<i64>)>(&sql)
            .bind(days)
            .fetch_one(pool)
            .await?;

    let streams = sqlx::query_as::<_, (String, i64)>(
        "SELECT source || ':' || COALESCE(event_type, 'activity') AS stream, COUNT(*)::BIGINT \
         FROM team_events \
         WHERE created_at::timestamptz >= NOW() - make_interval(days => $1) \
         GROUP BY stream ORDER BY stream",
    )
    .bind(days)
    .fetch_all(pool)
    .await?;

    Ok(Coverage {
        area_coverage: area_coverage.map(round3),
        area_coverage_sample: area_coverage_sample.unwrap_or(0),
        sources_in_window: streams
            .into_iter()
            .map(|(stream, events)| SourceWindow { stream, events })
            .collect(),
    })
}

pub async fn manager_questions(
    State(state): State<AppState>,
    Query(params): Query<QuestionsQuery>,
) -> Result<Json<QuestionsResponse>, StatusCode> {
    let days = clamp_window_days(params.days);

    let coverage_summary = coverage(&state.pool, days).await.map_err(|err| {
        warn!(error = %err, "coverage query failed");
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    let mut questions = Vec::with_capacity(QUESTIONS.len());
    for question in QUESTIONS {
        let mut metrics = Vec::new();
        if !question.parked {
            for spec in METRICS.iter().filter(|m| m.question == question.id) {
                metrics.push(run_metric(&state.pool, days, spec).await);
            }
        }
        questions.push(Question {
            id: question.id,
            title: question.title,
            question: question.question,
            status: if question.parked { "parked" } else { "ok" },
            metrics,
        });
    }

    Ok(Json(QuestionsResponse {
        window_days: days,
        coverage: coverage_summary,
        questions,
    }))
}
