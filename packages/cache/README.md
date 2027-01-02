# @ifc-lite/cache

Install `@ifc-lite/cache` to build a binary cache. To open a model in a script use `openModel` from [`@ifc-lite/sdk/headless`](https://www.npmjs.com/package/@ifc-lite/sdk). For a STEP pipeline use `parseModel` from [`@ifc-lite/parser`](https://www.npmjs.com/package/@ifc-lite/parser) and check `report.completeness`.

Binary cache format for IFClite. Caches the parsed data store and geometry in a compact binary format so a previously-loaded IFC reopens without re-running the full parse + tessellation pipeline (see [Performance](https://ifclite.dev/docs/guide/performance/)). Content-addressable (xxHash64 of the source IFC), so cache invalidation is automatic when the source bytes change. Include format version and geometry options in your cache key.

**Properties and quantities are not part of that speedup.** `BinaryCacheWriter.write` serializes whatever the data store's property/quantity tables already hold. A STEP-parsed store resolves properties lazily on demand and never populates those tables, so a cache written straight from a STEP parse round-trips with EMPTY property/quantity tables — a cache-restored model queries properties exactly as slow as a fresh parse (see [Querying](https://ifclite.dev/docs/guide/querying/)). If your application needs fast repeat property queries too, retain the source buffer alongside the cache entry and re-attach on-demand extraction on read, the way the viewer's cache hook does.

Geometry cache format v24 also preserves `CoordinateInfo.boundsRecoveryFallbackCount`
and `CoordinateInfo.lengthUnitScale`, including defined zero values. An absent
field remains unknown; reading a pre-v24 cache does not infer these values.
Versioned cache keys invalidate older entries once so fresh loads can retain
the complete coordinate metadata.

Format v25 keeps each mesh's optional `shadingColor`, pre-placement
`localBounds` and `localToWorld` placement matrix across a cache hit. Absent
fields stay absent; a pre-v25 entry reads them as unknown and is rebuilt once
through the versioned cache key.

Format v26 and v28 invalidate older relationship graphs through the versioned
cache key (v26 changes no bytes; v28 adds the parser relationship-coverage
trailer to the entity-index section). Format v27 adds the optional IfcSite
world origin (`CoordinateInfo.siteOrigin`). Format v29 stores compact GPU-record
meshes (`MeshData.compact`) as their records, in chunks flagged `CompactRows`,
and reads them back as compact meshes without decoding them. The current version is the exported
`FORMAT_VERSION`; [`SPEC.md`](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/cache/SPEC.md) lists every version.

## Installation

```bash
npm install @ifc-lite/cache @ifc-lite/parser @ifc-lite/geometry
```

## Skip the parse on warm load

The first call parses an uncompressed STEP file and caches the store and flat meshes. The second reads the cache. Models with textures are not cached and load in full each time. Both return placed parts. This example uses a `Map`. For persistence, use IndexedDB, a file or object storage such as S3.

```typescript
import {
  FORMAT_VERSION,
  xxhash64Hex,
  BinaryCacheReader,
  BinaryCacheWriter,
  toCacheDataStore,
  type GeometryData,
} from '@ifc-lite/cache';
import { parseModel } from '@ifc-lite/parser';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
const entries = new Map<string, ArrayBuffer>();

function placed(meshes: MeshData[]) {
  const parts = meshes.filter(
    (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
  );
  if (!parts.length) throw new Error('No placed parts');
  return parts;
}

async function loadWithCache(bytes: ArrayBuffer) {
  // Include FORMAT_VERSION and geometry mode in the key so a format bump or option change misses old entries.
  const key = `${xxhash64Hex(bytes)}-v${FORMAT_VERSION}-flat`;
  const cached = entries.get(key);
  if (cached) {
    const hit = await new BinaryCacheReader().read(cached).catch((error) => {
      console.warn('Unreadable cache, rebuilding', error);
      return null;
    });
    if (hit?.geometry && !hit.geometry.instancedShards?.length && hit.geometry.meshes.length) {
      return placed(hit.geometry.meshes);
    }
  }

  const { store, report } = await parseModel(bytes);
  if (report.completeness !== 'complete') throw new Error(report.completeness);
  const geometry = await buildGeometry(bytes);
  const parts = placed(geometry.meshes);
  // The cache keeps no textures and leaves out a mesh whose normals don't match its points. Don't cache those models.
  if (geometry.meshes.every((m) => !m.uvs && m.normals.length === m.positions.length)) {
    entries.set(key, await new BinaryCacheWriter().write(toCacheDataStore(store), geometry, bytes));
  }
  return parts;
}

async function buildGeometry(bytes: ArrayBuffer): Promise<GeometryData> {
  const processor = new GeometryProcessor({ enableInstancing: false });
  try {
    await processor.init();
    const meshes: MeshData[] = [];
    let coordinateInfo: GeometryData['coordinateInfo'] | undefined;
    for await (const event of processor.processAdaptive(new Uint8Array(bytes))) {
      if (event.type === 'unitRefused') throw new Error('Unsupported length unit');
      if (event.type === 'batch') {
        if (event.instancedShards?.length) throw new Error('Expected flat meshes');
        for (const mesh of event.meshes) {
          if (mesh.compact) throw new Error('Expected flat meshes');
          meshes.push(mesh);
        }
      }
      if (event.type === 'complete') {
        if (event.skippedHungElements) throw new Error('Geometry incomplete');
        coordinateInfo = event.coordinateInfo;
      }
    }
    if (!coordinateInfo) throw new Error('Geometry did not finish');
    return {
      meshes,
      coordinateInfo,
      totalVertices: meshes.reduce((n, m) => n + m.positions.length / 3, 0),
      totalTriangles: meshes.reduce((n, m) => n + m.indices.length / 3, 0),
    };
  } finally {
    processor.dispose();
  }
}

const response = await fetch('model.ifc');
if (!response.ok) throw new Error(response.statusText);
const bytes = await response.arrayBuffer();
console.log((await loadWithCache(bytes)).length, (await loadWithCache(bytes)).length);
```

`toCacheDataStore` adapts the parser's `IfcDataStore` (string `schemaVersion`) to the `CacheDataStore` shape `BinaryCacheWriter.write()` requires (numeric `schema` enum) — see the note above about what it does and does not carry over. `write()` includes geometry by default (`includeGeometry: true`). This example returns placed meshes and leaves rendering to [`@ifc-lite/renderer`](https://www.npmjs.com/package/@ifc-lite/renderer).

## Pure GLB read

If you already have a GLB blob (from a server, S3, etc.), skip the binary cache wrapper and load directly:

```typescript
import { loadGLBToMeshData, parseGLB } from '@ifc-lite/cache';

declare const glbBytes: Uint8Array; // e.g. new Uint8Array(await res.arrayBuffer())

const glbMeshes = loadGLBToMeshData(glbBytes); // synchronous
// MeshData[] ready to feed into @ifc-lite/renderer

// Or get the parsed GLB structure if you need lower-level access
const { json, bin } = parseGLB(glbBytes);
```

## Hashing utilities

Two hash functions are exposed for cache key generation:

```typescript
import { xxhash64, xxhash64Hex } from '@ifc-lite/cache';

const hexKey = xxhash64Hex(buffer);  // 16-char hex string
const rawKey = xxhash64(buffer);     // same hash as a bigint
```

The cache keys models by the xxHash64 of the source IFC, and `reader.validate(cacheBuffer, sourceBuffer)` uses the same hash to detect when the source has changed.

## Source fingerprints

`computeSourceFingerprint(bytes)` returns a `SourceFingerprint` (`{ hex, hash }`) using the byte length, a head window, a tail window when the file extends beyond the head, and eight interior windows. The amount read is bounded, so it is a cheap lookup key, not a content check: an edit that keeps the length and falls between the sampled windows gives the same fingerprint. `computeSourceFingerprintFromBlob(file)` gives the same result from a `Blob`/`File` through bounded slice reads. `sourceModelIdentity(name, bytes)` returns `` `${name}:${hex}` ``, the model identity the viewer, the CLI and the MCP server match rule-set `targets.modelFingerprints` against.

```typescript
import { computeSourceFingerprint, computeSourceFingerprintFromBlob, sourceModelIdentity } from '@ifc-lite/cache';

const { hex } = computeSourceFingerprint(buffer);
const same = await computeSourceFingerprintFromBlob(file); // same value for the same bytes
const identity = sourceModelIdentity('office.ifc', buffer);
```

## Building a cache outside the browser

`ifc-build-cache` is a native CLI that writes this format from an IFC file without a browser or the WASM heap, so a server, a build step or a function can prepare the cache that `BinaryCacheReader` then reads. It installs through cargo from the repository. See the [Native Cache Builder guide](https://ifclite.dev/docs/guide/native-cache/) for installation, which format version a build writes, and what a native cache leaves out.

## Format versioning

The byte-level layout, the reader's compatibility rules and the conformance criterion for another writer are specified in [`SPEC.md`](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/cache/SPEC.md).

The binary layout is versioned via the exported `FORMAT_VERSION` constant. Readers accept entries written by the current or an older format version (with backward-compatible decoding, e.g. the per-mesh source ids added in v14) and reject entries written by a newer one, so mixed-version deployments fail safely toward a cold parse. One exception: `read()` throws on geometry written before v13 (`skipGeometry: true` still reads the rest), so discard such an entry and rebuild it. Nonempty quantity tables written through v16, and nonempty property tables written before the `psetGlobalId` column was added during v16, are decoded with the current layout and can be misread; rebuild such entries. `skipGeometry: true` bypasses only the geometry check. `SPEC.md` §11 lists every version gate.

Version 19 preserves explicitly supplied canonical `MeshData.appearanceSource` provenance. Fresh canonical meshes store an identity marker; fragmented or expanded meshes reference a geometry-header source-index pool, shared across spatial chunks, plus their corner mapping. Restored metadata points to the restored mesh indices, preserving the topology identity fence required by appearance preview. Invalid identities, source lengths, pool references and corner ranges fail cache reading/writing instead of enabling an unsafe preview. Unmarked meshes remain unmarked; old records never acquire inferred canonical identity.

Version 20 appends the optional exact WASM RTC producer frame to `CoordinateInfo`, including an authoritative `needsShift: false` and a meaningful `true` frame at the zero origin. Direct reads of v13–v19 geometry remain supported with this provenance absent; it is never inferred from the older applied-only `wasmRtcOffset` field. Frame-present records strictly validate finite coordinates, the boolean decision, and offset consistency. Frame-absent records preserve legacy numeric offset values (including old non-finite values) for compatibility, without treating them as exact provenance.

The viewer includes `FORMAT_VERSION` in its cache key, so older entries reparse once and receive real provenance from the canonical geometry pipeline. Direct readers can still decode v13–v19 records for viewing, with metadata introduced by newer versions absent. When reading an older geometry header directly, pass its version as the second argument to `readGeometryHeadV13(reader, version)`; it defaults to the current format. Keep the returned chunk metadata when calling `decodeGeometryChunk`, since it carries the shared source-index pool. `read()`, `openGeometryChunksV13` and `decodeGeometryChunk` also accept `sharedArena: true`, which copies a chunk's mesh arrays into shared blocks instead of one buffer per array; such an array is a view into a shared block, so copy it (`array.slice()`) before transferring it. This does not add UV/image caching: texture-carrying viewer models retain their existing cache bypass.

## Inflating chunks off the main thread

`@ifc-lite/cache/chunk-inflate-pool` is a separate entry, so a browser host can load it lazily. `ChunkInflatePool` inflates a cache hit's compressed geometry chunks on a few workers; pass it in the options argument: `openGeometryChunksV13(buffer, sectionOffset, version, { inflate: pool.inflate })`. Output is byte-identical to `inflateRaw`. A worker failure falls back to inflating on the calling thread; a chunk that does not inflate there either rejects with `CorruptChunkError`, so the caller can delete the entry and parse fresh.

## Source-hash contract (and `omitSourceHash`)

By default the header stores the full-file `xxhash64` of the source in `sourceHash`, and `reader.validate()` / `read({ sourceBuffer })` compare against it. Hashing a large source is a full-file pass on the main thread (see [Performance](https://ifclite.dev/docs/guide/performance/)), so a caller that validates the source **another way** (e.g. an application-layer content hash plus a file modified-time guard, as the viewer's source-decoupled cache tier does) can pass `omitSourceHash: true`:

```typescript
import { BinaryCacheWriter, type CacheDataStore } from '@ifc-lite/cache';
import type { GeometryResult } from '@ifc-lite/geometry';

declare const cacheDataStore: CacheDataStore;
declare const geometry: GeometryResult;
declare const ifcBuffer: ArrayBuffer;

const writer = new BinaryCacheWriter();

// Skip the full-file hash; validate the source at the application layer instead.
const cacheBuffer = await writer.write(cacheDataStore, geometry, ifcBuffer, {
  includeGeometry: true,
  omitSourceHash: true,
});
```

Such an entry stores `sourceHash = 0n` and sets `HeaderFlags.SourceHashUnset`. Read it back via `CacheHeaderInfo.hasSourceHash`:

- `hasSourceHash === true`  → `sourceHash` is a real full-file hash; `validate()` and `read({ sourceBuffer })` work as usual.
- `hasSourceHash === false` → `sourceHash` is unset. `read({ sourceBuffer })` **skips** header validation (it does not fail-close on a valid cache), and `validate()` **throws** a clear error instead of returning a misleading `false`. Validate the source yourself (e.g. compare a stored content hash / mtime).

This is backward compatible: entries written before the flag existed have it unset-as-in-absent, so their `sourceHash` remains a real hash and continues to validate normally.

## Compact entity-index input

`CacheEntityIndex.byId` continues to accept an iterable of entity references. Column-aware producers may additionally implement `getColumns()`, returning `expressIds`, `byteOffsets`, `byteLengths`, `typeIndices` and `typeStrings` with the same rows as iteration. The parser's `CompactEntityIndex` supplies this method; the cache package does not require a parser runtime dependency.

Serialization borrows valid sorted columns synchronously, preserving stable duplicate order, normalized type names and first-row type-table order. It never mutates or detaches input backing. Unsupported column shapes use the iterable representation. Producers must keep borrowed columns stable during serialization and must not expose unrelated columns through this method. The existing binary format and generic iterable behavior are unchanged.

## Browser compression worker

`BinaryCacheWriter.write` accepts `compressGeometryChunksInWorker: true` to run geometry chunk compression in one lazily created browser module worker. The viewer enables it to keep codec work off the UI thread. The default is `false`, preserving workerless SDK and Node use. The existing compression size floor and four-chunk concurrency limit remain in effect; disabling `compressGeometryChunks` creates no worker. Cache format, chunk order, compressed-versus-raw selection and readers are unchanged.

The browser application must bundle the package worker asset and permit module workers. Worker startup, codec and transport failures reject the cache write; there is no silent main-thread retry. Only newly serialized chunk buffers cross the worker boundary, and the worker terminates after geometry serialization succeeds or fails. Source/model data stay with the caller. This moves compression CPU rather than eliminating it; include cache completion when measuring cold loads.

## Textured GLB capture import

`parseGLBToMeshData` and `loadGLBToMeshData` preserve base-colour `TEXCOORD_0`
coordinates (including normalized integer UVs and `KHR_texture_transform`),
texture references, node TRS/matrices and mirrored winding. UV vertices remain
separate across seams. Node translation stays in the double-precision `origin`.
Use `parseGLBImageResources(parsed.json, parsed.bin)` to obtain original encoded
PNG/JPEG images keyed by each mesh's `textureRef.url`. Decode these at the host
boundary; this package never allocates browser image objects. Embedded PNG/JPEG
magic bytes must match the declared MIME type before geometry or resources are
returned; MIME labels cannot bypass the host opacity checks.

This is opaque captured-albedo import. Embedded base-colour PNG/JPEG images and
repeat/clamp samplers are supported. External images/buffers, other UV sets,
mirrored repeat, sparse accessors, compression, skinning/morphs, vertex colours,
additional material maps, and textured MASK/BLEND produce explicit errors.
The viewer also refuses transparent image pixels, retains original bytes with
the model, and releases images on removal. It does not claim full PBR fidelity.

## API

See the [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-litecache).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
