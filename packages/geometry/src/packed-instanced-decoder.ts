/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Binary format parsing for INSTANCED geometry shards ("IFNS").
 *
 * Mirrors the Rust encoder in `rust/geometry/src/instancing/wire.rs`
 * (`encode_refs` / `decode_instanced`); the canonical spec these two statements
 * of the format both answer to lives at `rust/geometry/src/instancing/mod.rs`.
 * Carries each UNIQUE template geometry once + a per-occurrence instance row
 * (transform + entity id + colour), so the renderer can upload a template once
 * and `drawIndexed(.., instanceCount)`.
 *
 * Layout (little-endian):
 *   Header (8 × uint32): magic, version, templateCount, instanceCount,
 *                        positionsLen, normalsLen, indicesLen,
 *                        instanceStrideBytes
 *   Template table (templateCount × 48 bytes): posOff, posLen, nrmOff, nrmLen,
 *                        idxOff, idxLen (6 × uint32) then originX, originY,
 *                        originZ (3 × float64)
 *   Instance table (instanceCount × instanceStrideBytes): the 88-byte BASE
 *                        record — templateIndex (uint32), entityId (uint32),
 *                        colour (4 × float32), transform (16 × float32,
 *                        row-major) — then whatever trailing fields the stride
 *                        makes room for. Trailing field 1 is itemId (uint32) at
 *                        offset 88, so a shard carrying it declares a stride
 *                        of 92.
 *   Data: positions (Float32 × positionsLen), normals (Float32 × normalsLen),
 *         indices (Uint32 × indicesLen). Offsets/lengths are ELEMENT counts;
 *         indices stay local to each template's vertex range (0-based).
 *         The encoders give each template its own range in each pool; the reader
 *         only checks that all templates together read no more than a pool holds.
 *   Trailers, each optional, in this order; a reader that does not know them
 *         stops at the end of the pools: the `IFNL` template keys, then the
 *         `IFNO` own-order mark (magic, version).
 *
 * VERSIONING: APPEND-ONLY FIELDS AND A STRIDE THE READER READS.
 *
 * Per-instance fields are APPEND-ONLY, in a fixed canonical order. A field is
 * never removed and never reordered, so a record is always the 88-byte base
 * followed by trailing fields 1..n in that order. Header word 7 carries the
 * instance record STRIDE IN BYTES, which is what tells a reader how many of
 * those trailing fields the shard in front of it actually has: it decodes the
 * ones it knows and SKIPS the rest by stepping the stride.
 *
 * Word 7 was a literal `0` read by nobody in v1, and #2985 first spent it as a
 * FLAGS word. That was wrong. A decoder must REJECT a flag bit it does not
 * know, because an unknown bit changes the stride unknowably and a mis-strided
 * read yields plausible garbage rather than an error — so flags buy no forward
 * compatibility at all over the version word they duplicate. A stride the
 * decoder READS buys exactly that: a v3 shard that appends a field is still
 * readable here, at every known field's fixed offset, stepping over the tail.
 *
 * So the version gate is PERMISSIVE where it can be:
 *   - version 1 (or word 7 === 0): stride 88, no trailing fields. v1 wrote a
 *     literal 0 there and 0 is not a legal stride, so both readings agree. That
 *     is what lets a v1 shard already persisted verbatim in a cache
 *     (`@ifc-lite/cache`'s InstancedShards section stores the raw bytes and does
 *     not re-encode) keep loading. It is also what the Rust encoder writes when
 *     no occurrence names an item, so a base-record shard from THIS build is
 *     byte-identical to a v1 one and an older build can still read it.
 *   - any version >= 2 whose stride is READABLE and VALID (>= the 88-byte base,
 *     and small enough that the instance table it implies fits the buffer):
 *     decode the trailing fields this build knows, ignore the rest. A stride
 *     must also be 4-BYTE ALIGNED: every field on this wire is 4 bytes, and the
 *     pooled data views below cannot be constructed at an unaligned offset.
 * Version 0 is refused — it is not a version.
 *
 * Permissiveness here does NOT make the cache key safe in the other direction.
 * A bundle from before #2985 refuses any version but 1 outright, so
 * `@ifc-lite/cache`'s FORMAT_VERSION moves 15 → 16 with this change to stop such
 * a bundle matching a key whose stored shards are v2 and silently dropping every
 * instanced occurrence.
 */

