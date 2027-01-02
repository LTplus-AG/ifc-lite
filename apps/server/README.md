# IFC-Lite server

> **How to run the server:** for quick local runs use `npx @ifc-lite/server-bin`; for production use Docker; build from source here (always with `--profile server-release`) only for development or custom builds. Connect from JavaScript/TypeScript with `@ifc-lite/server-client`. See the [server guide](../../docs/guide/server.md).

## Run the HTTP server

From the repository root, start the processing server with a nonempty
`IFC_SERVER_API_TOKEN` supplied by your environment. The listener binds to
`0.0.0.0` on port `8080` by default. Keep the port private during this check.
Without a configured token, anyone who can reach it can parse files and
access the cache.

```sh
PORT=8080 IFC_SERVER_API_TOKEN="${IFC_SERVER_API_TOKEN:?Set a server token first}" \
  cargo run --profile server-release -p ifc-lite-server
```

In a second terminal with the same token, replace `model.ifc` with a local
STEP file. The first two requests are public. The last one exercises the
upload and scan without generating meshes.

```sh
api=http://127.0.0.1:8080/api/v1
curl -fsS "$api/health"
curl -fsS "$api/ready"
printf 'Authorization: Bearer %s\n' "${IFC_SERVER_API_TOKEN:?Set the same server token}" |
  curl -fsS -H @- -F 'file=@model.ifc' "$api/parse/metadata"
```

- Health returns `"status":"healthy"`. Readiness normally returns `"status":"ready"`.
  If readiness returns HTTP 503 while health succeeds, pause new uploads and
  retry when memory pressure falls.
- Metadata includes `schema_version`, `entity_count` and `geometry_count`.
  The last counts scheduled geometry jobs. If `oversized_id_count` is nonzero
  or `malformed_record_found` is true, the scan missed records even on HTTP
  200. Check the source export before relying on the counts.
- If metadata returns HTTP 401, check that both terminals use the same token.
  A successful health check alone cannot verify credentials.

See the [server guide](../../docs/guide/server.md) for streaming, caching and
deployment options.

## Offline context pilot

