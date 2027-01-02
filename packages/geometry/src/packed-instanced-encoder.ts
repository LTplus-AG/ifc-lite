/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript writer for INSTANCED geometry shards ("IFNS").
 *
 * The local parse gets its shards from the Rust encoder
 * (`rust/geometry/src/instancing/wire.rs`). A producer that already holds
 * shared geometry in JavaScript, such as a server-processed model whose Parquet
 * mesh rows name one shared vertex block, writes the same bytes here, so its
 * occurrences reach the renderer through the same queue, drain and upload as a
 * local parse's.
 *
 * The layout is the one `packed-instanced-decoder.ts` documents. The version
 * and stride rules match the Rust encoder: a base-record shard is v1 (stride
 * word 0), a shard with any item id is v2 (stride 92), and a shard with any
 * authored finish is v3 (stride 100, item id included). An `IFNL` key trailer
 * is appended when any template names a key, and the `IFNO` own-order mark
 * when the caller vouches for it.
 */

import {
  INSTANCED_KEY_TRAILER_MAGIC, INSTANCED_OWN_ORDER_MAGIC, INSTANCED_OWN_ORDER_VERSION, INSTANCED_SHARD_MAGIC,
} from './packed-instanced-decoder.js';

const HEADER_WORDS = 8;
const TEMPLATE_RECORD_BYTES = 48;
const BASE_STRIDE = 88;
const ITEM_ID_STRIDE = 92;
const FINISH_STRIDE = 100;
const STYLE_STRIDE = 104;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** One unique geometry, written once. */
export interface InstancedShardTemplateInput {
  positions: Float32Array;
  normals: Float32Array;
  /** Local to this template's vertices (0-based). */
  indices: Uint32Array;
  /** f64 template origin; world vertex = transform · (origin + position). */
  origin: readonly [number, number, number];
  /** Model-wide template key as two u32 words (hi, lo); `[0, 0]` or absent means unkeyed. */
  key?: readonly [number, number];
}

/** One occurrence of a template. */
export interface InstancedShardInstanceInput {
  templateIndex: number;
  entityId: number;
  color: readonly [number, number, number, number];
  /** Row-major 4×4 in the shard's native IFC Z-up frame (the renderer applies the Y-up swap). */
  transform: ArrayLike<number>;
  itemId?: number;
  appearanceStyleId?: number;
  metallic?: number;
  roughness?: number;
}

/**
 * Encode templates and occurrences into IFNS bytes that `decodeInstancedShard` reads back.
 * `ownOrder` marks every template as listing its triangles in the order of the shape itself
 * (`DecodedInstancedShard.ownOrder`); hand on the flag of a shard that is written again.
 */
