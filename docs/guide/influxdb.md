# Experimental InfluxDB 2 viewer panel

Open **InfluxDB 2** from the viewer's panel browser (Site group). Load an IFC
model, enter the InfluxDB URL, organization, bucket, measurement, numeric field,
tag key (default `ifc_guid`) and an optional display unit. Enter a bucket-read token in
the password field, then click **Load**. Connection settings are saved in browser
localStorage only when no field contains the raw or URI-encoded token. The token stays in the mounted panel's memory and is discarded
when the panel unmounts or the page closes; enter it again when reopening.

By default the tag value is compared with the element's `GlobalId`. Pipelines
that tag series by room or sensor name can switch **Compare tag value with** to
`Name`: the tag key (for example `room`) is then compared with the element's
`Name`, after any edits. Elements without a `Name` never match. Names are often
not unique, so a name shared by several elements, or by several series, is
listed under Ambiguous like a shared GlobalId. A name-to-GlobalId mapping file
is not supported.

Select an `IfcSpace` or `IfcSensor` in the loaded model. A unique exact match
(`GlobalId` or `Name`, as chosen) shows its latest numeric value, timestamp and history line.
When the selection is an `IfcSpace`, the panel also lists the readings of the
`IfcSensor` elements contained in it (`IfcRelContainedInSpatialStructure`, read
through the viewer's effective spatial members, so edits and deletions apply).
Only direct containment counts: a sensor on the storey, or in a sub-space, is
not listed. Sensors are matched like any other series, so a sensor whose series
is ambiguous or missing is not shown there; the list says how many sensors have no unique reading.
Series absent from the model appear under Unmatched. Competing series and
GlobalIds shared by multiple entities or loaded models appear under Ambiguous;
none is chosen automatically. Removing a model recomputes that classification.

Each load requests at most 10,000 samples. By default it reads the last hour.
Set **Start** (and optionally **End**, default now) in your browser's local time
to read a historical range instead; leave both blank for the last hour. A start
that is not before the end (or before now, when End is blank), or an end without a start, is refused before any
request, and a range with no data shows "No samples in this range". A 10,001st sample,
malformed CSV, nonnumeric value, conflicting reading or InfluxDB error table
fails the entire load. Decoded CSV headers or cells containing the token (raw
or URI-encoded) also reject the whole response; series tags are never rewritten. Responses are limited to 2 MiB and 15 seconds. Units are
display labels; no conversion is performed. Readings are refreshed only by
clicking Load. A timestamp is displayed but there is no automatic freshness
assessment. The configuration is experimental, not a saved model mapping.

The browser contacts `/api/v2/query` directly with `Authorization: Token …`.
There is no ifc-lite proxy. Use HTTPS, or `http://localhost` for development;
URLs with embedded credentials, query strings or fragments are refused.
For cross-origin InfluxDB OSS 2 queries, use a gateway that allows the viewer
origin; OSS has no CORS configuration. The gateway must have a fixed upstream;
do not deploy an unrestricted URL proxy. HTTP failures omit the upstream body; network failures explain the
CORS requirement. Tokens do not enter viewer exports, URLs or persisted state.

The viewer's agent operations expose the same panel (see [Viewer Operations for Agents](viewer-operations.md)). `influx.read` returns the
saved connection selection and the model's IfcSpace and IfcSensor targets, never
a token. `influx.configure` saves a selection (`url`, `org`, `bucket`,
`measurement`, `field`, `guidTag`, optional `matchAttribute` of `GlobalId` or
`Name`, `unit`) through the same validator as
**Load**; it also takes the token for that call and `expected_config_json`, the
`configuration` `influx.read` returned as a JSON string, and refuses when the saved selection has
changed since. `influx.query` runs the saved selection with the token passed in
its `value` field for that call only, and returns the readings with their model
matches. It reads the last hour unless `start` (and optionally `end`) are given
as RFC 3339 timestamps with seconds and an offset, such as `2026-01-01T00:00:00Z`. An empty range (a start not before its end, where the end defaults to now) or a malformed value, including an empty string, is refused rather than replaced by the default. The
10,000-sample bound applies either way.

This MVP supports InfluxDB 2 / generated Flux, matched by IFC GlobalId or Name. It
adds no scene coloring, mapping files or property/BMS-ID matching. Follow-ups
include connection testing, polling, stale-data indication and mobile witness coverage. The screenshot witness uses explicitly
synthetic data seeded to GlobalIds from the committed SketchUp IFC sample.

To reproduce the desktop witness on an admitted development worker with
Chromium and either Docker or a verified InfluxDB OSS 2 binary, first build the viewer's dependencies and WASM through the root
build graph, then run `node scripts/spikes/influx-viewer-live.mjs NEW_OUTPUT_DIR`.
The script uses the repository's Playwright workflow so the browser and the
loopback database gateway run on the same host. It records the database image
digest (Docker mode), or binary version and SHA256 (`INFLUXD_BIN` mode), plus
the source commit, model hash and data checks alongside `desktop.png`.
No token or browser trace is retained. `CHROME_EXECUTABLE` can name an installed
Chromium; otherwise Playwright's installed browser is used.

Set `INFLUXD_BIN=/absolute/path/to/influxd` to use the native binary instead of
Docker. Verify the official archive against the SHA256 published in the
[InfluxDB release](https://github.com/influxdata/influxdb/releases/tag/v2.7.12)
before running it. This mode binds to a free loopback port and uses temporary
Bolt, engine and SQLite paths. Both modes use the same fixed-upstream loopback
gateway, stop their owned services, and remove database storage after the run.
The viewer witness and binary provenance are recorded in
[the validation manifest](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/influxdb-8090/viewer/validation.json).