import { toArrayBuffer } from './packed-geometry-decoder.js';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** `"IFNS"` little-endian — must match `INSTANCED_MAGIC` in wire.rs. */
export const INSTANCED_SHARD_MAGIC = 0x4946_4e53;
/** The HIGHEST version the Rust encoder writes — for a record carrying the
 *  trailing itemId; must match `INSTANCED_VERSION` in wire.rs. The encoder still
 *  writes 1 for a base-record shard. Neither is a ceiling on what this decoder
 *  reads — see the versioning note above. */
export const INSTANCED_SHARD_VERSION = 2;

const HEADER_WORDS = 8;
const TEMPLATE_RECORD_BYTES = 48;
/** Instance record bytes BEFORE any trailing field: templateIndex(4) +
 *  entityId(4) + colour(16) + transform(64). Also a v1 shard's stride, and the
 *  floor every declared stride is validated against. */
const INSTANCE_RECORD_BASE_BYTES = 88;
/** Byte offset of trailing field 1, itemId, within an instance record. */
const INSTANCE_ITEM_ID_OFFSET = INSTANCE_RECORD_BASE_BYTES;
/** Stride of a record carrying trailing field 1 (itemId) and nothing after it. */
const INSTANCE_RECORD_ITEM_ID_BYTES = INSTANCE_ITEM_ID_OFFSET + 4;
/** Trailing field 2 (#5984, written as v3): the occurrence's IFC-authored
 *  finish, metallic(f32) + roughness(f32), NaN where unauthored. Mirrors
 *  `INSTANCE_FINISH_OFFSET` in wire.rs. */
const INSTANCE_FINISH_OFFSET = INSTANCE_RECORD_ITEM_ID_BYTES;
const INSTANCE_RECORD_FINISH_BYTES = INSTANCE_FINISH_OFFSET + 8;

/** A unique geometry decoded from an instanced shard (uploaded once). */
export interface DecodedInstancedTemplate {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Per-template local origin (f64); world vertex = transform · (origin + position). */
  origin: [number, number, number];
}

/** One occurrence of a decoded template. */
export interface DecodedInstance {
  templateIndex: number;
  entityId: number;
  /** RGBA in 0–1. */
  color: [number, number, number, number];
  /** Row-major mat4 mapping the template's world geometry onto this occurrence. */
  transform: Float32Array;
  /** Added to the translation in f64, native IFC frame: a move of the occurrence that f32 could not hold at
   *  national-grid coordinates. Never in a shard; set by a host that moved the occurrence since. */
  offset?: readonly [number, number, number];
  /** The `IfcRepresentationItem` this occurrence's geometry was tessellated
   *  from, so a host can drill from a rendered instanced piece back to the
   *  entity in the IFC source. Undefined when the shard's stride declares no
   *  trailing item-id field (a v1 shard, or a model whose producer named no
   *  item at all) and when this record's own id is the `0` sentinel. */
  itemId?: number;
  appearanceStyleId?: number;
  /** IFC-authored metallic / roughness (#5984), the same finish a flat mesh
   *  carries as `MeshData.material`. Undefined where unauthored and on a shard
   *  whose stride stops short of trailing field 2. `0` is a value. */
  metallic?: number;
  roughness?: number;
}

/** A decoded instanced shard. */
export interface DecodedInstancedShard {
  templates: DecodedInstancedTemplate[];
  instances: DecodedInstance[];
  /** Whether the declared instance stride reaches the trailing itemId field.
   *  REQUIRED rather than optional on purpose: it is what a consumer keys the
   *  per-occurrence itemId allocation off (`prepareInstancedRender`), and an
   *  omitted flag would read as "no ids" and silently drop them — the absence-
   *  looks-like-success shape this whole change is about. The encoder derives
   *  it from the data, so `false` means no occurrence in the shard names an
   *  item, not merely that this build cannot see them. */
  carriesItemIds: boolean;
  /** Whether the stride reaches trailing field 2, the finish (#5984). Optional
   *  so a shard built by hand before it existed still type-checks; the decoder
   *  always sets it. */
  carriesFinishes?: boolean;
  /** Per-template model-wide key from the `IFNL` trailer a global instance
   *  plan appends (u64 as `"hi:lo"`, `''` = unkeyed); undefined when the shard
   *  has no trailer. Records of one model sharing a key are one template: a
   *  consumer may draw them as one (the renderer's keyed slots). */
  templateKeys?: string[];
  /** Every template lists its triangles in the order of the shape itself (the
   *  `IFNO` mark), so an occurrence whose transform mirrors has them reversed.
   *  Undefined on a shard without the mark: which order its mirrored
   *  occurrences need is unknown, and they keep the template's. */
  ownOrder?: true;
}

