/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Binary cache format types for .ifc-lite files
 */

import type { EntityTable, PropertyTable, QuantityTable, RelationshipGraph, StringTable, SpatialHierarchy, IfcStoreBase } from '@ifc-lite/data';
import type { MeshData, CoordinateInfo } from '@ifc-lite/geometry';

import type { CacheEntityIndex, CachedEntityIndexColumns } from './types-entity-index.js';
export type { CacheEntityRef, CacheEntityIndex, CachedEntityIndexColumns } from './types-entity-index.js';

/** Magic bytes: "IFCL" */
export const MAGIC = 0x4C434649; // "IFCL" in little-endian

/**
 * Current format version.
 *
 * v5: per-mesh `geometryClass` byte (Model/Types view switch, #957). Earlier
 * caches restored every mesh as class 0, so instanced type-library geometry
 * (class 2) rendered in Model mode and the Model/Types switch vanished
 * (`hasTypeGeometry` saw no non-zero classes). Bumping the version also bumps
 * the viewer's cache key, so stale v4 entries miss and re-mesh fresh.
 *
 * v6: per-mesh local-frame `origin` (3×f64) — the per-element AABB-centre the
 * wasm pipeline stores so building-scale f32 vertices don't collapse into fans
 * (world = origin + position). Without it, a cache restored from a local-frame
 * load has small local positions but no origin → every element renders scattered
 * near scene origin. The bump also invalidates pre-origin caches so they re-mesh.
 *
 * v7: IfcGroup-family entities (IfcZone / IfcSystem / IfcDistributionSystem) and
 * IfcSpatialZone now enter the EntityTable WITH their Name/LongName/ObjectType
 * (#1075). The binary format is unchanged, but a v6 cache has no group rows, so
 * a restored model would still show "Group #<id>" and omit zones/systems from
 * lists/lens. The bump invalidates pre-#1075 caches so they re-parse and resolve
 * the names.
 *
 * v8/v9: material-layer walls tag their per-layer slices `geometryClass` 3, and
 * the renderer draws that class BACKFACE-CULLED so the thin coincident-faced
 * slabs show the build-up without z-fighting into a hollow shell (v8 briefly
 * emitted a separate class-4 solid instead; v9 dropped it for the cull). The
 * byte format is unchanged (a geometryClass uint8), but a pre-v9 cache has the
 * old class-0 (or class-4) layer geometry, so a restored wall would render the
 * old glitchy stack. The bump invalidates those caches so layered walls re-mesh
 * with the class-3 slices the cull path expects.
 */
/**
 * v9→v10: GPU instancing. Opaque repeated occurrences are partitioned off the flat
 * geometry section into IFNS instancing shards (rendered from compact templates).
 * A v9 cache predates the shard section, so a v9 hit would restore the flat meshes
 * only and silently drop all instanced occurrences — the bump invalidates those so
 * the model re-meshes (and re-writes a complete v10 cache with the shards).
 */
/**
 * v10→v11: CSG void-cutting caps cutters at 16 per N-ary arrangement and subtracts
 * dense opening groups in chunks (#1432). For a host with >16 disjoint void cutters
 * this is solid-equivalent but NOT byte-identical: the per-chunk consolidate yields
 * a different tessellation and mesh hash than the old single arrangement. On
 * pre-#1432 builds those hosts often exceeded the escalation budget and fell back to
 * an AABB-box, so the chunked cut is also more correct. A v10 cache holds the old
 * (boxed or differently-fragmented) mesh + hash, so without a bump a restored model
 * would render stale geometry and the compare/diff feature would flag those hosts as
 * changed. The bump invalidates pre-#1432 caches so they re-mesh.
 */
/**
 * v11→v12: source vertex weld. Every element mesh is now welded at the source
 * (`build_mesh_data`): coincident vertices sharing a position + normal (+ UV)
 * are collapsed and indices remapped, and the per-EXPORT welds (GLB `to_yup` /
 * from-meshes) were removed as redundant. A v11 cache holds pre-weld
 * (per-face-duplicated) geometry; restoring it and exporting would now emit an
 * unwelded, 3-6x larger GLB (regressing the #1553 export-weld win for
 * cached-model users) and yields non-watertight raw MeshData. The byte layout
 * is unchanged, but the vertex/index buffers differ, so the bump invalidates
 * pre-weld caches to re-mesh (welded).
 */
