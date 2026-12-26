"""Run as the workbench service user. Archives and restores never contain the master key."""
import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tarfile
import tempfile
import time
import urllib.request

APP = Path.cwd()
DATA = APP / "data"
DB = "workbench.sqlite"
MASTER = "volcano-account-keys.master"
os.umask(0o077)


def database(path):
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=15)


def job_health(conn):
    # Aggregate only. No prompts, account details, filenames or signed URLs in logs.
    uncertain = conn.execute("""
        SELECT count(*) FROM records WHERE collection='tasks.json'
        AND json_extract(payload,'$.submissionUncertain') = 1
        AND coalesce(json_extract(payload,'$.reviewClosedAt'), '') = ''""").fetchone()[0]
    stale_by_stage = dict(conn.execute("""
        WITH active AS (
            SELECT CASE WHEN collection='canvas-exports.json' THEN 'canvas'
                        WHEN json_extract(payload,'$.status') != 'running' THEN json_extract(payload,'$.status')
                        WHEN json_extract(payload,'$.kind') = 'video' THEN 'video' ELSE 'image' END stage,
                   (julianday('now') - julianday(coalesce(json_extract(payload,'$.updatedAt'),
                                                         json_extract(payload,'$.createdAt')))) * 1440 minutes
            FROM records WHERE collection IN ('tasks.json','canvas-exports.json')
            AND json_extract(payload,'$.status') IN ('running','queued','cancel_requested')
        )
        SELECT stage, count(*) FROM active
        WHERE minutes > CASE stage WHEN 'video' THEN 120 WHEN 'image' THEN 60
                                   WHEN 'cancel_requested' THEN 15 ELSE 30 END GROUP BY stage"""))
    paid, succeeded = conn.execute("""
        SELECT count(*) FILTER (WHERE json_extract(payload,'$.amountUsd') > 0),
               count(*) FILTER (WHERE json_extract(payload,'$.providerSucceeded') = 1)
        FROM records WHERE collection='usage'
        AND json_extract(payload,'$.status') IN ('error','cancelled')
        AND json_extract(payload,'$.resultCount') = 0
        AND julianday(json_extract(payload,'$.createdAt')) BETWEEN julianday('now','-1 day') AND julianday('now')
        """).fetchone()
    return {"uncertain": uncertain, "stale": sum(stale_by_stage.values()), "staleByStage": stale_by_stage,
            "paidWithoutResult24h": paid, "providerSuccessWithoutResult24h": succeeded}


def check(data):
    with closing(database(data / DB)) as conn:
        if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise RuntimeError("SQLite integrity check failed")
        groups = dict(conn.execute("SELECT collection, count(*) FROM records GROUP BY collection"))
        required = {"tasks.json", "usage", "canvas-exports.json"}
        if not required.issubset(row[0] for row in conn.execute("SELECT name FROM collections")):
            raise RuntimeError("Missing required collections")
        statuses = dict(conn.execute("""
            SELECT json_extract(payload,'$.status'),count(*) FROM records
            WHERE collection='tasks.json' GROUP BY 1"""))
        pending = conn.execute("""
            SELECT count(*) FROM records WHERE collection='usage' AND
            json_extract(payload,'$.billingSync.status') IN ('failed','unresolved')""").fetchone()[0]
        health = job_health(conn)
        print(json.dumps({"records": groups, "tasks": statuses, "billingReview": pending, **health}))
        if health["stale"]:
            print("WARNING stale jobs require review")
        if health["paidWithoutResult24h"] or health["providerSuccessWithoutResult24h"]:
            print("WARNING check delivery of paid or provider-completed tasks")
    for path in data.glob("*.json"):
        json.loads(path.read_text(encoding="utf-8"))
    users = json.loads((data/"users.json").read_text(encoding="utf-8"))["users"]
    if not users or not any(user["role"] == "admin" for user in users):
        raise RuntimeError("Missing administrator")


def digest(file):
    result = hashlib.sha256()
    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024*1024), b""):
            result.update(chunk)
    return result.hexdigest()


def restore(file, destination):
    if digest(file) != file.with_suffix(".sha256").read_text().strip():
        raise RuntimeError("Archive digest mismatch")
    destination.mkdir(mode=0o700, exist_ok=False)
    with tarfile.open(file) as archive:
        for entry in archive:
            path = Path(entry.name)
            if not entry.isfile() or path.is_absolute() or ".." in path.parts or path.parts[0] != "data":
                raise RuntimeError("Invalid archive member")
            target = destination/path
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(entry) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
    check(destination/"data")


def backup(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.resolve().is_relative_to(DATA.resolve()):
        raise RuntimeError("Choose a directory outside data")
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    final = directory/("workbench-" + timestamp + ".tgz")
    if final.exists():
        raise RuntimeError("Backup name already used")
    with tempfile.TemporaryDirectory(dir=directory) as temp:
        staging = Path(temp)
        with closing(database(DATA/DB)) as source, closing(sqlite3.connect(staging/DB)) as target:
            source.backup(target)
        archive = staging/final.name
        with tarfile.open(archive,"w:gz",compresslevel=2) as package:
            package.add(staging/DB, "data/"+DB)
            for path in DATA.rglob("*"):
                if path.is_symlink() or not path.is_file() or path.name in {
                    MASTER, DB, DB+"-wal", DB+"-shm", "tasks.json","usage-ledger.json","canvas-exports.json"}:
                    continue
                if path.name.endswith((".tmp",".part",".tmp.mp4")):
                    continue
                package.add(path, path.relative_to(APP), recursive=False)
        archive.with_suffix(".sha256").write_text(digest(archive))
        restore(archive, staging/"restore")
        archive.rename(final)
        archive.with_suffix(".sha256").rename(final.with_suffix(".sha256"))
    print("Verified",final)
    # Prune only our verified automated snapshots. Never prune operator-created releases.
    for old in sorted(directory.glob("workbench-????????-??????.tgz"))[:-7]:
        if old.with_suffix(".sha256").is_file() and time.time()-old.stat().st_mtime>7*86400:
            old.unlink()
            old.with_suffix(".sha256").unlink()


def monitor(directory):
    check(DATA)
    if shutil.disk_usage(DATA).free < 3*1024**3:
        raise RuntimeError("Low disk space")
    newest = max((path.stat().st_mtime for path in directory.glob("workbench-*.sha256")),default=0)
    if time.time()-newest > 36*3600:
        raise RuntimeError("No recent verified backup")
    with urllib.request.urlopen("http://127.0.0.1:5173/", timeout=10) as response:
        if response.status != 200 or b"/assets/" not in response.read():
            raise RuntimeError("Workbench is unavailable")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=["backup","restore","check","monitor"])
    parser.add_argument("--directory", type=Path, default=APP.parent/"image-workbench-backups"/"daily")
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--destination", type=Path)
    args = parser.parse_args()
    if args.operation == "backup":
        backup(args.directory)
    elif args.operation == "restore":
        if not args.archive or not args.destination:
            parser.error("Specify --archive and a new --destination")
        restore(args.archive,args.destination)
    elif args.operation == "monitor":
        monitor(args.directory)
    else:
        check(DATA)