/** `"IFNL"` little-endian: the template-key trailer magic (u64 keys). */
export const INSTANCED_KEY_TRAILER_MAGIC = 0x4946_4e4c;
/** `"IFNO"` little-endian: the own-order mark; must match `OWN_ORDER_MAGIC` in wire.rs. */
export const INSTANCED_OWN_ORDER_MAGIC = 0x4946_4e4f;
/** The rule the mark states; another version is another rule and reads as unmarked. */
export const INSTANCED_OWN_ORDER_VERSION = 1;

/** Whether a payload's leading magic marks it as an instanced ("IFNS") shard. */
export function isInstancedShard(payload: unknown): boolean {
  try {
    const buffer = toArrayBuffer(payload);
    if (buffer.byteLength < 4) return false;
    return new Uint32Array(buffer, 0, 1)[0] === INSTANCED_SHARD_MAGIC;
  } catch {
    return false;
  }
}

/** A shard's validated tables: its templates, and where its instance records lie. */
export interface InstancedShardTables {
  buffer: ArrayBuffer;
  version: number;
  templates: DecodedInstancedTemplate[];
  instanceCount: number;
  /** Byte offset of the first instance record; a multiple of 4. */
  instanceTableOffset: number;
  /** Bytes per instance record; a multiple of 4. */
  instanceRecordStride: number;
  /** Where the pools end; an optional key trailer follows. */
  poolsEnd: number;
}

/** Byte offset of the transform (16 x f32, row-major) within an instance record. */
export const INSTANCE_TRANSFORM_OFFSET = 24;

/**
 * Read a shard's header and templates without materialising its occurrences.
 * Throws on bad magic/version or a truncated buffer.
 */
