"""Manager-question signals pass through enrichment to the analyzer."""

import unittest

from millipede_llm_worker.graph import MANAGER_SIGNAL_KEYS, enrich_raw_event


class ManagerSignalPassThroughTest(unittest.TestCase):
    def test_connector_signals_reach_top_level_output(self) -> None:
        raw = {
            "id": "evt-1",
            "source": "github",
            "payload": {
                "event_type": "pr",
                "dedupe_key": "github:pr:snyk/saw-mcp#12",
                "area": "saw",
                "ai_assisted": 1,
                "opened_at": "2026-11-20T10:00:00Z",
                "title": "ship it",
            },
        }
        out = enrich_raw_event(raw)
        self.assertEqual(out["dedupe_key"], "github:pr:snyk/saw-mcp#12")
        self.assertEqual(out["area"], "saw")
        self.assertIs(out["ai_assisted"], True)
        self.assertEqual(out["opened_at"], "2026-11-20T10:00:00Z")

    def test_missing_signals_are_omitted_not_nulled(self) -> None:
        out = enrich_raw_event({"id": "evt-2", "source": "gitlab", "payload": {}})
        for key in MANAGER_SIGNAL_KEYS:
            self.assertNotIn(key, out)

    def test_review_and_ci_fields_pass_through(self) -> None:
        raw = {
            "id": "evt-3",
            "source": "github",
            "payload": {
                "event_type": "activity",
                "review_state": "CHANGES_REQUESTED",
                "ci_status": "failure",
                "branch": "main",
                "resolved_at": None,
            },
        }
        out = enrich_raw_event(raw)
        self.assertEqual(out["review_state"], "CHANGES_REQUESTED")
        self.assertEqual(out["ci_status"], "failure")
        self.assertEqual(out["branch"], "main")
        self.assertNotIn("resolved_at", out)


if __name__ == "__main__":
    unittest.main()