export function encodeInstancedShard(
  templates: readonly InstancedShardTemplateInput[],
  instances: readonly InstancedShardInstanceInput[],
  { ownOrder = false }: { ownOrder?: boolean } = {},
): ArrayBuffer {
  const templateCount = templates.length;
  const instanceCount = instances.length;
  let carriesStyle = false;
  let carriesFinish = false;
  let carriesItemId = false;
  for (let i = 0; i < instanceCount; i++) {
    const inst = instances[i];
    if (inst.appearanceStyleId) {
      carriesStyle = true;
      carriesFinish = true;
      carriesItemId = true;
      break;
    }
    if (inst.metallic !== undefined || inst.roughness !== undefined) {
      carriesFinish = true;
      carriesItemId = true;
    } else if (!carriesItemId && inst.itemId !== undefined && inst.itemId !== 0) {
      carriesItemId = true;
    }
  }
  const version = carriesStyle ? 4 : carriesFinish ? 3 : carriesItemId ? 2 : 1;
  const stride = carriesStyle ? STYLE_STRIDE : carriesFinish ? FINISH_STRIDE : carriesItemId ? ITEM_ID_STRIDE : BASE_STRIDE;
  const strideWord = carriesItemId ? stride : 0;

  let positionsLen = 0, normalsLen = 0, indicesLen = 0;
  let keyed = false;
  for (let i = 0; i < templateCount; i++) {
    const t = templates[i];
    positionsLen += t.positions.length;
    normalsLen += t.normals.length;
    indicesLen += t.indices.length;
    if (!keyed && t.key !== undefined && (t.key[0] !== 0 || t.key[1] !== 0)) keyed = true;
  }
  const templateTable = HEADER_WORDS * 4;
  const instanceTable = templateTable + templateCount * TEMPLATE_RECORD_BYTES;
  const data = instanceTable + instanceCount * stride;
  const poolsEnd = data + (positionsLen + normalsLen + indicesLen) * 4;
  const keysEnd = poolsEnd + (keyed ? 8 + templateCount * 8 : 0);
  const total = keysEnd + (ownOrder ? 8 : 0);
  const buffer = new ArrayBuffer(total);

  // Pools are 4-byte aligned (every record above is a multiple of 4), so typed views can write them.
  const positions = new Float32Array(buffer, data, positionsLen);
  const normals = new Float32Array(buffer, data + positionsLen * 4, normalsLen);
  const indices = new Uint32Array(buffer, data + (positionsLen + normalsLen) * 4, indicesLen);

  if (IS_LITTLE_ENDIAN) {
    const u32 = new Uint32Array(buffer, 0, Math.floor(total / 4));
    const f32 = new Float32Array(buffer, 0, Math.floor(total / 4));
    const f64 = new Float64Array(buffer, 0, Math.floor(total / 8));
    u32[0] = INSTANCED_SHARD_MAGIC; u32[1] = version; u32[2] = templateCount; u32[3] = instanceCount;
    u32[4] = positionsLen; u32[5] = normalsLen; u32[6] = indicesLen; u32[7] = strideWord;

    let posOff = 0, nrmOff = 0, idxOff = 0;
    for (let i = 0; i < templateCount; i++) {
      const t = templates[i];
      const tw = HEADER_WORDS + i * 12;
      u32[tw] = posOff; u32[tw + 1] = t.positions.length;
      u32[tw + 2] = nrmOff; u32[tw + 3] = t.normals.length;
      u32[tw + 4] = idxOff; u32[tw + 5] = t.indices.length;
      const dw = templateTable / 8 + i * 6 + 3;
      f64[dw] = t.origin[0]; f64[dw + 1] = t.origin[1]; f64[dw + 2] = t.origin[2];
      positions.set(t.positions, posOff);
      normals.set(t.normals, nrmOff);
      indices.set(t.indices, idxOff);
      posOff += t.positions.length;
      nrmOff += t.normals.length;
      idxOff += t.indices.length;
    }

    const tableWord = instanceTable / 4;
    const strideWords = stride / 4;
    for (let i = 0; i < instanceCount; i++) {
      const inst = instances[i];
      if (!Number.isInteger(inst.templateIndex) || inst.templateIndex < 0 || inst.templateIndex >= templateCount) {
        throw new Error(`Instanced shard: instance ${i} names template ${inst.templateIndex} of ${templateCount}`);
      }
      const tr = inst.transform;
      if (tr.length !== 16) throw new Error(`Instanced shard: instance ${i} transform is not 4×4`);
      const w = tableWord + i * strideWords;
      u32[w] = inst.templateIndex;
      u32[w + 1] = inst.entityId;
      const c = inst.color;
      f32[w + 2] = c[0]; f32[w + 3] = c[1]; f32[w + 4] = c[2]; f32[w + 5] = c[3];
      f32[w + 6] = tr[0]; f32[w + 7] = tr[1]; f32[w + 8] = tr[2]; f32[w + 9] = tr[3];
      f32[w + 10] = tr[4]; f32[w + 11] = tr[5]; f32[w + 12] = tr[6]; f32[w + 13] = tr[7];
      f32[w + 14] = tr[8]; f32[w + 15] = tr[9]; f32[w + 16] = tr[10]; f32[w + 17] = tr[11];
      f32[w + 18] = tr[12]; f32[w + 19] = tr[13]; f32[w + 20] = tr[14]; f32[w + 21] = tr[15];
      if (carriesItemId) u32[w + 22] = inst.itemId ?? 0;
      if (carriesFinish) {
        f32[w + 23] = inst.metallic ?? NaN;
        f32[w + 24] = inst.roughness ?? NaN;
      }
      if (carriesStyle) u32[w + 25] = inst.appearanceStyleId ?? 0;
    }

    if (keyed) {
      const pw = poolsEnd / 4;
      u32[pw] = INSTANCED_KEY_TRAILER_MAGIC;
      u32[pw + 1] = templateCount;
      for (let i = 0; i < templateCount; i++) {
        const key = templates[i].key;
        u32[pw + 2 + i * 2] = key ? key[0] : 0;
        u32[pw + 3 + i * 2] = key ? key[1] : 0;
      }
    }
    if (ownOrder) {
      const kw = keysEnd / 4;
      u32[kw] = INSTANCED_OWN_ORDER_MAGIC;
      u32[kw + 1] = INSTANCED_OWN_ORDER_VERSION;
    }
    return buffer;
  }

  const view = new DataView(buffer);
  const header = [INSTANCED_SHARD_MAGIC, version, templateCount, instanceCount, positionsLen, normalsLen, indicesLen, strideWord];
  for (let i = 0; i < HEADER_WORDS; i++) view.setUint32(i * 4, header[i], true);
  let posOff = 0, nrmOff = 0, idxOff = 0;
  for (let i = 0; i < templateCount; i++) {
    const t = templates[i];
    const base = templateTable + i * TEMPLATE_RECORD_BYTES;
    view.setUint32(base, posOff, true); view.setUint32(base + 4, t.positions.length, true);
    view.setUint32(base + 8, nrmOff, true); view.setUint32(base + 12, t.normals.length, true);
    view.setUint32(base + 16, idxOff, true); view.setUint32(base + 20, t.indices.length, true);
    view.setFloat64(base + 24, t.origin[0], true); view.setFloat64(base + 32, t.origin[1], true); view.setFloat64(base + 40, t.origin[2], true);
    positions.set(t.positions, posOff);
    normals.set(t.normals, nrmOff);
    indices.set(t.indices, idxOff);
    posOff += t.positions.length; nrmOff += t.normals.length; idxOff += t.indices.length;
  }
  for (let i = 0; i < instanceCount; i++) {
    const inst = instances[i];
    if (!Number.isInteger(inst.templateIndex) || inst.templateIndex < 0 || inst.templateIndex >= templateCount) {
      throw new Error(`Instanced shard: instance ${i} names template ${inst.templateIndex} of ${templateCount}`);
    }
    if (inst.transform.length !== 16) throw new Error(`Instanced shard: instance ${i} transform is not 4×4`);
    const base = instanceTable + i * stride;
    view.setUint32(base, inst.templateIndex, true);
    view.setUint32(base + 4, inst.entityId, true);
    for (let k = 0; k < 4; k++) view.setFloat32(base + 8 + k * 4, inst.color[k], true);
    for (let k = 0; k < 16; k++) view.setFloat32(base + 24 + k * 4, inst.transform[k], true);
    if (carriesItemId) view.setUint32(base + BASE_STRIDE, inst.itemId ?? 0, true);
    if (carriesStyle) view.setUint32(base + FINISH_STRIDE, inst.appearanceStyleId ?? 0, true);
    if (carriesFinish) {
      view.setFloat32(base + ITEM_ID_STRIDE, inst.metallic ?? NaN, true);
      view.setFloat32(base + ITEM_ID_STRIDE + 4, inst.roughness ?? NaN, true);
    }
  }
  if (keyed) {
    view.setUint32(poolsEnd, INSTANCED_KEY_TRAILER_MAGIC, true);
    view.setUint32(poolsEnd + 4, templateCount, true);
    for (let i = 0; i < templateCount; i++) {
      view.setUint32(poolsEnd + 8 + i * 8, templates[i].key?.[0] ?? 0, true);
      view.setUint32(poolsEnd + 12 + i * 8, templates[i].key?.[1] ?? 0, true);
    }
  }
  if (ownOrder) {
    view.setUint32(keysEnd, INSTANCED_OWN_ORDER_MAGIC, true);
    view.setUint32(keysEnd + 4, INSTANCED_OWN_ORDER_VERSION, true);
  }
  return buffer;
}
