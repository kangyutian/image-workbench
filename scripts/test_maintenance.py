import json
import sqlite3
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone

from maintenance import job_health


class HealthTest(unittest.TestCase):
    def test_unresolved_and_stalled_work_only(self):
        # SQLite's millisecond clock can lag a just-created Python timestamp.
        # Keep "recent" fixtures inside the 24-hour interval on both clocks.
        now = datetime.now(timezone.utc) - timedelta(seconds=1)
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE records(collection TEXT, payload TEXT)")

            def record(collection="tasks.json", age=0, **data):
                data["createdAt"] = (now - timedelta(minutes=age)).isoformat()
                db.execute("INSERT INTO records VALUES (?,?)", (collection, json.dumps(data)))

            record(submissionUncertain=True)
            record(submissionUncertain=True, reviewClosedAt=now.isoformat())
            record(status="queued", age=40)
            record(status="running", age=40, kind="video")
            record(status="running", age=150, kind="video")
            record(status="running", age=150, updatedAt=now.isoformat())
            record(status="cancel_requested", age=16)
            record("canvas-exports.json", age=32, status="running")
            record("usage", status="error", resultCount=0, amountUsd=0.1)
            record("usage", status="error", resultCount=1, amountUsd=0.1)
            record("usage", status="error", resultCount=0, providerSucceeded=True)
            record("usage", status="running", resultCount=0, providerSucceeded=True)
            record("usage", age=1600, status="error", resultCount=0, amountUsd=0.1)
            self.assertEqual(job_health(db), {
                "uncertain": 1, "stale": 4, "staleByStage": {
                    "queued": 1, "video": 1, "cancel_requested": 1, "canvas": 1},
                "paidWithoutResult24h": 1, "providerSuccessWithoutResult24h": 1
            })


if __name__ == "__main__":
    unittest.main()
