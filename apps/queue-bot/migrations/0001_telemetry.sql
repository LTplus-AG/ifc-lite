-- This Source Code Form is subject to the terms of the Mozilla Public
-- License, v. 2.0. If a copy of the MPL was not distributed with this
-- file, You can obtain one at https://mozilla.org/MPL/2.0/.
--
-- Queue-bot telemetry (build plan D-8). Written by src/runtime/telemetry.ts,
-- one batch per tick. Times are Unix epoch milliseconds. Nothing here holds a
-- credential; comment bodies are not stored.

-- One row per Worker tick.
CREATE TABLE IF NOT EXISTS ticks (
  tick_id       TEXT PRIMARY KEY,
  started_at    INTEGER NOT NULL,
  duration_ms   INTEGER NOT NULL,
  requests      INTEGER NOT NULL,
  ok            INTEGER NOT NULL,
  error         TEXT,
  recovered     INTEGER NOT NULL DEFAULT 0,
  queue_enabled INTEGER,
  grok_kill     TEXT,
  base_sha      TEXT,
  actions       INTEGER NOT NULL,
  shadowed      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ticks_started ON ticks (started_at);

-- CI runs observed on queue refs, latest state per (run, attempt).
CREATE TABLE IF NOT EXISTS ci_runs (
  run_id      INTEGER NOT NULL,
  attempt     INTEGER NOT NULL,
  head_sha    TEXT NOT NULL,
  ref         TEXT NOT NULL,
  status      TEXT NOT NULL,
  jobs_json   TEXT NOT NULL,
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  PRIMARY KEY (run_id, attempt)
);

-- Every action the planner emitted and what the runtime did with it
-- (executed, shadowed, skipped as a duplicate, failed). The decision log.
CREATE TABLE IF NOT EXISTS decisions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  tick_id      TEXT NOT NULL,
  at           INTEGER NOT NULL,
  kind         TEXT NOT NULL,
  action_key   TEXT,
  status       TEXT NOT NULL,
  detail       TEXT NOT NULL,
  pr           INTEGER,
  batch_id     TEXT,
  hook         TEXT,
  decision_id  TEXT,
  deadline     INTEGER,
  default_verdict TEXT
);
CREATE INDEX IF NOT EXISTS decisions_at ON decisions (at);
CREATE INDEX IF NOT EXISTS decisions_pr ON decisions (pr);

CREATE TABLE IF NOT EXISTS ejections (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  tick_id   TEXT NOT NULL,
  at        INTEGER NOT NULL,
  pr        INTEGER NOT NULL,
  head_sha  TEXT,
  batch_id  TEXT,
  reason    TEXT NOT NULL,
  evidence  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ejections_at ON ejections (at);

-- Merge attempts, including refusals, tree mismatches and unknown outcomes.
CREATE TABLE IF NOT EXISTS merges (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  tick_id   TEXT NOT NULL,
  at        INTEGER NOT NULL,
  pr        INTEGER NOT NULL,
  head_sha  TEXT NOT NULL,
  batch_id  TEXT NOT NULL,
  merge_sha TEXT,
  outcome   TEXT NOT NULL,
  detail    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS merges_at ON merges (at);

-- Grok traffic: events for the relay, `/queue` commands carrying the
-- grok-bot-run marker, and commits carrying a Grok-Bot-Run trailer.
CREATE TABLE IF NOT EXISTS grok_events (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  tick_id   TEXT NOT NULL,
  at        INTEGER NOT NULL,
  source    TEXT NOT NULL CHECK (source IN ('relay', 'command', 'commit')),
  kind      TEXT NOT NULL,
  pr        INTEGER,
  head_sha  TEXT,
  run_id    TEXT,
  detail    TEXT,
  relayed   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS grok_events_at ON grok_events (at);
-- A commit is recorded once, however many ticks see it.
CREATE UNIQUE INDEX IF NOT EXISTS grok_events_commit ON grok_events (head_sha, run_id) WHERE source = 'commit';