export function readInstancedShardTables(payload: unknown): InstancedShardTables {
  const buffer = toArrayBuffer(payload);
  if (buffer.byteLength < HEADER_WORDS * 4) throw new Error('Instanced shard too small for header');
  const header = new Uint32Array(buffer, 0, HEADER_WORDS);
  const [magic, version, templateCount, instanceCount, positionsLen, normalsLen, indicesLen] = header;
  if (magic !== INSTANCED_SHARD_MAGIC) throw new Error('Invalid instanced shard magic');
  // Permissive on version (>=1), strict on stride: forward-compatible trailing fields step over unknown tails.
  if (version === 0) throw new Error(`Unsupported instanced shard version: ${version}`);
  // Word 7 is `reserved` (0) in v1 and instance record stride from v2 on.
  const declaredStride = version >= 2 ? header[7] : 0;
  const instanceRecordStride = declaredStride === 0 ? INSTANCE_RECORD_BASE_BYTES : declaredStride;
  if (instanceRecordStride < INSTANCE_RECORD_BASE_BYTES) {
    throw new Error(`Instanced shard instance stride ${instanceRecordStride} is below the ${INSTANCE_RECORD_BASE_BYTES}-byte base record`);
  }
  if (instanceRecordStride % 4 !== 0) {
    throw new Error(`Instanced shard instance stride ${instanceRecordStride} is not a multiple of 4`);
  }
  const templateTableOffset = HEADER_WORDS * 4;
  const instanceTableOffset = templateTableOffset + templateCount * TEMPLATE_RECORD_BYTES;
  const positionsByteOffset = instanceTableOffset + instanceCount * instanceRecordStride;
  const normalsByteOffset = positionsByteOffset + positionsLen * 4;
  const indicesByteOffset = normalsByteOffset + normalsLen * 4;
  const expectedBytes = indicesByteOffset + indicesLen * 4;
  if (buffer.byteLength < expectedBytes) {
    throw new Error(`Instanced shard truncated: have ${buffer.byteLength}, need ${expectedBytes}`);
  }

  // Pooled data arrays (views into the shard buffer; sub-viewed per template).
  const positions = new Float32Array(buffer, positionsByteOffset, positionsLen);
  const normals = new Float32Array(buffer, normalsByteOffset, normalsLen);
  const indices = new Uint32Array(buffer, indicesByteOffset, indicesLen);

  // Template table starts at byte 32 (8-byte aligned) with 48-byte records, so u32/f64 views read directly on LE hosts.
  const u32 = IS_LITTLE_ENDIAN ? new Uint32Array(buffer, 0, Math.floor(buffer.byteLength / 4)) : null;
  const f64 = IS_LITTLE_ENDIAN ? new Float64Array(buffer, 0, Math.floor(buffer.byteLength / 8)) : null;
  const view = IS_LITTLE_ENDIAN ? null : new DataView(buffer);
  const templates = new Array<DecodedInstancedTemplate>(templateCount);
  let posRead = 0, nrmRead = 0, idxRead = 0;
  for (let t = 0; t < templateCount; t += 1) {
    let posOff: number, posLen: number, nrmOff: number, nrmLen: number, idxOff: number, idxLen: number;
    let origin: [number, number, number];
    if (u32 && f64) {
      const tw = templateTableOffset / 4 + t * 12;
      posOff = u32[tw]; posLen = u32[tw + 1];
      nrmOff = u32[tw + 2]; nrmLen = u32[tw + 3];
      idxOff = u32[tw + 4]; idxLen = u32[tw + 5];
      const dw = templateTableOffset / 8 + t * 6 + 3;
      origin = [f64[dw], f64[dw + 1], f64[dw + 2]];
    } else {
      const base = templateTableOffset + t * TEMPLATE_RECORD_BYTES;
      posOff = view!.getUint32(base, true); posLen = view!.getUint32(base + 4, true);
      nrmOff = view!.getUint32(base + 8, true); nrmLen = view!.getUint32(base + 12, true);
      idxOff = view!.getUint32(base + 16, true); idxLen = view!.getUint32(base + 20, true);
      origin = [view!.getFloat64(base + 24, true), view!.getFloat64(base + 32, true), view!.getFloat64(base + 40, true)];
    }
    if (posOff + posLen > positionsLen || nrmOff + nrmLen > normalsLen || idxOff + idxLen > indicesLen) {
      throw new Error(`Instanced shard template ${t} pool offset out of bounds`);
    }
    posRead += posLen;
    nrmRead += nrmLen;
    idxRead += idxLen;
    if (posRead > positionsLen || nrmRead > normalsLen || idxRead > indicesLen) {
      throw new Error(`Instanced shard templates up to ${t} read more than their pools hold`);
    }
    templates[t] = {
      positions: positions.subarray(posOff, posOff + posLen),
      normals: normals.subarray(nrmOff, nrmOff + nrmLen),
      indices: indices.subarray(idxOff, idxOff + idxLen),
      origin,
    };
  }

  return { buffer, version, templates, instanceCount, instanceTableOffset, instanceRecordStride, poolsEnd: expectedBytes };
}

/**
 * Decode an instanced ("IFNS") geometry shard. Throws on bad magic/version or a
 * truncated buffer.
 */