/**
 * v12→v13: chunked geometry section (issue #1682, phase 4 of the
 * chunked-residency plan). The geometry section becomes:
 *   headLength u32, then head = {meshCount/totalVertices/totalTriangles,
 *   coordinateInfo, chunkCount u32, directory[chunkCount]}, then chunk
 *   records at their directory offsets. Meshes are grouped into spatially
 *   coherent chunks (grid cell of origin + first vertex, soft byte cap) and
 *   each chunk record is independently decodable + optionally deflate-raw
 *   compressed (browser/Node-native CompressionStream). Enables the streamed
 *   cache-hit load (first paint after the FIRST chunk instead of a full
 *   deserialize) and is the on-disk foundation for evict-to-disk residency.
 *   Per-mesh record layout inside a chunk is UNCHANGED from v12.
 *
 * v14: the per-mesh record gains the two DISJOINT source ids (#3199) —
 *   `geometryItemId` (an `IfcRepresentationItem`) and `materialId` (an
 *   `IfcMaterial`), two u32 written unconditionally with **0xFFFFFFFF** meaning
 *   absent. NOT 0, deliberately: `#0` is not a STEP instance name, but
 *   `router/layers.rs` DOES decode an unreferenced layer (an air gap) as
 *   `material_id = 0`. The producer filters that to absent as of #3199, so 0
 *   should never reach this record — the sentinel keeps the encoding correct
 *   without depending on that, since an absence marker the domain can produce
 *   is one upstream change from being wrong again.
 *   Bumped rather than read leniently because the record is positional: a v13
 *   reader handed a v14 record would take the origin's first f64 out of the two
 *   new u32 and every field after it would be garbage. A v14 reader still reads
 *   v13 records correctly — the fields are version-gated and degrade to
 *   `undefined`, which is the same state the runtime uses where the identity is
 *   genuinely merged away, so an old cache degrades to "unknown" and never to a
 *   WRONG id.
 *
 * v15: the Entities section gains a trailing `rawTypeName: Uint32Array[count]`
 *   of interned-string indices, appended after the typeRanges triples. Only
 *   ~1/4 of the concrete IFC product classes in the generated schema registry
 *   have an `IfcTypeEnum` member, so the enum column alone cannot name the
 *   rest; the live parser table has carried a raw-name column for that
 *   fallback all along and the cache did not, which turned every such element
 *   into 'Unknown' on a cache load. Bumped rather than sniffed because the
 *   section is positional: a v14 section has nothing after the triples, so a
 *   reader that read the column unconditionally would consume whatever
 *   follows. A v15 reader still reads v14 sections — the column is
 *   version-gated and degrades to the enum-only name, exactly the pre-v15
 *   behaviour.
 *
 * v15->v16: instanced shards go to IFNS v2 (#2985). Their instance records gain
 *   a trailing `itemId` and declare a 92-byte stride, and the InstancedShards
 *   section stores shard bytes VERBATIM -- it never re-encodes. So a v2 shard
 *   this build writes would sit under a cache key an OLDER bundle still
 *   matches, and that bundle's decoder is a strict `version !== 1` throw which
 *   `useGeometryStreaming` swallows with a console.warn. Every instanced
 *   occurrence would vanish while the flat geometry kept drawing: it reads as
 *   missing geometry, not as a version error. Deploy skew reaches that without
 *   a rollback (a tab opened before the deploy, an edge still serving the
 *   previous bundle), and this repo has been bitten by deploy skew before.
 *   The bump splits the keyspace rather than sharing it: an old bundle looks
 *   for v15, misses, re-parses, and writes v1 shards it can read; this build
 *   looks for v16. This is the ONE bump here that is deliberately destructive
 *   -- every existing entry re-meshes once -- because the alternative is a
 *   silent partial render on a bundle nobody can update.
 *
 * v16->v17: the QuantityTable gains a `qsetGlobalId` column (#3606),
 *   mirroring PropertyTable's `psetGlobalId` — `QuantityTable.getForEntity`
 *   now groups on (qsetName, qsetGlobalId) instead of qsetName alone, so
 *   two distinct `IfcElementQuantity` instances sharing a literal name
 *   (federated merge, or an exporter emitting the same Qto_ set twice)
 *   stay separate instead of the second instance's quantities landing
 *   under the first instance's GlobalId.
 *
 * v17->v18: the Relationships section gains a trailing shadowed-rel-ids
 *   trailer per direction (#3782): `RelationshipGraphBuilder.addEdge` now
 *   folds a repeat (source, target, type) triple into the surviving edge
 *   instead of dropping it, keeping the extra `IfcRel*` express ids so a
 *   delete of the surviving one doesn't erase a connection a sibling
 *   instance still names. Appended AFTER `edgeRelIds` so the v17 prefix
 *   stays byte-identical; a v18 reader handed a v17 section simply stops
 *   there and never emits `shadowedRelationshipIds` — matches the pre-v18
 *   in-memory behaviour exactly, since those graphs never tracked them
 *   either. Not the destructive kind of bump: no existing cache entry is
 *   wrong to read, only silent about a rare case until it is re-parsed.
 */
