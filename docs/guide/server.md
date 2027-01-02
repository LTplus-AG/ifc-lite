# Server Guide

This guide covers the IFClite server architecture for production deployments with intelligent caching, parallel processing, and streaming.

## Overview

The IFClite server processes IFC files on a high-performance Rust backend, providing:

- **Content-Addressable Caching** - Same file = instant response (skip upload entirely)
- **Parallel Processing** - Multi-core geometry extraction with Rayon
- **Parquet Format** - smaller payloads than JSON (see [Performance](performance.md))
- **SSE Streaming** - Progressive geometry for immediate rendering
- **Full Data Model** - Properties, quantities, and spatial hierarchy computed upfront

!!! info "Client-Side WASM Is Now the Default"
    As of the latest release, **client-side WASM parsing is the default** processing mode. The server is no longer required for basic usage and must be explicitly opted into. Use the server when you need shared caching, parallel processing for very large files, or team-wide deployments.

## When to Use Server vs Client

| Scenario | Recommendation |
|----------|----------------|
| Single file, one-time view | Client-only (`@ifc-lite/parser`) |
| Team sharing same files | Server with caching |
| Large models (100+ MB) | Server with streaming |
| Repeat access to same files | Server with caching |
| Offline/embedded apps | Client-only |
| Privacy-sensitive data | Client-only |

## Architecture

```mermaid
flowchart TB
    subgraph Browser["Browser Client"]
        Upload[File Upload]
        Hash[SHA-256 Hash]
        Decode[Parquet Decoder]
        Render[WebGPU Renderer]
    end

    subgraph Server["Rust Server (Axum)"]
        Router[API Router]
        Parser[IFC Parser]
        Geometry[Geometry Processor]
        DataModel[Data Model Extractor]
        Parquet[Parquet Serializer]
    end

    subgraph Storage["Storage Layer"]
        Cache[(Disk Cache)]
    end

    Upload --> Hash
    Hash -->|check| Router
    Router -->|hit| Cache
    Cache -->|parquet| Decode
    Router -->|miss| Parser
    Parser --> Geometry
    Parser --> DataModel
    Geometry --> Parquet
    DataModel --> Parquet
    Parquet --> Cache
    Parquet --> Decode
    Decode --> Render

    style Browser fill:#6366f1,stroke:#312e81,color:#fff
    style Server fill:#10b981,stroke:#064e3b,color:#fff
    style Storage fill:#f59e0b,stroke:#7c2d12,color:#fff
```

## Quick Start

### 1. Start the Server

<!-- markdownlint-disable MD046 -->
=== "Native Binary (Quick & Local)"

    ```bash
    PORT=3001 npx @ifc-lite/server-bin
    ```

    Downloads the pre-built binary on first use.