export function decodeInstancedShard(payload: unknown): DecodedInstancedShard {
  const { buffer, version, templates, instanceCount, instanceTableOffset, instanceRecordStride, poolsEnd } =
    readInstancedShardTables(payload);
  const carriesItemIds = instanceRecordStride >= INSTANCE_RECORD_ITEM_ID_BYTES;
  const carriesFinishes = instanceRecordStride >= INSTANCE_RECORD_FINISH_BYTES;
  const carriesStyles = version >= 4 && instanceRecordStride >= INSTANCE_RECORD_FINISH_BYTES + 4;
  const templateCount = templates.length;
  const instances = new Array<DecodedInstance>(instanceCount);

  const wordCount = Math.floor(buffer.byteLength / 4);
  const u32 = IS_LITTLE_ENDIAN ? new Uint32Array(buffer, 0, wordCount) : null;
  const f32 = IS_LITTLE_ENDIAN ? new Float32Array(buffer, 0, wordCount) : null;
  const view = IS_LITTLE_ENDIAN ? null : new DataView(buffer);

  if (u32 && f32) {
    const tableWord = instanceTableOffset / 4;
    const strideWords = instanceRecordStride / 4;
    for (let i = 0; i < instanceCount; i += 1) {
      const w = tableWord + i * strideWords;
      const templateIndex = u32[w];
      if (templateIndex >= templateCount) {
        throw new Error(`Instanced shard instance ${i} references missing template ${templateIndex} (have ${templateCount})`);
      }
      const entityId = u32[w + 1];
      const color: [number, number, number, number] = [f32[w + 2], f32[w + 3], f32[w + 4], f32[w + 5]];
      const transform = f32.slice(w + 6, w + 22);
      const itemId = carriesItemIds ? u32[w + 22] : 0;
      const metallic = carriesFinishes ? f32[w + 23] : NaN;
      const roughness = carriesFinishes ? f32[w + 24] : NaN;
      const styleId = carriesStyles ? u32[w + 25] : 0;
      instances[i] = styleId !== 0
        ? {
            templateIndex, entityId, color, transform,
            itemId: itemId !== 0 ? itemId : undefined,
            appearanceStyleId: styleId,
            metallic: Number.isFinite(metallic) ? metallic : undefined,
            roughness: Number.isFinite(roughness) ? roughness : undefined,
          }
        : {
            templateIndex, entityId, color, transform,
            itemId: itemId !== 0 ? itemId : undefined,
            metallic: Number.isFinite(metallic) ? metallic : undefined,
            roughness: Number.isFinite(roughness) ? roughness : undefined,
          };
    }
  } else {
    const dv = view!;
    for (let i = 0; i < instanceCount; i += 1) {
      const base = instanceTableOffset + i * instanceRecordStride;
      const templateIndex = dv.getUint32(base, true);
      if (templateIndex >= templateCount) {
        throw new Error(`Instanced shard instance ${i} references missing template ${templateIndex} (have ${templateCount})`);
      }
      const entityId = dv.getUint32(base + 4, true);
      const color: [number, number, number, number] = [
        dv.getFloat32(base + 8, true), dv.getFloat32(base + 12, true),
        dv.getFloat32(base + 16, true), dv.getFloat32(base + 20, true),
      ];
      const transform = new Float32Array(16);
      for (let k = 0; k < 16; k += 1) transform[k] = dv.getFloat32(base + INSTANCE_TRANSFORM_OFFSET + k * 4, true);
      const styleId = carriesStyles ? dv.getUint32(base + INSTANCE_RECORD_FINISH_BYTES, true) : 0;
      const itemId = carriesItemIds ? dv.getUint32(base + INSTANCE_ITEM_ID_OFFSET, true) : 0;
      const metallic = carriesFinishes ? dv.getFloat32(base + INSTANCE_FINISH_OFFSET, true) : NaN;
      const roughness = carriesFinishes ? dv.getFloat32(base + INSTANCE_FINISH_OFFSET + 4, true) : NaN;
      instances[i] = styleId !== 0
        ? {
            templateIndex, entityId, color, transform,
            itemId: itemId !== 0 ? itemId : undefined,
            appearanceStyleId: styleId,
            metallic: Number.isFinite(metallic) ? metallic : undefined,
            roughness: Number.isFinite(roughness) ? roughness : undefined,
          }
        : {
            templateIndex, entityId, color, transform,
            itemId: itemId !== 0 ? itemId : undefined,
            metallic: Number.isFinite(metallic) ? metallic : undefined,
            roughness: Number.isFinite(roughness) ? roughness : undefined,
          };
    }
  }

  const readU32 = (byteOffset: number): number => (u32 ? u32[byteOffset / 4] : view!.getUint32(byteOffset, true));
  let templateKeys: string[] | undefined;
  let trailersEnd = poolsEnd;
  const trailerBytes = 8 + templateCount * 8;
  if (buffer.byteLength >= poolsEnd + trailerBytes
    && readU32(poolsEnd) === INSTANCED_KEY_TRAILER_MAGIC
    && readU32(poolsEnd + 4) === templateCount) {
    templateKeys = new Array<string>(templateCount);
    for (let t = 0; t < templateCount; t += 1) {
      const hi = readU32(poolsEnd + 8 + t * 8), lo = readU32(poolsEnd + 12 + t * 8);
      templateKeys[t] = hi === 0 && lo === 0 ? '' : `${hi}:${lo}`;
    }
    trailersEnd += trailerBytes;
  }
  const ownOrder = buffer.byteLength >= trailersEnd + 8
    && readU32(trailersEnd) === INSTANCED_OWN_ORDER_MAGIC
    && readU32(trailersEnd + 4) === INSTANCED_OWN_ORDER_VERSION;
  const result: DecodedInstancedShard = { templates, instances, carriesItemIds, carriesFinishes };
  if (templateKeys) result.templateKeys = templateKeys;
  if (ownOrder) result.ownOrder = true;
  return result;
}