/** v19: optional canonical appearance provenance per mesh and a shared source-index
 * pool in the geometry head. Earlier records remain unmarked; viewer cache keys
 * include the version, so old entries reparse once rather than invent provenance. */
/** v20: optional exact WASM RTC frame provenance in CoordinateInfo. Older
 * records remain readable with that provenance absent. */
/** v21: relationship indexing covers every schema-resolvable exact IfcRel*
 * class (#4205). The bytes are unchanged, but cache keys must miss v20 graphs
 * that were produced before those buckets existed. */
export const FORMAT_VERSION = 32; // v32: reparse older entries to populate EntityTable.objectType for ordinary elements. Layout unchanged.
// v31: reparse older entries to populate EntityTable.description (#14993). Layout unchanged.
// v30: optional winning appearance style id in per-mesh metadata.
// v29: compact GPU-record rows in a geometry chunk flagged `CompactRows` (sections/geometry-compact.ts): a compact mesh's record holds no f32 arrays, and a v28 reader, which ignores the flag, would read those meshes as empty;
// Legacy versions: // v28: parser relationship coverage in the entity-index trailer, #9947; v27: optional CoordinateInfo IfcSite world origin, #9480; v26: bytes unchanged, but keys must miss v25 graphs, which may hold a misread relationship edge (`((#10),#14),#40` as "#14 relates #10") that nothing downstream refuses any more, #9192; v25: per-mesh shadingColor/localBounds/localToWorld trailer (sections/mesh-metadata.ts), #7350; v24: optional CoordinateInfo recovery count and length-unit scale, #7239; v23: type/mapped/instanced finishes, #5984

/** Geometry chunking parameters (v13+). Grouping is a WRITE-side layout
 *  policy: readers only trust the directory, so these can change without a
 *  format bump. Cell size mirrors the renderer's spatial bucketing default
 *  but is deliberately independent — the renderer re-buckets on load. */
export const GEOMETRY_CHUNK_CELL_SIZE = 32;
/** Soft cap on uncompressed bytes per chunk (mesh records never split). */
export const GEOMETRY_CHUNK_SOFT_BYTES = 8 * 1024 * 1024;
/** Chunks smaller than this skip compression (not worth the codec cost). */
export const GEOMETRY_CHUNK_COMPRESS_MIN_BYTES = 64 * 1024;

/** Per-chunk flags in the v13 geometry directory. */
export enum GeometryChunkFlags {
  None = 0,
  /** Chunk record bytes are deflate-raw compressed. */
  DeflateRaw = 1 << 0,
  /** v29: the record's mesh records are followed by the compact rows of its compact meshes (sections/geometry-compact.ts). */
  CompactRows = 1 << 1,
}

/** One entry of the v13 geometry chunk directory. */
export interface GeometryChunkInfo {
  /** v19 decoded header pool shared across chunks; not a directory wire field. */
  appearanceSources?: readonly Uint32Array[];
  /** World AABB of the chunk's meshes (f32, for future priority/culling). */
  aabbMin: [number, number, number];
  aabbMax: [number, number, number];
  /** Byte offset of the chunk record, relative to the geometry SECTION start. */
  byteOffset: number;
  /** Stored byte length of the chunk record (compressed length when compressed). */
  byteLength: number;
  /** Uncompressed byte length of the chunk record. */
  uncompressedLength: number;
  meshCount: number;
  flags: GeometryChunkFlags;
}

/** Section types in the binary format */
export enum SectionType {
  Strings = 1,
  Entities = 2,
  Properties = 3,
  Quantities = 4,
  Relationships = 5,
  Geometry = 6,
  Spatial = 7,
  Bounds = 8,
  EntityIndex = 9,
  InstancedShards = 10,
}

/** IFC schema version */
export enum SchemaVersion {
  IFC2X3 = 0,
  IFC4 = 1,
  IFC4X3 = 2,
}

/** Header flags */
export enum HeaderFlags {
  None = 0,
  Compressed = 1 << 0,
  HasGeometry = 1 << 1,
  HasSpatial = 1 << 2,
  /**
   * The `sourceHash` field is NOT a full-file `xxhash64` — it is unset (0) and
   * must not be used to validate the source. Set by writers that validate the
   * source by another means (see `omitSourceHash`), so `reader.validate()` /
   * `read({ sourceBuffer })` can fail LOUD (or skip) instead of silently
   * fail-closing on a real match. Backward-compatible: entries written before
   * this flag existed have it unset, so their `sourceHash` stays a real hash.
   */
  SourceHashUnset = 1 << 3,
}

/** Section flags */
export enum SectionFlags {
  None = 0,
  Compressed = 1 << 0,
}

/**
 * Header structure (64 bytes)
 */