=== "Docker (Production)"

    ```bash
    docker run -p 3001:8080 \
      -v ifc-cache:/app/cache \
      ghcr.io/ltplus-ag/ifc-lite-server
    ```

    This runs `latest`, the newest release. See [Image tags](#image-tags) for
    the others.

=== "From Source"

    ```bash
    cargo build --profile server-release -p ifc-lite-server
    PORT=3001 cargo run --profile server-release -p ifc-lite-server
    ```

The server listens on port 8080 unless `PORT` is set; the commands above use
3001 so the client below reaches all three. Always build from source with
`--profile server-release`: the workspace's plain `release` profile aborts on
panic, so one malformed upload would stop the whole server instead of failing
one request.
<!-- markdownlint-enable MD046 -->

### 2. Connect from Client

```typescript
import { IfcServerClient } from '@ifc-lite/server-client';

const client = new IfcServerClient({
  baseUrl: 'http://localhost:3001'
});

// Health check
const health = await client.health();
console.log('Server status:', health.status);
```

### 3. Parse a File

```typescript
// Parquet format (a smaller payload than JSON)
const result = await client.parseParquet(file);

console.log(`Meshes: ${result.meshes.length}`);
console.log(`Cache key: ${result.cache_key}`);
console.log(`From cache: ${result.stats.from_cache}`);
```

## API Endpoints

### Parse Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/v1/parse` | POST | Full parse, JSON response |
| `/api/v1/parse/parquet` | POST | Full parse, Parquet response (smaller than JSON); `?data_model_entities=rooted` writes the [rooted-only data model](#rooted-only-entities-table-opt-in) |
| `/api/v1/parse/parquet/optimized` | POST | Optimized Parquet (quantized and deduplicated, smaller again); also produces the data model, like `/parse/parquet`; `?sha256=` replays a cache hit with no upload; `?data_model_entities=rooted` writes the [rooted-only data model](#rooted-only-entities-table-opt-in) |
| `/api/v1/parse/stream` | POST | Streaming JSON (SSE) |
| `/api/v1/parse/parquet-stream` | POST | Streaming Parquet (SSE); `?sha256=` replays a cache hit with no upload; `?parquet_layout=shared-shapes&stream_shapes=cross-batch` shares shapes across batches (see [below](#sharing-across-stream-batches-opt-in)); `?data_model_entities=rooted` fills the [rooted-only data model](#rooted-only-entities-table-opt-in) |
| `/api/v1/parse/metadata` | POST | Quick metadata only (no geometry) |

All parse endpoints that return geometry also surface the 2D symbol stream
(`IfcAnnotation` + `IfcGrid`), matching `@ifc-lite/parser`. The JSON and SSE
responses carry it inline as `symbolic_data` (in the `complete` event for the
streaming variants); the binary Parquet transports expose it by cache key via
`/api/v1/parse/symbolic/{key}` (see below).

Parse endpoints accept `?layer_slicing=true` to opt into material-layer wall
slicing; omitted or false preserves unsliced geometry and its cache entries.

Every geometry endpoint's `ModelMetadata` carries `length_unit_scale` (factor to
convert model length values to metres, e.g. `0.001` for millimetres) and, when
the model has an `IfcMapConversion` / `IfcProjectedCRS`, a `georeferencing`
object (CRS name, datum, false eastings/northings, orthogonal height, grid-north
rotation, and a local→map 4×4 matrix) — matching `@ifc-lite/parser`. For the
JSON/SSE endpoints it's on `metadata`; for the Parquet endpoints it's in the
`X-IFC-Metadata` header.

In a file with several projects, the georeference may belong to a later project
with another length unit than `length_unit_scale`, the first project's. Then
`metadata.georeferencing_length_unit_scale` states that project's unit: read the
map conversion with it. When that project's units cannot be read,
`metadata.georeferencing_units_refused` names it, and the coordinate operation is
left out with only the CRS kept (for the `IfcSite` fallback, the elevation is
left at 0).

If the server cannot read the first `IfcProject` record or its unit assignment,
it reports the project ID in `length_unit_refused`, omits the length scale
and produces no geometry. The data model remains available. Affected
elevations and layer thicknesses are empty. Each project reports its own
unit status, and explicit property and quantity units still apply. A readable
file with no length unit still uses metres.

The same metadata also carries optional `area_unit_scale` / `area_unit_status`,
`volume_unit_scale` / `volume_unit_status`, `time_unit_scale` / `time_unit_status`
and `mass_unit_scale` / `mass_unit_status` for the first `IfcProject`, plus a
`projects` array with each project's declared length, area and volume units.
A status is `declared`, `undeclared`, `unreadable`, `not_convertible` or
`unknown`. An
undeclared unit has a status and no scale: the SI default is not sent as if the
file declared it. A file that really declares square metres sends scale `1.0`
with status `declared`. Quantity and property rows carry the same optional
`unit_scale`, `unit_status` and `unit_symbol` columns. A value with its own
compatible `Unit` uses that unit. An unreadable declaration or a unit of the
wrong dimension has status `unreadable` and no scale. This includes a length
unit on a ratio or count and an unnamed conversion unit inside a derived unit.
Offset units and
temperature units without a known zero point send the symbol with status
`not_convertible` and no scale. A temperature in a derived unit represents a
difference, so its scale contributes to that unit without an offset. Without an
explicit unit, a row uses the context that declares its set or owns the
elements using it. If those contexts disagree on the unit assignment or the
owner cannot be resolved, the status is `unknown`.

### Cache Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/v1/cache/check/{hash}` | GET | Check if file is cached (200 or 404); pass the same `data_model_entities` the upload would, since a hit requires that data model |
| `/api/v1/cache/geometry/{hash}` | GET | Fetch cached geometry (no upload) |
| `/api/v1/cache/{key}` | GET | Retrieve the cached `POST /api/v1/parse` result for the `cache_key` that route returned, with `stats.from_cache: true` (404 when that route has not cached one) |
| `/api/v1/cache/{key}` | DELETE | Evict every cached representation of the source file that `cache_key` names (`200` with `{ key, deleted }`; `deleted: 0` when nothing was cached) |
| `/api/v1/parse/data-model/{key}` | GET | Fetch cached data model (200 hit; 202 a fill is running right now for this key; 400 the fill refused the model, with the reason in the body; 404 nothing cached and nothing filling it); `?data_model_entities=rooted` fetches the rooted-only variant |
| `/api/v1/parse/symbolic/{key}` | GET | Fetch 2D symbol data (`IfcAnnotation` + `IfcGrid`) as JSON (200 hit; 202 a parse that writes it is running right now; 404 nothing cached and nothing writing it) |

### Utility Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/` | GET | API information |
| `/api/v1/health` | GET | Health check (liveness; always open) |
| `/api/v1/ready` | GET | Readiness probe (503 while the memory breaker is shedding load) |
| `/api/v1/metrics` | GET | Prometheus text metrics (`404` unless `IFC_METRICS_ENABLED` is `1` or `true`); behind the bearer token when one is set, so a request without it gets `401` first |

!!! note "One key for `GET` and `DELETE /api/v1/cache/{key}`"
    Both methods take the same `{key}`: the request `cache_key` a parse
    returned (`result.cache_key` from `POST /api/v1/parse`, or the `cache_key`
    in a Parquet response's `X-IFC-Metadata` header). That is the file's
    SHA-256, then `-{opening_filter}`, then `-q{level}` for a non-default
    tessellation quality, then `-layers` for a parse sent with
    `layer_slicing=true`, e.g. `71c9…34c9-default` or `71c9…34c9-ignore_all-qhigh`.
    Both resolve it through the same function, so a key one accepts the other
    accepts, and anything else (a bare SHA-256, an internal storage key with a
    `-json-v22` or `-parquet-v32` suffix) is a `400 BAD_REQUEST` from both.
    `GET` returns the entry for that exact variant. `DELETE` removes every
    variant of that source file (all opening filters, quality levels and
    transports), since they are all derived from one file. Before #5750
    `DELETE` took the bare SHA-256 instead; pass the `cache_key` now.

    A cache `GET` decodes and re-encodes the whole stored model, so a hit holds
    a parse admission slot, like a parse does: under load it can answer
    `503 OVERLOADED` with a `Retry-After` header. A miss is answered without one.

!!! note "Cache reads are admitted too"
    Every route that hands back a stored model (`GET /api/v1/cache/{key}`,
    `/cache/geometry/{hash}`, `/parse/data-model/{key}`,
    `/parse/symbolic/{key}`, and the `?sha256=` probes) is charged to the
    admission budget for the stored entry's size until the client has read
    the whole response, so a hit can answer `503 OVERLOADED` with
    `Retry-After` under memory pressure. A read that only copies the entry out
    needs no parse slot, so it does not wait behind a running parse.
    `GET /api/v1/cache/check/{hash}` and every miss read no stored content and
    are never shed. A stored entry that turns out to be damaged is a miss
    (`404` on these routes, a re-parse on an upload) and is dropped from the
    cache, so the next `cache/check` reports it absent and the client uploads.

!!! note "A cache hit does not repeat the refused-record warning"
    A STEP record with more than 256 attributes or 16,777,216 values is left
    out of the data model. The server logs one warning when a Parquet route
    builds that model, with the number of refused records and up to ten of them
    by number.
    The stored model does not carry that list, so a cache hit logs nothing, and
    no response names the records, from a parse or from the cache. To see the
    warning again, evict the file with `DELETE /api/v1/cache/{key}` and upload
    it again.

!!! note "Optional bearer-token auth"
    When `IFC_SERVER_API_TOKEN` (or `API_TOKEN`) is set, all parse and cache
    endpoints require an `Authorization: Bearer <token>` header and return 401
    otherwise. The `/`, `/api/v1/health`, and `/api/v1/ready` probes stay open
    so health checks keep working. When unset (the default), all routes are
    open and the server logs a startup warning that it is unauthenticated.

## Client SDK

### IfcServerClient

```typescript
import { IfcServerClient } from '@ifc-lite/server-client';

const client = new IfcServerClient({
  baseUrl: 'http://localhost:3001',
  timeout: 300000,  // 5 minutes (default)
  token: 'my-token' // optional; sent as `Authorization: Bearer <token>`
});
```

Set `token` when the server runs with `IFC_SERVER_API_TOKEN`; without it the
parse and cache routes answer `401`.

### Parse Methods

Pass an `AbortSignal` in the parse options to cancel a request or stop reading
its response. The client's request timeout still applies. If the caller cancels
a Parquet cache probe, the client stops without starting an upload.


#### parseParquet (Recommended)

Best for most use cases - smaller payloads than JSON.

```typescript
const result = await client.parseParquet(file);

// Result contains:
// - cache_key: string
// - meshes: MeshData[]
// - metadata: ModelMetadata
// - stats: ProcessingStats
// - parquet_stats: { payload_size, decode_time_ms }
// - data_model?: ArrayBuffer (properties, quantities, hierarchy)
```

#### parseParquetOptimized

Smaller payloads than `parseParquet`, using integer quantization (0.1mm precision) and mesh deduplication.

```typescript
const result = await client.parseParquetOptimized(file);

// Same as parseParquet but with:
// - Integer vertex quantization (0.1mm precision)
// - Byte colors (0-255 instead of 0-1)
// - Mesh deduplication (instancing), rotation-aware: repeated occurrences of
//   one shape at different orientations (e.g. IfcMappedItem reuse) share one
//   template mesh, placed per instance by an origin + a 3x3 rotation
```

#### Which frame the meshes are in

The one-shot parse responses and the Parquet metadata headers carry
`mesh_coordinate_space`, declaring what the server subtracted before writing
the f32 vertices:

| Value | What was subtracted |
|---|---|
| `site_local` | the `IfcSite` placement's translation, and its rotation removed (`site_transform` puts it back) |
| `model_rtc` | a detected model-level anchor, reported as `metadata.coordinate_info.origin_shift`; no rotation removed |
| `raw_ifc` | nothing; vertices are in raw IFC world space |

The field is typed `MeshCoordinateSpace | undefined` (it was `string` until
the union landed), so a `switch` over the three tiers is exhaustive and a typo
in a comparison is a compile error. Two things make absence load-bearing rather
than a nuisance:

- a server older than the tag sends nothing;
- a server that sends a value outside the three has it DROPPED by the client,
  with a console warning, rather than handed on looking like a tier. The Rust
  side spells the tag `site_local` / `model_rtc` / `raw_ifc` and its own
  deserializer rejects anything else, so a fourth value means a producer that
  hand-rolled the JSON.

So handle `undefined`; do not read it as `raw_ifc`.

**The streaming API carries no tag at all.** `parseParquetStream`'s events and
its `ParquetStreamResult` have no `mesh_coordinate_space` field, so a streamed
model gives you no way to learn which frame its vertices are in. Use one of the
one-shot methods when you need to know. This gap is tracked on issue #4611.

```typescript
import {
  asMeshCoordinateSpace,
  MESH_COORDINATE_SPACES,
  withNarrowedCoordinateSpace,
  type MeshCoordinateSpace,
} from '@ifc-lite/server-client';

const result = await client.parseParquet(file);
if (result.mesh_coordinate_space === 'site_local') {
  // `site_transform` is the IfcSite placement to put back to reach world space.
  console.log(result.site_transform);
}

// From a string you obtained elsewhere (a config value, another server):
const fromConfig: unknown = 'model_rtc';
const space: MeshCoordinateSpace | undefined = asMeshCoordinateSpace(fromConfig);

// For a wire object you parsed yourself, e.g. a cached JSON body. MUTATES the
// object and returns it with the tag retyped, dropping an unrecognised one:
const cachedBody = '{"mesh_coordinate_space":"raw_ifc"}';
const checked = withNarrowedCoordinateSpace<{ mesh_coordinate_space?: unknown }>(
  JSON.parse(cachedBody)
);

// readonly ['site_local', 'model_rtc', 'raw_ifc']
console.log(space, checked.mesh_coordinate_space, MESH_COORDINATE_SPACES);
```

#### parseParquetStream

Progressive rendering for large files (>50MB).

```typescript
import { isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import type { MeshData as ServerMeshData } from '@ifc-lite/server-client';

// Server meshes use snake_case fields; map them to the renderer's MeshData.
// Keep `origin`: positions are relative to it (position in the mesh frame = origin + position).
const toRendererMesh = (m: ServerMeshData) => ({
  expressId: m.express_id,
  ifcType: m.ifc_type,
  // parseStream() and parse() deliver plain number lists in 20.1.0, the renderer needs typed ones
  positions: m.positions instanceof Float32Array ? m.positions : new Float32Array(m.positions),
  normals: m.normals instanceof Float32Array ? m.normals : new Float32Array(m.normals),
  indices: m.indices instanceof Uint32Array ? m.indices : new Uint32Array(m.indices),
  color: m.color,
  origin: m.origin,
  geometryClass: m.geometry_class,
  geometryItemId: m.geometry_item_id,
  materialId: m.material_id,
  material: { metallic: m.metallic, roughness: m.roughness },
});

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
// Leaves these out, and type geometry: shapes of IFC type objects that have no place in the building.
const isBuilt = (m: ServerMeshData) =>
  isPlacedGeometryClass(m.geometry_class ?? 0) && !notBuilt.includes(m.ifc_type);

const streamResult = await client.parseParquetStream(file, (batch) => {
  // Called for each geometry batch
  if (!renderer.addMeshes(batch.meshes.filter(isBuilt).map(toRendererMesh), true).ok) {
    throw new Error('GPU upload failed');
  }
});
```

Or use `parseStream()` **instead** of that last call, with the same helpers. Both
together would draw the building twice.

```typescript
for await (const event of client.parseStream(file)) {
  switch (event.type) {
    case 'start':
      console.log(`Processing ~${event.total_estimate} entities`);
      break;
    case 'batch':
      if (!renderer.addMeshes(event.meshes.filter(isBuilt).map(toRendererMesh), true).ok) {
        throw new Error('GPU upload failed');
      }
      break;
    case 'progress':
      console.log(`${event.processed}/${event.total}`);
      break;
    case 'complete':
      console.log(`Done in ${event.stats.total_time_ms}ms`);
      break;
    case 'error':
      throw new Error(event.code ? `${event.code}: ${event.message}` : event.message);
  }
}
```

`/parse/stream` caches nothing, so its `complete` event carries no
`cache_key`. It used to carry the file's bare SHA-256, which named no cache
entry (`GET /api/v1/cache/{key}` refuses it with a `400`); use `parse()` or
the Parquet routes when you need a key to fetch by later.

#### getMetadata

Quick metadata extraction without geometry processing.

```typescript
const metadata = await client.getMetadata(file);

// Returns:
// - schema_version: string (e.g. 'IFC2X3', 'IFC4', 'IFC4X3')
// - entity_count: number
// - geometry_count: number  // geometry jobs a default parse schedules (#8341)
// - file_size: number
// - oversized_id_count?: number  // records the scan refused (#3395)
// - malformed_record_found?: boolean  // a record was dropped (#3695)
```

The last two report that `entity_count` covers less than the file declares:
`oversized_id_count` is how many records were skipped for an instance name
too large to represent, and `malformed_record_found` means the scan dropped at least one
record with no terminating `;` of its own (an unterminated or unescaped
string, an unterminated comment, or a truncated upload), so the count covers
less than the file declares.

Both are **optional**, and absence is not the same as zero. A server older
than these fields sends neither, which means "not scanned for" — never
"clean". Branch on presence before reading the value:

```typescript
const metadata = await client.getMetadata(file);
if (metadata.malformed_record_found) {
  console.warn('This file is truncated — the counts above are partial.');
} else if (metadata.malformed_record_found === undefined) {
  console.warn('This server does not check; the counts may still be partial.');
}
```

### Cache Methods

#### Checking Cache Before Upload

`parseParquet` hashes the file client-side and checks the server cache
before uploading, so re-parsing the same file skips the upload automatically:

```typescript
// Automatic: parseParquet computes the SHA-256 and does the cache check
// internally, returning the cached result without re-uploading on a hit.
const result = await client.parseParquet(file);
```

To retrieve a previously processed result later, keep its `cache_key`. Re-calling
`parseParquet` serves the geometry straight from the cache; fetch the cached data
model (properties + spatial hierarchy) with `fetchDataModel`:

```typescript
// Geometry: re-calling parseParquet returns the cached result without re-upload.
const result = await client.parseParquet(file);

// Data model (properties + hierarchy) for a known cache key:
const controller = new AbortController();
const dataModelBuffer = await client.fetchDataModel(result.cache_key, { signal: controller.signal });
```

`getCached(key)` is the lower-level lookup for the JSON `parse()` cache: pass
it the `cache_key` a `parse()` call returned and it returns that
`ParseResponse`, or `null` if the server has not cached one. It is not the
retrieval path for Parquet geometry. The same `cache_key` is what
`DELETE /api/v1/cache/{key}` takes to evict the file (see Cache Endpoints);
a bare SHA-256 is refused by both with `400 BAD_REQUEST`.

#### Fetching Data Model

Properties and spatial hierarchy are computed in parallel and cached. Both
`/parse/parquet` and `/parse/parquet/optimized` write the data model
synchronously, BEFORE their response goes out, so a fetch right after either
one returns is already a hit; only the streaming route (`/parse/parquet-stream`)
fills it in the background. That fill starts when the stream starts and runs
beside it, so it may finish before or after the `complete` event. It is the one case
`GET /api/v1/parse/data-model/{key}` answers `202` for (a fill genuinely
running for that key — keep polling). A fill that refused the model (a table
over its size budget) leaves a `400` with the reason, and `fetchDataModel`
rejects with it. Everything else is `404`: no data model
was ever written for that key and none is in flight, so a client should stop
polling rather than retry forever. Both `fetchDataModel` and `fetchSymbolic` return
`null` for a missing cache entry (404) or when all attempts report pending (202).
HTTP errors, exhausted network/timeout retries, decoding errors, and caller
cancellation reject the promise. Pass `{ maxRetries, signal }` as the second
argument to cancel an in-flight request or retry delay; the numeric retry-count
form remains supported. Catch failures when properties or symbols are optional.

`fetchDataModel` treats `404` as terminal:

```typescript
import { decodeDataModel } from '@ifc-lite/server-client';

const result = await client.parseParquet(file);

// After parseParquet/parseParquetOptimized this is already cached; after the
// streaming route it may still be 202 for a moment, so fetchDataModel polls
// on 202 and gives up on 404.
try {
  const dataModel = await client.fetchDataModel(result.cache_key);

  if (dataModel) {
    const decoded = await decodeDataModel(dataModel);
    console.log(`Entities: ${decoded.entities.size}`);
    console.log(`Property sets: ${decoded.propertySets.size}`);
  }
} catch (error) {
  console.warn('Optional model properties are unavailable; keep the geometry:', error);
}

```

#### Rooted-only entities table (opt-in)

By default the data model's entities table carries every STEP instance in the
file. On a large model most of those rows are geometry and property plumbing
with no GlobalId (`IfcPolyLoop`, `IfcFace`, `IfcCartesianPoint`,
`IfcPropertySingleValue`, ...), and that one table can outweigh the optimized
geometry. A client that only ever looks up objects can ask for
`data_model_entities=rooted` (issue #6034): the entities table then carries

- every rooted entity (`IfcRoot` subtypes, the rows with a GlobalId), and
- every non-rooted instance another table of the same data model references by
  id: the `IfcMaterial`, layer, profile and constituent sets and usages the
  materials table names, and the `RelatingMaterial` / `RelatingClassification`
  / `RelatingDocument` of every relationship row.

So every id the relationships, property, quantity, material, classification,
document and spatial tables name still resolves in the entities table. Those
tables are byte-identical to the default payload's, `entity_id`s are unchanged,
and the kept rows stay in file order. The response header's
`data_model_stats.entity_count` still counts the whole model, in both variants.

Asking for it is also the cheaper way to parse a large model. The narrowing is
applied before the entity metadata is built, not after (issue #9582), so a
rooted request never materialises the rows it is going to drop. Measured on the
real route, a rooted parse of a large architectural model peaks at roughly half
the server's resident memory and finishes materially sooner than the default
variant; the table it produces is the same one either way, byte for byte. The
harness and the measured deltas are in `scripts/perf/README.md` under #9582.

The two variants are separate cache entries (`-datamodel-v26` and
`-datamodel-rooted-v26`), and each is served only to a request that names it, so
send the SAME value to the parse route, to `/cache/check`, and to
`GET /api/v1/parse/data-model/{key}`. A rooted parse writes only the rooted
table; fetching without the parameter afterwards asks for the full one and
gets `404`. A parse that finds its geometry cached but not the requested
variant's data model re-parses, as it does for a data model that predates the
current payload version.

```typescript
const options = { dataModelEntities: 'rooted' } as const;
const optimized = await client.parseParquetOptimized(file, options);
const rootedDataModel = await client.fetchDataModel(optimized.cache_key, options);
```

#### Fetching Symbolic Data

Symbolic fill records may include `geometry_item_id` for an unambiguous direct
fill item. Combine it with `express_id` and model identity to match a mesh;
absence means the occurrence is not qualified for that match. This provenance
supports 3D overlay routing without removing fills from 2D drawing output.

The JSON (`parse`) and streaming endpoints return the 2D symbol stream
(`IfcAnnotation` + `IfcGrid`) inline as `symbolic_data`. The binary Parquet
endpoints (`parseParquet`, `parseParquetOptimized`) can't carry it inline —
fetch it by cache key instead:

```typescript
const result = await client.parseParquet(file);

const symbols = await client.fetchSymbolic(result.cache_key);
if (symbols) {
  console.log(`Grid axes: ${symbols.grid_axes.length}`);
  console.log(`Annotations: ${symbols.polylines.length} polylines, ${symbols.texts.length} labels`);
}
```

Release 20.1.0 uses `-symbolic-v16` and `-json-v21`. From the next release, symbolic sidecars use `-symbolic-v17` and full JSON responses use `-json-v22`, which carry direct fill provenance, each fill's authored `style` and lower-first
space/zone bounded ranges with labelled reference values (#13749). The Parquet geometry keys are versioned separately;
a replay needs current symbolic metadata, so stale sidecars trigger a reparse.
Older symbol JSON remains decodable with unknown item provenance.

### Utility Methods

```typescript
// Health check
const health = await client.health();

// parse() gzip-compresses every upload. parseParquet() compresses too,
// except for files over 50 MiB or a base URL containing localhost/127.0.0.1;
// parseParquetStream() uploads uncompressed.

// Check Parquet decoder availability
const available = await client.isParquetSupported();
```

## Data Model

The server computes a complete data model including entities, property sets,
quantity sets, relationships, spatial hierarchy, and — matching `@ifc-lite/parser`
— per-element **classifications** (`IfcClassificationReference`), **materials**
(`IfcMaterialLayerSet` layers with metre thicknesses), and **documents**
(`IfcDocumentReference`). The latter three are exposed as flat, element-keyed
arrays on the decoded `DataModel` (`classifications`, `materials`, `documents`)
and decode to empty arrays when served by an older server/cache.

### Entities

One row per STEP instance in the file, or only the rooted ones plus the
instances other tables reference with `data_model_entities=rooted` (see
[Rooted-only entities table](#rooted-only-entities-table-opt-in)).

```typescript
interface EntityMetadata {
  entity_id: number;
  type_name: string;
  global_id?: string;
  name?: string;
  description?: string;
  object_type?: string;
  tag?: string;              // element Tag; absent from older servers
  predefined_type?: string;  // PredefinedType token, dots stripped
  has_geometry: boolean;     // containers: the record has a Representation; others: the class can have one
}
```

### Properties

```typescript
interface PropertySet {
  pset_id: number;
  pset_name: string;
  properties: Property[];
}

interface Property {
  property_name: string;
  property_value: string;
  property_type: string;
  data_type?: string;        // raw IFC value type, e.g. 'IFCLENGTHMEASURE'
  data_type_mixed?: true;    // IfcPropertyTableValue: no single data_type
  values?: string[];         // candidate values of a multi-valued property
}
```

### Quantities

```typescript
interface QuantitySet {
  qset_id: number;
  qset_name: string;
  method_of_measurement?: string;
  quantities: Quantity[];
}

interface Quantity {
  quantity_name: string;
  quantity_value: number;
  quantity_type: string;  // 'Area', 'Volume', 'Length', etc.
}
```

### Relationships

One row per (relating, related) pair: an `IfcRel*` record naming several
related objects is flattened into one row each, so the same `rel_id` can appear
on several rows.

```typescript
interface Relationship {
  rel_type: string;      // e.g. 'IFCRELAGGREGATES', as declared in the file
  relating_id: number;
  related_id: number;
  rel_id?: number;       // express id of the IfcRel entity
}
```

`rel_id` is what a Parquet or DuckDB export writes as `RelId`, and what
identifies the record to delete or edit. Two cases where it is not a live
express id:

- **Absent** (`undefined`) when the server predates the `datamodel-v6` payload,
  which is where the column was added. Consumers fall back to `0`; the viewer
  warns once naming the column, since every id reading 0 otherwise looks like a
  normal graph.
- **`0`** on the synthetic `TYPEHASPROPERTYSETS` rows. Those are read off
  `IfcTypeObject.HasPropertySets` to attach a type's own property sets, and no
  IFC entity declares them, so there is no id to carry.

### Spatial Hierarchy

```typescript
interface SpatialHierarchy {
  nodes: SpatialNode[];
  project_id: number;
  element_to_storey: Map<number, number>;
  element_to_building: Map<number, number>;
  element_to_site: Map<number, number>;
  element_to_space: Map<number, number>;
}

interface SpatialNode {
  entity_id: number;
  parent_id: number;
  level: number;
  path: string;
  type_name: string;
  name?: string;
  elevation?: number;
  children_ids: number[];
  element_ids: number[];
}
```

`element_ids` lists what the node contains, then the elements it aggregates or
nests directly and that nothing contains, as `@ifc-lite/parser` does. One case
differs: an aggregated record that the server cannot read is not listed, as it may
be a container.

## Parquet Format

The server uses Apache Parquet for efficient binary serialization.

### Standard Format

```text
[mesh_table][vertex_table][index_table]
```

- **Mesh Table**: express_id, ifc_type, vertex/index offsets, RGBA color, origin_x/y/z (Float64)
- **Vertex Table**: x, y, z (Float32), nx, ny, nz (Float32)
- **Index Table**: i0, i1, i2 (Uint32 triangle indices)

#### Reading a vertex

```text
vertex = origin + position
```

Add the two in f64. Both are Y-up metres, and the sum is in the frame
`mesh_coordinate_space` names. A mesh whose bounding-box centre lies 1 km or
more from the origin of that frame, on any axis, carries its place in `origin`
and holds positions relative to it: 50 km out an f32 position is only good to
4 mm. Meshes nearer than that usually have a zero origin, but not always, so add
it for every mesh. JSON meshes carry it as `origin: [x, y, z]` and leave the
field out when it is zero; the Parquet mesh table always has the columns.
`@ifc-lite/server-client` hands it on as `MeshData.origin` and does not add it to
`positions`. The optimized and shared-shape layouts also turn the position:
`origin + R * position`.

#### Shared-shape layout (opt-in)

`POST /api/v1/parse/parquet` and `/parse/parquet-stream` accept
`?parquet_layout=shared-shapes`. Occurrences of one shape — repeated furniture,
pipe runs, structural members — then share a single block of vertices instead of
each carrying a full copy, and the mesh table gains nine `rot0..rot8` columns
(row-major 3x3, Float32) placing each occurrence. Sharing runs in the same two
stages `/parse/parquet/optimized` uses (issue #5130): rotation-aware
`IfcMappedItem`/`IfcRepresentationMap` placement first, then a content hash of
each remaining occurrence's vertex/index buffers, so bit-identical repeats with
no instancing metadata at all still collapse onto one shape:

```text
world_vertex = origin + R * position
```

Both values in the same Y-up metres frame as the positions. On a model with
repeats the geometry payload is markedly smaller (a server test holds it to at
most 40% of the default layout on a real architectural model); a model with
nothing to share is unchanged apart from the identity rotation columns.

**It is opt-in, and it must stay that way.** The layout renders incorrectly on a
client that does not apply the rotation — every occurrence of a shared shape
lands at the template's placement — and this format carries no version marker
such a client could reject, so the server cannot produce it unless the request
says the client understands it. Omit the parameter and you get the layout above,
byte for byte.

Two further consequences:

- **`origin_x/y/z` must be read**, as on the default layout. There it is zero for
  most meshes, so a decoder that ignores it goes wrong only on meshes 1 km or
  more out. Under `shared-shapes` it carries the placement of every shared shape.
- **Send the same parameter to `/cache/check/{hash}` and
  `/cache/geometry/{hash}`.** The two layouts are cached separately
  (`-parquet-v32` / `-parquet-v33`) and never cross-serve, so a check that omits
  it answers about the other entry. `@ifc-lite/server-client` does this for you.

#### Sharing across stream batches (opt-in)

On `/parse/parquet-stream`, `shared-shapes` alone shares nothing: every batch
decodes on its own, so a shape is re-sent in every batch it occurs in, and the
streamed model is barely smaller than the default layout. Add
`&stream_shapes=cross-batch` (issue #5407) and the stream shares across batches
the way `/parse/parquet` shares across the whole model, while still streaming:

```bash
curl -N -X POST -F "file=@model.ifc" \
  "$SERVER/api/v1/parse/parquet-stream?parquet_layout=shared-shapes&stream_shapes=cross-batch"
```

A batch then carries only the shapes no earlier batch sent. Its mesh rows'
`vertex_start` / `index_start` index the vertex and index rows of the WHOLE
stream so far, so a row can point back into an earlier batch, and every `batch`
event states where its own tables start:

```json
{"type":"batch","batch_number":3,"mesh_count":1000,"data":"...","vertex_base":81234,"index_base":402111}
```

`index_base` counts indices (three per index-table row), the unit of
`index_start`. A client appends each batch's vertex and index tables at those
bases and decodes the batch's mesh rows against everything it holds. It must
refuse a batch whose base is not what it has received: that is a dropped or
reordered batch.

- **Why a second opt-in.** A client that sends only `shared-shapes` decodes each
  batch against that batch's own tables; a row pointing into an earlier batch
  would read out of range, or as another shape's vertices. The bases double as
  the server's acknowledgement: a server that predates the parameter ignores it
  and sends no bases, and each batch then decodes on its own as before.
- **Requires `parquet_layout=shared-shapes`.** Without the rotation columns
  nothing can be placed, so `stream_shapes=cross-batch` on the default layout
  answers `400`. Every other route ignores the parameter.
- **Cache.** Both stream modes fill the same `-parquet-v33` entry, a whole-model
  blob with one row group per batch, which `/cache/geometry/{hash}` serves and
  `decodeParquetGeometry` decodes either way. A cache hit replays to a
  cross-batch client batch by batch, bases included. A batch-local client
  cannot be handed rows that point backwards, so it receives an entry a
  cross-batch stream wrote as a single batch: correct, only not progressive.
- **Bounded server memory.** No occurrence outlives the batch it arrived in.
  What persists across batches is, per distinct shape, where it landed (40
  bytes, whatever the shape's size), and, per instanced representation, the one
  template mesh its later rotated occurrences are verified against, capped at
  256 MiB in total. Past the cap a representation is simply not carried forward:
  its later occurrences are shared within their batch or by content hash
  instead. Sharing degrades; correctness and the bound do not.
- **Client memory.** The client keeps the distinct shapes the stream sent,
  which is the size of the shared payload, not of the model.

`@ifc-lite/server-client`'s `parseParquetStream` sends the opt-in and decodes
both kinds of batch.

### Optimized Format

```text
[instance_table][mesh_table][material_table][vertex_table][index_table]
```

- **Instance Table**: entity_id, ifc_type, mesh_index, material_index
- **Mesh Table**: Deduplicated unique geometries
- **Material Table**: Deduplicated RGBA colors (Uint8)
- **Vertex Table**: Quantized integers (0.1mm precision)
- **Index Table**: Triangle indices

### Decoding on Client

```typescript
import {
  decodeParquetGeometry,
  decodeOptimizedParquetGeometry,
  decodeDataModel
} from '@ifc-lite/server-client';

// Standard Parquet
const meshes = await decodeParquetGeometry(parquetBuffer);

// Optimized Parquet (with vertex dequantization)
const optimizedMeshes = await decodeOptimizedParquetGeometry(parquetBuffer, 10000);

// Data model
const dataModel = await decodeDataModel(dataModelBuffer);
```

## Caching Strategy

### Content-Addressable Keys

Cache keys are derived from file content:

```
# {filter} is the opening filter (e.g. "default"); a non-default tessellation
# quality appends a "-q{level}" suffix after it, and layer_slicing=true a
# "-layers" suffix after that
{SHA256}-{filter}-json-v22            # POST /parse JSON response
{SHA256}-{filter}-parquet-v32         # Geometry (default layout)
{SHA256}-{filter}-parquet-v33         # Geometry (parquet_layout=shared-shapes)
{SHA256}-{filter}-parquet-metadata-v19 # Metadata header
{SHA256}-{filter}-parquet-progress-v13 # Stream progress checkpoints
{SHA256}-{filter}-datamodel-v26       # Properties & hierarchy
{SHA256}-{filter}-datamodel-rooted-v26 # Same, rooted-only entities table (data_model_entities=rooted)
{SHA256}-{filter}-symbolic-v17        # 2D symbol stream

# POST /parse/parquet/optimized has its own pair (issue #3889): the optimized
# payload is quantized and deduplicated, so a hit on one route must never
# satisfy the other. Both pairs are built from the same geometry pipeline, so
# a bump of -parquet-v32 almost always needs a bump of -parquet-optimized-v15.
# It shares the flat route's -datamodel-v26 above rather than having a data
# model of its own: since #5129 this route writes one too, gated on
# has_current_data_model before a replay (the same #3869 rule the flat route
# already applied, now also checked by the ?sha256= probe below) so a hit
# warmed before that change re-parses instead of replaying a geometry-only
# entry with no data model behind it.
# The optimized key ignores parquet_layout: this route has only ever emitted
# one payload shape, so there is no second namespace to select between.
{SHA256}-{filter}-parquet-optimized-v15           # Optimized geometry
{SHA256}-{filter}-parquet-optimized-metadata-v17 # Optimized metadata header (v3: data_model_stats, #5129; v4: header-only schema_version, #7691; v5 to v10, v12 to v15 and v17: move with the geometry; v16: #14634; v11: #15311)
```

Revision 18 retires meshes cached before the geometry fixes after 20.1.0.
Upload the original file once to rebuild its cached entries before using a hash-only request.
In release 20.1.0 (revision 17), the suffixes above are `-json-v21`,
`-parquet-v30` / `-parquet-v31`, `-parquet-metadata-v18`,
`-parquet-progress-v12`, `-datamodel-v25` / `-datamodel-rooted-v25`,
`-symbolic-v16`, `-parquet-optimized-v14`, and
`-parquet-optimized-metadata-v16`.

The two geometry keys coexist. A request
reaches one or the other according to its `parquet_layout` parameter (below).
They never cross-serve, because the shared-shape layout renders incorrectly on
a client that does not know to apply its rotation columns.

The `{SHA256}` half is what a client can supply itself, and three endpoints let
it: `GET /api/v1/cache/check/{hash}`, `POST /api/v1/parse/parquet-stream?sha256=`
and (issue #5128) `POST /api/v1/parse/parquet/optimized?sha256=` (above). A
client-supplied hash is a SELECTOR for entries that already exist and nothing
more: it never causes a parse or a write, and on a request that also carries a
file body it is discarded in favour of hashing that body. Both `?sha256=`
probes additionally require it to be 64 lowercase hex characters and answer
`400` otherwise, because the value is concatenated into the keys above and a
caller-shaped hash would otherwise be a caller-shaped key. `/cache/check` and
`/cache/geometry` do not check the shape; a malformed hash there simply names a
key nobody wrote, and they answer `404`. `GET` and `DELETE /api/v1/cache/{key}`
take the whole request `cache_key` rather than the hash, and refuse anything
that is not one with `400`.

Each suffix is bumped whenever the payload it names changes shape: a column
added to or removed from its tables, or a change in what an existing column
means. Without the bump a warm cache replays the old blob, the client decodes
it cleanly as if an older server had answered, and the change is silently
absent. The keys above are built in `apps/server/src/routes/parse/cache_keys.rs`;
that module is the single definition of each one.

### After an upgrade

A release that corrects the converted result raises the suffixes too, so the
server no longer finds what an earlier version stored. The release notes of
`@ifc-lite/server-bin` name the new keys. Clients that have the file need
nothing: they upload it, and the server converts it once more. Two cases need
a hand:

- **A model opened only by its hash** ([below](#opening-a-stored-result-without-the-file))
  answers `404`. Upload the original file to the server again, with the options
  the client asks for. The same applies to an entry that has expired
  (`CACHE_MAX_AGE_DAYS`).
- **Old and new servers behind one address**, while an update rolls out: a model
  that one version converted may have no properties or 2D symbols on the other
  (`404`), or older ones. Open the model again once every server runs the new
  version, or send each client to the same server throughout. A separate
  `CACHE_DIR` for each version does not help.

### Cache Flow

```mermaid
sequenceDiagram
    participant Client
    participant Server
    participant Cache

    Client->>Client: Compute SHA-256 hash
    Client->>Server: GET /cache/check/{hash}

    alt Cache Hit
        Server->>Cache: Lookup geometry
        Cache-->>Server: Parquet data
        Server-->>Client: 200 + geometry
        Note over Client: Skip upload entirely!
    else Cache Miss
        Server-->>Client: 404
        Client->>Server: POST /parse/parquet
        Server->>Server: Parse IFC
        Server->>Server: Extract geometry (parallel)
        Server->>Server: Extract data model (parallel)
        Server->>Cache: Store all results
        Server-->>Client: Parquet response
    end
```

### Cache Benefits

| Scenario | Without Cache | With Cache |
|----------|--------------|------------|
| First load of a file | Full parse + geometry extraction | Full parse + geometry extraction |
| Repeat load of the same file | Full parse again | **Serve pre-computed Parquet from disk** |
| Upload | Always | **Skipped entirely on a hit** (hash check first) |

On a cache hit the server does no parsing at all: the response is a disk read
plus network transfer, so repeat loads are much faster than the first load.

## Server Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | 8080 | Server port |
| `RUST_LOG` | info (+ debug for server/http spans) | Log filter (error, warn, info, debug, trace) |
| `MAX_FILE_SIZE_MB` | 500 | Maximum upload size in MB |
| `WORKER_THREADS` | CPU cores (`4` in the Docker image) | Server pool size and parallelism budget for parse workers. Each worker gets this divided by `IFC_MAX_CONCURRENT_PARSES`, rounded down to at least one thread |
| `CACHE_DIR` | `./.cache` (`/app/cache` in Docker) | Cache directory path |
| `REQUEST_TIMEOUT_SECS` | 300 | Request timeout in seconds |
| `IFC_STREAM_IDLE_TIMEOUT_SECS` | 600 | Seconds without socket-write progress before closing a connection. Even with this idle timer disabled (`0`), live parse streams allow 30 seconds of blocked writes, replenished by one second per 8 KiB written up to 30 seconds. This limit applies through the final socket flush, even after the worker exits. Expiry closes the connection and can truncate the stream |
| `INITIAL_BATCH_SIZE` | 100 | Geometry jobs in the first streamed batch |
| `MAX_BATCH_SIZE` | 1000 | Geometry jobs in every later streamed batch |
| `CACHE_MAX_AGE_DAYS` | 7 | Days after it was written that a cache entry expires: expired entries are misses on read and are deleted by a sweep at startup and then hourly. `0` keeps entries until deleted |
| `CORS_ORIGINS` | localhost dev origins | Allowed CORS origins (comma-separated, `*` for all) |
| `IFC_SERVER_API_TOKEN` | unset | Optional bearer token for parse/cache routes (falls back to `API_TOKEN`) |
| `IFC_MAX_CONCURRENT_PARSES` | `WORKER_THREADS` | Parse jobs admitted at once (CPU gate) |
| `IFC_MEM_BUDGET_MB` | 70% of detected memory limit | Bytes admitted at once (models plus their parse limits); `0` disables the memory gate and the parse worker's memory cap (its heap; on Linux also its resident set) |
| `IFC_PARSE_MEM_FACTOR` | 128 | Parse worker memory limit as a multiple of the model size, at least `IFC_PARSE_MEM_MIN_MB`, at most what the budget has left beside the model (which can be below the floor) |
| `IFC_PARSE_MEM_MIN_MB` | 1024 | Smallest parse worker memory limit, unless the budget has less left |
| `IFC_ADMISSION_QUEUE_DEPTH` | 2 x `WORKER_THREADS` | Requests allowed to queue for an admission permit |
| `IFC_ADMISSION_QUEUE_TIMEOUT_SECS` | 5 | Longest a queued request waits for a permit |
| `IFC_MEM_SHED_PCT` | 85 | RSS percentage of the budget above which new parses are shed |
| `IFC_METRICS_ENABLED` | false | Expose `GET /api/v1/metrics` |

### Image tags

The image is `ghcr.io/ltplus-ag/ifc-lite-server`.

| Tag | Points to | Platforms |
|-----|-----------|-----------|
| `latest` | The newest `@ifc-lite/server-bin` release. It moves only when a new version is released | amd64, arm64 |
| `<version>`, such as `2.0.1` | That release | amd64, arm64 |
| `main` | The newest build of the `main` branch, not released yet | amd64 |
| `<commit>`, the first 7 characters of the commit | The build of that commit | amd64; also arm64 for a release |

Pin a version in production, so that an upgrade happens when you choose it. Use
`main` only to try a change before its release.

### Docker Compose

```yaml
version: '3.8'

services:
  ifc-lite-server:
    image: ghcr.io/ltplus-ag/ifc-lite-server:latest
    ports:
      - "3001:8080"
    environment:
      - RUST_LOG=info
      - MAX_FILE_SIZE_MB=500
      - WORKER_THREADS=8
    volumes:
      - ifc-cache:/app/cache

volumes:
  ifc-cache:
```

!!! tip "Adding Health Checks"
    For orchestration systems requiring health checks, the server exposes
    `GET /api/v1/health`. The published image already ships `curl` and
    declares this check as its `HEALTHCHECK`. For your own image, if it
    includes `curl` or `wget`:

    ```yaml
    healthcheck:
      test: ["CMD-SHELL", "curl -f http://localhost:8080/api/v1/health || exit 1"]
      interval: 30s
      timeout: 10s
      retries: 3
    ```

### Production Deployment

For production, consider:

1. **Reverse Proxy** - Use nginx or Traefik for SSL termination
2. **Persistent Cache** - Mount a volume for the cache directory
3. **Resource Limits** - Set memory/CPU limits based on expected file sizes
4. **Monitoring** - Enable debug logging for troubleshooting

```bash
# Railway deployment
railway up
```

The repository ships a Railway configuration (`apps/server/railway.toml`). It
has no Fly.io or Kubernetes manifests; write those for your own platform.

## Streaming

### Streaming batch sizes

The streaming routes target `INITIAL_BATCH_SIZE` geometry jobs in the first batch (default 100, at least 1). Later batches target `MAX_BATCH_SIZE` jobs (default 1000), with the first batch size as a minimum. The final batch can be shorter. The size does not adapt to processing speed.

### Streaming Flow

```mermaid
sequenceDiagram
    participant Client
    participant Server
    participant Cache

    Client->>Server: POST /parse/parquet-stream
    Server->>Server: Spawn data-model fill (background task)
    Server->>Client: SSE: start {total_estimate, cache_key}

    par Geometry stream
        loop For each batch
            Server->>Server: Process geometry batch
            Server->>Client: SSE: batch {data, mesh_count}
            Client->>Client: Decode & render
        end
        Server->>Server: Start background task to finish and cache the Parquet row groups
        Server->>Client: SSE: complete {stats, metadata}
    and Data-model fill
        Server->>Server: Extract data model
        Server->>Cache: Store data model
    end
```

### Skipping the upload on a cache hit

The cache key is the SHA-256 of the bytes the server receives, so the upload
used to finish before the cache could be consulted: a hit on a 40 MB model
still paid for 40 MB on the wire. `POST /api/v1/parse/parquet-stream` therefore
accepts the hash on its own (issue #3901):

```bash
# No body. The hash names the entry; the query names which entry.
curl -X POST "$SERVER/api/v1/parse/parquet-stream?sha256=$SHA&parquet_layout=shared-shapes"
```

- **200** with the SSE stream: everything the replay needs was cached, and it
  replays exactly the events a live parse emits, batch by batch.
- **404**: nothing cached under that key. Resend the request with the multipart
  `file` body, which is the normal path. This is the same status
  `GET /api/v1/cache/check/{hash}` uses for "upload it".
- **400**: the `sha256` value is not 64 lowercase hex characters.

Two rules keep the parameter honest:

- **A hash sent alongside a body is ignored.** The received bytes decide which
  entry is read and written, always. A client cannot store one file's geometry
  under another file's key.
- **The hash only selects.** It can not cause anything to be parsed or written;
  a key with nothing behind it is a 404, never a parse.

Send the same `opening_filter`, `tessellation_quality`, `parquet_layout` and
`layer_slicing` you would send with the file. They are part of the cache identity, so a hash paired
with a different layout asks about a different entry.

`POST /api/v1/parse/parquet/optimized` accepts the same `?sha256=` parameter,
with the same two rules and the same status codes (issue #5128) — the only
difference is the response is a single body, not an SSE stream, so a hit is a
plain `200` rather than a replayed `start`/`batch`/`complete` sequence:

```bash
curl -X POST "$SERVER/api/v1/parse/parquet/optimized?sha256=$SHA"
```

Send the same `opening_filter` and `tessellation_quality` you would send with
the file, same as above — but not `parquet_layout`: that parameter is a
flat-route-only concept (above), and the optimized route ignores it, cache key
included, because it has only ever emitted one payload shape.

`@ifc-lite/server-client` does this for you: `parseParquetStream` hashes the
file locally, probes, and uploads on the 404. It also uploads when the probe is
not answered at all, which is what a server built before this change does (its
route still requires a multipart body, so a bodyless POST is rejected as a bad
boundary), when a proxy refuses the shape, when admission sheds the probe, or
when it times out. A probe gets a 5 second budget for its headers, not the
client's full request timeout, because a probe that is not fast is not worth
the upload it is delaying. Pass `{ skipCacheProbe: true }` to go straight to
the upload.

!!! note "Compressed uploads never hit the probe"

    The server keys on the bytes it parses, which is what it receives after
    unwrapping `.ifcZIP` or gzip. A probe carrying the hash of a still-packed
    file names a key nothing was written under, so it answers 404 and the
    client uploads. That is correct, just not a saving. `GET /cache/check`
    behaves the same way, for the same reason.

### Opening a stored result without the file

A host that keeps the IFC on its own server, has had it processed once, and
only wants a browser to show the result has no file to hash or upload. It
passes a `ProcessedModelRef` in place of the file:

```typescript
// The SHA-256 of the IFC bytes the server parsed names the stored result (for .ifcZIP or gzip, the unpacked IFC, not the archive); `bytes` is its size (optional, not sent; the viewer streams a model of unknown size).
const stored = { sha256: 'c0ffee…', bytes: 46_000_000 };
const result = await client.parseParquetStream(stored, (batch) => {
  console.log(`${batch.meshes.length} meshes`);
});
const dataModel = await client.fetchDataModel(result.cache_key);
```

`parseParquet` takes the same reference. Neither hashes or uploads anything,
and a miss rejects with an `IfcServerError` (`404`, `NOT_FOUND`) instead of
falling back to an upload: there are no bytes to send. This also happens
[after an upgrade](#after-an-upgrade) that raises the cache keys. Store the result with
the layout the client asks for (`parquet_layout=shared-shapes`, and
`stream_shapes=cross-batch` on the stream route), because the layout is part of
the cache identity.

The viewer has the same entry. Built with `VITE_IFC_SERVER_URL` (an absolute
URL, or a same-origin path such as `/ifc` behind a reverse proxy), it opens

```
/?processed=<sha256>&bytes=<source size>&name=<file name>
```

from the server alone: no IFC is requested, and there is no local fallback.
If a page URL contains both `?processed=` and `?model=`, the viewer uses the
processed entry and skips the `?model=` request. A malformed processed hash
still shows its link error.
A host that builds its own entry inside `apps/viewer` does the same without a
URL, and can name the server at runtime instead of at build time. Note that
`@/bootstrap` is an internal Vite alias inside `apps/viewer`, not a published
npm import; for stock viewer deployments without rebuilding the app, see
[Viewer Deployment Config](viewer-deployment-config.md):

```typescript
import { mountViewer, type ProcessedModelRequest } from '@/bootstrap';

function startViewer(container: HTMLElement, firstModel: ProcessedModelRequest) {
  const viewer = mountViewer(container, {
    processedModel: { ...firstModel, serverUrl: '/ifc' },
  });

  return (nextModel: ProcessedModelRequest) => {
    viewer.openProcessedModel(nextModel, { serverUrl: '/ifc' });
  };
}
```

The `processedModel` option opens the first model at mount and takes precedence
over a start model in the deployment configuration. The handle opens a later
model in the same viewer. It replaces the open models without a question, and
their unexported edits are lost. The host's model takes precedence over
`?processed=` and `?model=` in the page URL. A collaboration link (`?room=`)
also yields. If the page has started joining its room, the viewer leaves it
before opening the host's model. A room the user joined independently keeps
its session.

Each `serverUrl` applies to that request and its Retry. Without it, the request
uses the global server at load time. `viewer.setProcessingServerUrl(url)`
sets that global server. This URL replaces
`VITE_IFC_SERVER_URL` for every server request, so in a build with
`VITE_USE_SERVER=true` it also receives the uploads of IFC files opened from
disk. `VITE_USE_SERVER` still decides whether such uploads happen at all.
The hash selects a result; it is not a credential. Decide who may read a result
where the server is served, with its token or the proxy in front of it.

<a id="client-side-streaming"></a>
For client-side streaming (`parseParquetStream` and `parseStream`) with
placed-part filtering and `MeshData` mapping, see
[`parseParquetStream`](#parseparquetstream).

## Performance Optimization

### Server-Side

1. **Parallel Processing** - Geometry and data model extracted concurrently
2. **Rayon Thread Pool** - Utilizes all CPU cores
3. **Streaming Caching** - Meshes accumulated during stream, cached at end
4. **Lazy Data Model** - Client polls for data model while rendering geometry

### Client-Side

1. **Hash Check First** - Skip upload if file is cached
2. **Parquet Decoding** - WASM-based decoder for fast parsing
3. **Progressive Rendering** - Render batches as they arrive
4. **Background Polling** - Fetch data model while geometry renders

### Network

1. **Gzip Compression** - Applied on upload by `parse()`, and by `parseParquet()` for files up to 50 MiB (50 × 1024 × 1024 bytes) sent to a base URL that contains neither `localhost` nor `127.0.0.1`
2. **Parquet Format** - smaller than JSON (see [Performance](performance.md))
3. **SSE Streaming** - No polling overhead

## Error Handling

### Error envelope

Every error response, on every route and status, has the same JSON body:

```json
{ "error": "Not found: Cache key not found: 71c9…34c9-default", "code": "NOT_FOUND" }
```

`error` is a human-readable message; `code` is a stable identifier to branch
on. That covers handler failures and the responses no handler writes: a
malformed query string or non-multipart upload (`BAD_REQUEST`), a missing or
wrong bearer token (`UNAUTHORIZED`, with `WWW-Authenticate: Bearer`), an
unknown route (`NOT_FOUND`), a wrong method (`METHOD_NOT_ALLOWED`), the
request timeout (`REQUEST_TIMEOUT`), and a caught panic (`INTERNAL_ERROR`).
Before #5750 those used a `text/plain` body or no body at all.

| `code` | Status | Meaning |
|--------|--------|---------|
| `BAD_REQUEST` | 400 | Malformed request: bad query value, bad path key, not multipart, a gzip / `.ifcZIP` upload that does not decompress, or an upload that is not IFC-SPF once decompressed (ifcXML, an empty file, other bytes, or no leading signature: after an optional UTF-8 BOM, whitespace and `/* */` comments, `ISO-10303-21`, `ISO 10303-21` or `ISO10303-21` in any letter case, then optional whitespace or comments and `;`) |
| `MISSING_FILE` | 400 | Multipart upload with no `file` field |
| `MULTIPART_ERROR` | 400 | The multipart body could not be read |
| `UNAUTHORIZED` | 401 | Bearer token missing or wrong |
| `NOT_FOUND` | 404 | Nothing cached for this key, or no such route |
| `METHOD_NOT_ALLOWED` | 405 | Route exists, method does not (`Allow` lists the valid ones) |
| `REQUEST_TIMEOUT` | 408 | The request ran past `REQUEST_TIMEOUT_SECS`, or its upload went 30 s without a byte or fell below 8 KiB/s on average after its first 15 s |
| `FILE_TOO_LARGE` | 413 | Upload above `MAX_FILE_SIZE_MB` |
| `MEMORY_BUDGET_EXCEEDED` | 413 | The request needs more memory than the whole budget |
| `PARSE_MEMORY_LIMIT` | 413 | The parse passed its memory limit, or on a stream one mesh encodes larger than the frame the server reads (a sixteenth of the stream's reserve, see `OPERATIONS.md`); the server keeps serving. A stream ends in an `error` event instead |
| `OVERLOADED` | 503 | Admission queue full or memory breaker shedding; retry after `Retry-After` seconds |
| `PARSE_WORKER_DIED` | 503 | The parse worker could not initialize its large-stack geometry pool, was killed (for example by the OOM killer) or, on a stream, sent nothing for `IFC_STREAM_IDLE_TIMEOUT_SECS` |
| `PROCESSING_ERROR`, `PARQUET_ERROR`, `CACHE_ERROR`, `TASK_ERROR`, `INTERNAL_ERROR` | 500 | Server-side failure |

Two bodies are deliberately not the envelope: `GET /api/v1/ready` answers its
`503` with the same `{ status, version, service }` document as its `200`,
because it is a probe, and a failure after a stream has started arrives as an
SSE `error` event (below), because the `200` has already been sent.

### Server Errors

The client throws an `IfcServerError` for any non-2xx response, carrying the
HTTP `status` and the envelope's `code`:

```typescript
import { IfcServerError } from '@ifc-lite/server-client';

try {
  const result = await client.parseParquet(file);
} catch (error) {
  if (error instanceof IfcServerError) {
    if (error.code === 'FILE_TOO_LARGE') {
      console.error('File too large - increase MAX_FILE_SIZE_MB');
    } else if (error.code === 'REQUEST_TIMEOUT') {
      console.error('Timeout - try streaming for large files');
    } else if (error.code === 'OVERLOADED') {
      console.error('Server busy - retry shortly');
    } else {
      console.error(`Server error ${error.status}:`, error.message);
    }
  }
}
```

A body that is not the envelope (a proxy in front of the server answered)
still produces an `IfcServerError`, with `code` set to `HTTP_<status>`.

### Streaming Errors

A stream can fail in two different ways, and they surface differently.

The server can **report** a failure, which arrives as an `error` event. Its
`code`, when present, is the envelope code the same failure would have had
before the stream started (`PARSE_MEMORY_LIMIT`, `PARSE_WORKER_DIED`, ...):

```typescript
for await (const event of client.parseStream(file)) {
  if (event.type === 'error') {
    throw new Error(event.code ? `${event.code}: ${event.message}` : event.message);
  }
}
```

Or the stream can simply **stop** — the connection drops, or the server dies
mid-parse — in which case no `error` event is ever sent. There is nothing to
inspect in the loop, so `parseStream()` **throws** once the body ends without a
terminal event. Handle both:

```typescript
try {
  for await (const event of client.parseStream(file)) {
    if (event.type === 'error') {
      throw new Error(event.code ? `${event.code}: ${event.message}` : event.message);
    }
  }
} catch (error) {
  // "Stream ended without a complete event (connection dropped or the server
  // failed mid-parse)" — the parse did NOT finish, and no partial result
  // should be treated as one.
  console.error('Stream did not complete:', error);
}
```

Checking only for `event.type === 'error'` leaves the second case unhandled: the
loop ends early and the throw escapes uncaught. `parseParquetStream()` rejects with
the same error for the same condition.

### Connection Errors

```typescript
try {
  await client.health();
} catch (error) {
  // health() aborts after the client's `timeout` with a TimeoutError.
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    console.error('Server not responding');
  } else if (error instanceof TypeError) {
    // fetch rejects with a TypeError when it cannot connect at all.
    console.error('Server not reachable');
  } else {
    throw error;
  }
}
```

## Pinned elevation catalog preparation

The opt-in elevation relay consumes either the bundled regional pilot catalog or
an operator-prepared catalog selected at startup with
`IFC_LITE_ELEVATION_CATALOG=/absolute/path/catalog.json`. Enable the relay with
`IFC_LITE_ELEVATION_RELAY=1`. Catalog admission validates every canonical
Copernicus S3 host/path, tile bounds, ETag and byte length before serving ranges;
request URLs cannot choose another upstream host.

Prepare a metadata-only catalog explicitly, without starting an HTTP listener or
downloading rasters:

```sh
cargo run -p ifc-lite-server -- context-elevation-prepare --official-listing --max-pages 1000 --output ./copernicus-catalog.json
cargo run -p ifc-lite-server -- context-elevation-prepare --manifest ./supplied-catalog.json --output ./validated-catalog.json
```

Official preparation enumerates ListObjectsV2 on the fixed public Copernicus
GLO-30 bucket and retains only canonical root DEM TIFF objects. Auxiliary and
preview rasters are omitted. It refuses an incomplete result: at most 1000 pages,
1000 objects per page, 256 MiB of listing metadata, 40,000 DEM pins, 20 seconds
per response and 15 minutes overall. A supplied JSON manifest and the final
catalog each have a 32 MiB limit. Output is an atomic local file replacement;
failed preparation never publishes a partial catalog. The SHA-256 digest covers
the schema version and canonical sorted pins, including ETag and byte length.
Keep an earlier file to roll back; runtime catalog changes require a restart.

The browser queries the same admitted catalog through
`GET /api/context/elevation/catalog?west=7&south=46&east=8&north=47`.
It returns `{schemaVersion,revision,digest,tiles}`, where each tile contains
`{id,url,etag,byteLength,bounds,lastModified}` and the digest identifies the full
catalog snapshot. Queries return at most 64 intersecting pins and refuse larger
results with HTTP 413, requiring subdivision. Bounds must be finite and ordered;
split dateline queries. Range requests use
`GET /api/context/elevation/{id}?start=0&end=1023` and the same source identity.

An enumerated object proves pinned source availability only. It does not qualify
its raster pixels, browser codecs, vertical accuracy, ocean coverage or polar
coverage. Existing DSM/EGM2008 notices, missing-data refusal and per-window
network/decode budgets still apply; a global catalog does not certify worldwide
trusted elevation.

### Experimental prepared footprint service

A separate opt-in route serves the existing bounded local GeoParquet preparation
artifact. Configure fixed operator paths before starting the server:

```sh
IFC_LITE_FOOTPRINT_SERVICE=1 \
IFC_LITE_FOOTPRINT_MANIFEST=/absolute/path/to/manifest.json \
IFC_LITE_FOOTPRINT_CACHE=/absolute/path/to/context-artifacts \
cargo run -p ifc-lite-server --profile server-release
```

To run the local footprint preparation step directly from the command line
without starting the HTTP server:

```sh
cargo run -p ifc-lite-server -- --context-pilot ./manifest.json 7.222,46.776,7.225,46.778 ./context-artifacts
```

`GET /api/context/footprints?west=8&south=47&east=8.01&north=47.01`
returns the complete `footprints.citymodel.json` intermediate. Its strong ETag is
the artifact SHA-256, independently verified by the browser. Responses preserve
release, source digest, attribution, source geometry/WKB and height declarations;
they do not expose operator filesystem paths. Missing local coverage returns 404,
invalid or excessive bounds return 400, unavailable/over-budget preparation returns
422, concurrent preparation returns 429 and a 30-second deadline returns 504.
Requests never supply a source URL, manifest path, cache path or credentials.

Each geographic axis is capped at 0.25 degrees; west greater than east denotes a
small dateline-crossing query. Preparation retains the local pilot's limits:
8 shards, 64 MiB source bytes, 128 MiB declared decoded bytes, 100,000 scanned
rows, 64 row groups and a 16 MiB artifact. One blocking preparation runs at a
time, with overload rejection instead of a waiting queue. Cancellation and timeout
set the preparation cancellation flag; its permit remains occupied until the
blocking work exits. Durable publication is atomic and immutable; subsequent
identical requests reuse the verified artifact. Admission and source reading
still run per request. Cache limits remain 32 transactions and 256 MiB. Before a new transaction,
verified cold owned entries are evicted under the same cross-process lock used
by readers and writers. Successful cache reads refresh recency. Unknown files,
symlinks or corrupt catalogs are preserved and refused; frozen packages outside
the cache are never evicted. Cache artifact paths are not an archival contract.

A viewer file can select this fixed adapter through its canonical model loader:

```json
{"type":"IfcLiteContextSource","version":1,"provider":"prepared-footprints","bounds":[8,47,8.01,47.01],"targetCrs":"EPSG:32632"}
```

Set `VITE_FOOTPRINT_SERVICE_URL` in the viewer build to make the site-context panel
read footprints from this service instead of the public Overture release; use
`/api/context/footprints` for a same-origin route. Descriptor files fall back to
that path when it is unset. Prefer a same-origin reverse proxy. A cross-origin host
must allow the viewer origin and expose the `ETag` response header. Browser
requests omit credentials and refuse redirects. The worker verifies the bounded
artifact, projects it into the explicit metre CRS using the shared decoder and
returns a context GLB through `useIfcLoader.loadFile`; file descriptors cannot
supply a URL or alternate loading path.

These are **visualization-plane footprints**: Z=0 is unmeasured, source height
attributes do not become extrusion or ground elevation, vertical datum is unknown
and horizontal conversion accuracy is unestablished. Declared source licence text
establishes no artifact usage permission: all use permissions remain unknown.
The viewer shows that warning without inventing a source ban; frozen export
requires explicit allow permissions and remains refused. HTTP responses use `private,
no-store`; the operator's internal preparation cache remains bounded and local.
Artifact-specific ODbL classification and obligations remain an external/public
release qualification gate. Local opt-in preview does not certify worldwide
coverage, accurate site placement or public serving rights.

### Context operations: staged catalog rollback, quotas and metrics

- **Staged catalog promotion, quarantine and rollback:** Manage immutable
  catalog pointers atomically without mutating live pins in place:

```sh
cargo run -p ifc-lite-server -- context-catalog-ops stage /var/lib/ifc-context ./candidate-catalog.json
cargo run -p ifc-lite-server -- context-catalog-ops promote /var/lib/ifc-context sha256:<digest>
cargo run -p ifc-lite-server -- context-catalog-ops revoke /var/lib/ifc-context sha256:<digest> "bad datum or revoked terms"
cargo run -p ifc-lite-server -- context-catalog-ops rollback /var/lib/ifc-context
```

  Revoked digests are persisted and can never be re-promoted or restored via
  rollback. Note that `context-catalog-ops` updates only `active.json` in the
  operations directory; the live elevation relay reads `IFC_LITE_ELEVATION_CATALOG`
  (or the committed catalog when unset) at startup rather than `active.json`. To
  withdraw a revoked digest from serving, point `IFC_LITE_ELEVATION_CATALOG` at
  a staged catalog that omits the revoked pins and restart the server.
- **Per-tenant quotas & redacted metrics:** Both context endpoints apply
  hashed-key per-tenant sliding-window request/egress caps (returning HTTP 429
  without storing or logging raw tokens). When `IFC_METRICS_ENABLED=1`,
  `GET /api/v1/metrics` appends redacted Prometheus counters (`ifc_context_requests_total`,
  `ifc_context_egress_bytes_total`, `ifc_context_inflight_requests`,
  `ifc_context_prep_cache_total`, `ifc_context_prep_scan_bytes_total`,
  `ifc_context_prep_wall_ms_total`, and `ifc_context_catalog_info`).

## Next Steps

- [Parsing Guide](parsing.md) - Client-side parsing details
- [Rendering Guide](rendering.md) - WebGPU rendering features
- [Viewer Deployment Config](viewer-deployment-config.md) - Configuring a stock viewer deployment
- [API Reference](../api/typescript.md) - Complete API documentation
- [Architecture](../architecture/overview.md) - System design details
