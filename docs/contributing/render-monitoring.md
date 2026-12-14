# Live and Trace monitoring

Use the viewer's existing consent-aware PostHog events. The read-only path is
`fetchVerdictRows({ sql, apiKey: process.env.POSTHOG_PERSONAL_API_KEY })` in
`scripts/perf/field-verdict-fetch.mjs` (EU project 199147, `query:read`).
Use an authorized environment only. Keep the key and raw service errors out
of logs. The helper adds its own LIMIT. No dashboard changes are required.

## Before release

Save aggregate counts for the last seven complete days. Sessions and successful
Render panel exports give context for traffic. Neither measures starts or
failures. Live and Trace metrics have no historical baseline before instrumentation.

```sql
SELECT event, count()
FROM events
WHERE timestamp >= today() - INTERVAL 7 DAY AND timestamp < today()
  AND (event = 'viewer_session_started'
       OR (event = 'export_completed' AND properties.surface = 'render_panel'))
GROUP BY event
```

## After release

Compare the deployed 12-character build SHA with the preceding instrumented
build over comparable traffic. Check counts before interpreting percentiles.

```sql
SELECT properties.app_build_sha, properties.mode, properties.outcome,
       count(), quantile(0.95)(toFloat(properties.duration_ms))
FROM events
WHERE event = 'render_transition' AND timestamp >= now() - INTERVAL 7 DAY
GROUP BY properties.app_build_sha, properties.mode, properties.outcome
```

Each Live setup or Trace start request emits one terminal outcome. Start
latency ends at setup resolution, capped at 120000 ms. It excludes time to
first presented frame. Live also reports `resumed` when stopping Trace reveals
a ready pipeline. Inspect `failed` alongside `started` and `resumed`. Separate
Live policy `blocked`, renderer refusal `unsupported`, quiet Trace retries
`empty`, and superseded requests `cancelled`. Trace failures include blockers
the controls report as failures. Compare p95 for `started` separately per mode.

```sql
SELECT properties.app_build_sha, count(), quantile(0.95)(toFloat(properties.cpu_ms)),
       countIf(properties.residency_miss = true)
FROM events
WHERE event = 'render_live_frame' AND timestamp >= now() - INTERVAL 7 DAY
GROUP BY properties.app_build_sha
```

Every 10 seconds during visible Live use, sample the latest new completed
frame, up to 12 samples per uninterrupted Live interval. Idle periods can be
silent. CPU encode time caps at 1000 ms and excludes GPU pacing. A residency
miss means at least one visible batch was skipped. These snapshots cannot
establish FPS. If failures, p95 or the miss fraction rise, reproduce on the
affected build with a public fixture and compare the same view on the prior
build. Keep diagnostic queries aggregate-only.