export interface CacheHeader {
  magic: number;           // 4 bytes - "IFCL"
  version: number;         // 2 bytes - format version
  flags: HeaderFlags;      // 2 bytes - header flags
  sourceHash: bigint;      // 8 bytes - xxhash64 of source IFC
  schema: SchemaVersion;   // 1 byte - IFC schema version
  entityCount: number;     // 4 bytes - total entities
  totalVertices: number;   // 4 bytes - total vertices
  totalTriangles: number;  // 4 bytes - total triangles
  sectionCount: number;    // 2 bytes - number of sections
  // Reserved: 33 bytes to pad to 64
}

/**
 * Section table entry (16 bytes each)
 */
export interface SectionEntry {
  type: SectionType;       // 2 bytes
  flags: SectionFlags;     // 2 bytes
  offset: number;          // 4 bytes - byte offset from file start
  size: number;            // 4 bytes - uncompressed size
  compressedSize: number;  // 4 bytes - 0 if not compressed
}

/**
 * Options for writing cache
 */
export interface CacheWriteOptions {
  /** Include geometry data (default: true) */
  includeGeometry?: boolean;
  /** Include spatial hierarchy (default: true) */
  includeSpatialHierarchy?: boolean;
  /**
   * Skip the header's full-file `xxhash64(sourceBuffer)`: store `sourceHash = 0n`
   * and set {@link HeaderFlags.SourceHashUnset}. Use when the caller validates
   * the source by another means (e.g. an application-layer content hash), so a
   * large source pays NO full-file main-thread hash on write. Consumers that
   * would validate against the header (`reader.validate()` / `read({
   * sourceBuffer })`) can then detect the absence via {@link
   * CacheHeaderInfo.hasSourceHash} instead of silently fail-closing. Default
   * `false` (the writer hashes the whole `sourceBuffer`, unchanged).
   */
  omitSourceHash?: boolean;
  /** v13+: deflate-raw compress geometry chunk records above the size floor (default true); off for byte inspection. */
  compressGeometryChunks?: boolean;
  /** The meshes in the order the entry stores them (spatial chunks), which is the order a hit decodes them in. */
  onGeometryOrder?: (meshes: readonly MeshData[]) => void;
  /** Use one lazy browser module worker for geometry compression (default false).
   * Requires Worker support and a bundled worker asset; failure rejects the write.
   * Has no effect when compression is disabled or all chunks are below its floor. */
  compressGeometryChunksInWorker?: boolean;
  /** Yield to the event loop after each section (default false): short tasks while the page is interactive. */
  yieldBetweenSections?: boolean;
}

/**
 * Options for reading cache
 */
export interface CacheReadOptions {
  /** Skip loading geometry (default: false) */
  skipGeometry?: boolean;
  /** Skip loading spatial hierarchy (default: false) */
  skipSpatialHierarchy?: boolean;
  /** Validate source hash against provided buffer */
  sourceBuffer?: ArrayBuffer;
}

/**
 * Result from reading header only
 */
export interface CacheHeaderInfo {
  version: number;
  schema: SchemaVersion;
  /**
   * Full-file `xxhash64` of the source — VALID only when {@link hasSourceHash}
   * is true. When false it is `0n` and carries no meaning (see
   * {@link HeaderFlags.SourceHashUnset}).
   */
  sourceHash: bigint;
  /** Is {@link sourceHash} a real full-file hash (vs. an unset `0n`)? */
  hasSourceHash: boolean;
  entityCount: number;
  totalVertices: number;
  totalTriangles: number;
  hasGeometry: boolean;
  hasSpatialHierarchy: boolean;
  sections: SectionEntry[];
}

/**
 * Complete data store for IFC model
 */
export interface CacheDataStore {
  selectionRelationshipIndex?: IfcStoreBase['selectionRelationshipIndex'];
  schema: SchemaVersion;
  entityCount: number;
  strings: StringTable;
  entities: EntityTable;
  properties: PropertyTable;
  quantities: QuantityTable;
  relationships: RelationshipGraph;
  spatialHierarchy?: SpatialHierarchy;
  entityIndex?: CacheEntityIndex;
}

/**
 * Result from reading cache
 */
export interface CacheReadResult {
  dataStore: CacheDataStore;
  entityIndex?: CachedEntityIndexColumns;
  geometry?: {
    meshes: MeshData[];
    totalVertices: number;
    totalTriangles: number;
    coordinateInfo: CoordinateInfo;
    /** Raw IFNS GPU-instancing shard bytes (opaque repeated occurrences), persisted
     *  so a cache reload re-uploads them via the instanced path instead of dropping
     *  the instanced geometry. Empty/absent for non-instanced models. */
    instancedShards?: ArrayBuffer[];
  };
}

/** Header size in bytes */
export const HEADER_SIZE = 64;

/** Section entry size in bytes */
export const SECTION_ENTRY_SIZE = 16;
