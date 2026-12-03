//! Pure decision logic for manager-question signals.
//! Std-only so it can be unit tested without the full service dependency tree.

pub const DEFAULT_STALE_HOURS: f64 = 72.0;

/// Freshness of one source: `empty` (no rows), `fresh` (within the window), or `stale`.
pub fn classify_source(events: i64, age_hours: Option<f64>, stale_hours: f64) -> &'static str {
    match (events, age_hours) {
        (0, _) | (_, None) => "empty",
        (_, Some(age)) if age <= stale_hours => "fresh",
        _ => "stale",
    }
}

/// Overall freshness across the expected sources only.
/// `fresh` requires every expected source to be fresh; `blocked` means none are.
pub fn overall_status(expected_statuses: &[&str]) -> &'static str {
    if expected_statuses.is_empty() {
        return "unknown";
    }
    let fresh = expected_statuses.iter().filter(|s| **s == "fresh").count();
    if fresh == expected_statuses.len() {
        "fresh"
    } else if fresh == 0 {
        "blocked"
    } else {
        "partial"
    }
}

/// Withhold ratio/percentile values when the sample is too small to be honest.
/// Returns the value to display and an optional note explaining why it is absent.
pub fn gate_value(
    value: Option<f64>,
    sample: i64,
    min_sample: i64,
) -> (Option<f64>, Option<&'static str>) {
    if sample < min_sample {
        return (None, Some("not enough data in window"));
    }
    match value {
        Some(v) if v.is_finite() => (Some(v), None),
        _ => (None, Some("no data in window")),
    }
}

/// Clamp the requested window to a sane range.
pub fn clamp_window_days(requested: Option<i32>) -> i32 {
    requested.unwrap_or(30).clamp(7, 180)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_classification() {
        assert_eq!(classify_source(0, None, 72.0), "empty");
        assert_eq!(classify_source(5, None, 72.0), "empty");
        assert_eq!(classify_source(5, Some(1.5), 72.0), "fresh");
        assert_eq!(classify_source(5, Some(72.0), 72.0), "fresh");
        assert_eq!(classify_source(5, Some(100.0), 72.0), "stale");
    }

    #[test]
    fn overall_requires_every_expected_source() {
        assert_eq!(overall_status(&[]), "unknown");
        assert_eq!(overall_status(&["fresh", "fresh"]), "fresh");
        assert_eq!(overall_status(&["fresh", "stale"]), "partial");
        assert_eq!(overall_status(&["empty", "stale"]), "blocked");
    }

    #[test]
    fn small_samples_are_withheld() {
        assert_eq!(gate_value(Some(0.9), 2, 5).0, None);
        assert_eq!(gate_value(Some(0.9), 5, 5).0, Some(0.9));
        assert_eq!(gate_value(None, 10, 0).0, None);
        assert_eq!(gate_value(Some(f64::NAN), 10, 0).0, None);
    }

    #[test]
    fn window_is_clamped() {
        assert_eq!(clamp_window_days(None), 30);
        assert_eq!(clamp_window_days(Some(1)), 7);
        assert_eq!(clamp_window_days(Some(999)), 180);
        assert_eq!(clamp_window_days(Some(90)), 90);
    }
}
