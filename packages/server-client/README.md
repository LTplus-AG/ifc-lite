# @ifc-lite/server-client

Install this package to call an IFClite server from TypeScript. Run the server locally with `npx @ifc-lite/server-bin`, or deploy with Docker in production (scaffold via `npx create-ifc-lite my-server --template server`). Without a server, parse in the browser with [`@ifc-lite/parser`](https://www.npmjs.com/package/@ifc-lite/parser) and [`@ifc-lite/geometry`](https://www.npmjs.com/package/@ifc-lite/geometry).

TypeScript SDK for the IFClite server. Handles content-addressable caching (skip the upload if the server already has it), streaming via SSE, and Parquet/Arrow response decoding.

## Installation

```bash
npm install @ifc-lite/server-client
# Parquet/Arrow decoding (parseParquet, parseParquetStream, decodeParquetGeometry)
npm install parquet-wasm apache-arrow
# To draw the parts in a browser (the streaming example below)
npm install @ifc-lite/geometry @ifc-lite/renderer
```

`parquet-wasm` and `apache-arrow` are optional peer dependencies, loaded with a
dynamic import the first time a Parquet response is decoded.
`client.isParquetSupported()` only checks that `parquet-wasm` loads and
initialises; `apache-arrow` is imported later, when the first decoded table is
converted, so install both. The Parquet calls (`parseParquet`, `parseParquetStream`, `parseParquetOptimized`) need both. `parse` (JSON) and `parseStream` (SSE) work without them.

## Parse with caching (one-shot)

```typescript
import { IfcServerClient } from '@ifc-lite/server-client';

const client = new IfcServerClient({ baseUrl: 'https://your-server.com' });

const result = await client.parseParquet(file);
if (result.metadata.length_unit_refused !== undefined) {
  throw new Error(`Geometry refused: unusable length unit (#${result.metadata.length_unit_refused})`);
}

// Hashes the file client-side first, sends only the hash. If the server
// has it cached, the upload is skipped entirely — second loads are instant.
console.log(`${result.metadata.entity_count} entities, ${result.meshes.length} meshes`);
```

`ServerConfig` also takes `timeout` (milliseconds, default 300000) and
`token`. A configured `token` is sent as `Authorization: Bearer <token>` on parse
and cache requests; `health()` sends no token. Pass it when the server sets `IFC_SERVER_API_TOKEN`, which makes its
parse and cache routes reject unauthenticated calls.

## Stream a large file

`client` is the one from above, and `renderer` a `Renderer` from
[`@ifc-lite/renderer`](https://www.npmjs.com/package/@ifc-lite/renderer) after `init()`.

```typescript
import { isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import type { MeshData as ServerMeshData } from '@ifc-lite/server-client';
import type { MeshData } from '@ifc-lite/geometry';

// Server meshes are the snake_case wire shape. Converting them is a real seam,
// not a rename: `origin` and `geometryClass` must be OMITTED rather than
// stamped when absent or zero, so a world-baked mesh decodes identically over
// every transport, and the two disjoint source ids are tested against
// `undefined` rather than for truthiness. The viewer keeps the tested copy at
// apps/viewer/src/utils/serverMesh.ts (issue #1841, #3199); keep yours in step.
function convertServerMesh(m: ServerMeshData): MeshData {
  return {
    expressId: m.express_id,
    ifcType: m.ifc_type,
    positions: new Float32Array(m.positions),
    normals: m.normals ? new Float32Array(m.normals) : new Float32Array(0),
    indices: new Uint32Array(m.indices),
    color: m.color,
    ...(m.origin?.some((v) => v !== 0) ? { origin: m.origin } : {}),
    ...(m.geometry_class ? { geometryClass: m.geometry_class } : {}),
    ...(m.geometry_item_id !== undefined ? { geometryItemId: m.geometry_item_id } : {}),
    ...(m.material_id !== undefined ? { materialId: m.material_id } : {}),
  };
}

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
// Leaves these out, and type geometry: shapes of IFC type objects that have no place in the building.
const isBuilt = (m: ServerMeshData) =>
  isPlacedGeometryClass(m.geometry_class ?? 0) && !notBuilt.includes(m.ifc_type);

// `file` is a File from the picker. This page names the Parquet peers, so the loop uses parseParquetStream.
const streamed = await client.parseParquetStream(file, (batch) => {
  const upload = renderer.addMeshes(
    batch.meshes.filter(isBuilt).map(convertServerMesh),
    true, // streaming: throttle batch rebuilds
  );
  if (upload.ok === false) throw new Error(upload.reason);
});
if (streamed.metadata.length_unit_refused !== undefined) {
  throw new Error(`Geometry refused: unusable length unit (#${streamed.metadata.length_unit_refused})`);
}
console.log(`Done: ${streamed.stats.total_meshes} meshes`);
```

## Open a stored result without the file

When the server has already processed a model and the browser does not hold the
IFC, name the result by the SHA-256 of its source file:

```typescript
const stored = { sha256: 'c0ffee…', bytes: 46_000_000 };
const result = await client.parseParquet(stored); // or parseParquetStream(stored, onBatch)
```

Nothing is hashed or uploaded. A miss rejects with `IfcServerError` (`404`,
`NOT_FOUND`); there is no upload to fall back to. A server upgrade can cause such
a miss: upload the original file to the server again.

The reference helpers (`isProcessedModelRef`, `normalizeProcessedModelHash`,
`assertProcessedModelHash`, `processedModelSize`, `ProcessedModelRef`) are
exported from the root and from the `@ifc-lite/server-client/processed-model`
subpath, which imports none of the client or Parquet code.

## Health check + server info

```typescript
try {
  const info = await client.health();
  console.log(`Server v${info.version} (${info.status})`);
} catch {
  console.warn('Server unreachable, falling back to client-side parse');
}
```

## Lower-level: Parquet decoders

If you're consuming server responses outside the SDK (e.g. from a worker, or another runtime), the same Parquet/Arrow decoders are exposed directly:

```typescript
import { decodeParquetGeometry } from '@ifc-lite/server-client';

const meshes = await decodeParquetGeometry(arrayBuffer);
```

The decoded data model's `materials` rows identify each
`IfcRelAssociatesMaterial` through `association_id` and its
`RelatingMaterial` through `definition_id`. `kind` uses the exact IFC definition
name (`IfcMaterial`, `IfcMaterialLayerSet`, `IfcMaterialProfileSet`,
`IfcMaterialConstituentSet`, or `IfcMaterialList`). Member names and categories
are separate from the referenced `IfcMaterial` name and category; `material_id`
also identifies an unnamed list member. `material_name_present` distinguishes a
missing `IfcMaterial.Name` from an authored empty string, preserving the source
parser's list-member fallback. `member_count` lets consumers reject
incomplete association groups. These fields are absent in older server
payloads. A client validating material values should treat such partial rows as
unresolved rather than as proof of a mismatch.

Direct layers, profiles (including offset variants) and constituents use their
corresponding set kind without inventing a set name. Profile rows can carry
`profile_id`, `profile_name` and `profile_type` from the referenced profile
definition. On a taper, `profile_position` is `Start` or `End`, `set_name`
belongs to that endpoint and `layer_index` restarts at zero for each end.
The association's `member_count` spans both ends.

For `IfcMaterialLayerSetUsage` and `IfcMaterialProfileSetUsage`, `definition_id`
is the usage entity from `RelatingMaterial`, while `kind` reports the effective
referenced set.

## Which frame the meshes are in

The one-shot parse responses and the Parquet metadata headers carry
`mesh_coordinate_space`, the frame the server baked the vertices into
(`parseParquetStream`'s events do not carry it):

| Value | What was subtracted |
|---|---|
| `site_local` | the `IfcSite` placement's translation, and its rotation removed |
| `model_rtc` | a detected model-level anchor; no rotation removed |
| `raw_ifc` | nothing; vertices are in raw IFC world space |

It is typed `MeshCoordinateSpace | undefined`, so a `switch` over the three is
exhaustive. **Absent means the server did not say** - either it predates the
tag, or it sent a value outside the three, which this client drops (with a
console warning) rather than passing off as a tier. Handle absence; do not
treat it as `raw_ifc`.

```typescript
import {
  asMeshCoordinateSpace,
  IfcServerClient,
  MESH_COORDINATE_SPACES,
  withNarrowedCoordinateSpace,
  type MeshCoordinateSpace,
} from '@ifc-lite/server-client';

const client = new IfcServerClient({ baseUrl: 'https://your-server.com' });
const result = await client.parseParquet(file);

switch (result.mesh_coordinate_space) {
  case 'site_local': /* result.site_transform puts it back in world space */ break;
  case 'model_rtc':  /* metadata.coordinate_info.origin_shift is the anchor */ break;
  case 'raw_ifc':    /* already world space */ break;
  case undefined:    /* the server did not declare one */ break;
}

// Going the other way, from a string you got from somewhere else:
const fromElsewhere: unknown = 'site_local';
const space: MeshCoordinateSpace | undefined = asMeshCoordinateSpace(fromElsewhere);

// And for a wire object you parsed yourself, e.g. a cached JSON response.
// It MUTATES the object and hands it back with the tag retyped:
const checked = withNarrowedCoordinateSpace<{ mesh_coordinate_space?: unknown }>(
  JSON.parse('{"mesh_coordinate_space":"raw_ifc"}')
);

// readonly ['site_local', 'model_rtc', 'raw_ifc']
console.log(space, checked.mesh_coordinate_space, MESH_COORDINATE_SPACES);
```

## API

See the [Server Guide](https://ifclite.dev/docs/guide/server/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-liteserver-client).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