The server also provides a finite, offline source-index pilot for W09
(#13091). This command does not start an HTTP listener or fetch remote sources:

```sh
cargo run -p ifc-lite-server -- --context-pilot ./pilot/manifest.json 7.0,46.0,7.2,46.2
cargo run -p ifc-lite-server -- --context-pilot --help
```

Release builds that need panic isolation use `--profile server-release`, as the
normal server does. `west > east` denotes a dateline-crossing query.

The manifest must be a regular local JSON file, with shard paths relative to its
own directory. Every shard is an explicitly listed regular file inside that
root; traversal, remote URLs, wildcard expansion and duplicate files are refused.
No credentials or remote URL loader is present. Example manifest structure:

```json
{
  "release": "2026-11-18.0",
  "license": "operator-verified applicable source license",
  "attribution": "operator-verified source attribution",
  "source_scope": "description of the finite local extract; no planet coverage claim",
  "shards": [
    {
      "path": "buildings.parquet",
      "sha256": "replace with the actual lowercase SHA-256 digest",
      "feature_type": "building"
    }
  ]
}
```

Only the pinned release label above is admitted. A label is not proof of upstream
authenticity or provider qualification; the operator must supply actual release
provenance, rights and a finite source extract. The pilot does not discover or
assert worldwide source coverage. Overture describes its release layout in
[cloud sources](https://docs.overturemaps.org/getting-data/cloud-sources/) and its
[building schema](https://docs.overturemaps.org/schema/reference/buildings/building/).
An Overture ID is not necessarily a GERS ID. Source-specific rights must be
checked; a release-level label alone does not replace source attribution.

The admitted GeoParquet schema has `id` (UTF-8), `geometry` (binary WKB), `bbox`
(struct of Float64 `xmin`, `ymin`, `xmax`, `ymax`), `sources` (list), `height` and
`min_height` (nullable Float64). Buildings retain `has_parts`; building parts
retain `building_id`. GeoParquet must name `geometry` as its primary WKB column,
with the default CRS84 frame or an explicit EPSG:4326 frame. Other frames require
preparation outside this pilot; no projection formulas are copied into it.
The source columns, including null heights, provenance and exact footprint WKB,
are retained in the selected Arrow batches. This reader does not validate a
polygon or infer a measured height from floors.

Admission reads the explicitly listed shards once, verifies their SHA-256 digests
and keeps immutable byte snapshots. It builds actual row-group bounds from the
bbox column rather than trusting an operator-supplied index. Subsequent source
file changes cannot alter an admitted job. Admission I/O reads whole admitted
shards; the report separates `admission_bytes` from
`declared_selected_decode_bytes`. Queries decode only index-selected row groups
and apply per-feature bounding-box intersection. This is a conservative footprint
candidate query, not an exact polygon-intersection analysis. Crossing row-group
bounds may conservatively widen to the world; budget overflow is an explicit
failure rather than a truncated success.

Default pilot caps are 8 source shards, 64 MiB aggregate immutable source bytes,
64 row groups, 100,000 admitted/scanned rows, 128 MiB declared decoded bytes and
1,024 rows per decoded batch. Retained Arrow arrays also have a 128 MiB cap.
Checks bound requested source work before decoding; actual batch/retained bytes
are checked as batches arrive. Source snapshots, the current decoded batch and
retained results coexist, so these are separate sublimits, not one process-RSS
limit. This offline pilot is for operator-supplied files: it does not provide a
hard allocator sandbox for maliciously forged Parquet metadata or codecs.
Cancellation is checked at shard, row-group and batch boundaries.

JSON output distinguishes:

- `no-source`: no intersecting features in this finite admitted scope. It makes
  no statement about an unindexed region or the rest of the release.
- `unprepared`: matching rows exist, but no qualified base elevation, height
  transform or GLB preparation has run. Empty rendering must not hide these rows.
- `failed`: integrity, schema, budgets, cancellation or preparation failed.
- `prepared`: the internal preparation boundary has accepted a complete immutable
  artifact set; this source-read CLI never manufactures that state.

`PreparationStore` coalesces simultaneous same-key work within one process,
limits active jobs and retained entries, and publishes a result only after its
complete artifact transaction validates. Job keys include the immutable source
manifest digest, finite selection, AOI and caller-supplied geometry-affecting
inputs/backend version. The caller must include every such input. Separate
waiting callers can cancel independently. A failed leader is a visible failure,
not a partially published catalog. Publication here is an atomic in-memory
catalog state; durable artifact storage and an HTTP service are not implemented.
GLB checks establish container completeness and content digests, not mesh/source
qualification. Geometry preparation must use shared Rust geometry when added.

The command's store is process-local and short-lived; it is not an unattended
preparation service. This pilot makes no deployment or R3 product-readiness claim.
Tests use four synthetic GeoParquet rows, not a supplied Overture extract; no
independent production extract was available in the workspace for this pass.

## Pilot delivery decision

Decision: keep the finite source index and preparation lifecycle in the existing
server, using its existing Arrow/Parquet dependencies. Admit explicit local
shards once into immutable snapshots, then run bounded row-group queries on
request. No second application framework, planet wildcard or inspection-tile
proxy is introduced. This is a local validation/preparation primitive rather
than an enabled production service.

A persistent process can amortize source admission across repeated queries;
this CLI deliberately starts from the manifest each invocation. Prebuilt shard
indexes would avoid repeating bbox scans but still require immutable input/index
digest verification and a trusted build pipeline. They are not claimed by this
prototype. Prebuilt 3D artifacts also require actual geometry, height placement
and provenance qualification, which this source-only pilot has not performed.

The break-even condition remains explicit: compare one verified source-index
admission plus the expected number of bounded query/preparation jobs against
verified prebuild cost, artifact storage and distribution over the same fixed
extract. The synthetic reader measurement proves finite source work and pruning;
it cannot establish bake cost, reuse rate or a production cost threshold. Freeze
an on-demand-versus-prebuilt 3D delivery policy only after a permissioned pinned
Overture extract, qualified geometry/height preparation and repeated-demand trace
supply those missing inputs. No coverage or product-readiness claim is inferred
from a successful local container read.

The opt-in elevation relay also supports explicit bounded metadata catalog
preparation from official Copernicus S3 listings or a supplied pinned manifest.
See [the server guide](../../docs/guide/server.md#pinned-elevation-catalog-preparation)
for the CLI, startup selection, query limits and qualification boundaries.
