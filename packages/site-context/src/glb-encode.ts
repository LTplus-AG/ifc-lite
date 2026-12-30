/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `encodeSiteContextGlb`: one self-describing GLB per site-context document (format in `glb-format.ts`). */

import {
  ARRAY_BUFFER,
  AXES_DESCRIPTION,
  CHUNK_BIN,
  CHUNK_JSON,
  ELEMENT_ARRAY_BUFFER,
  EXTRAS_KEY,
  FLOAT,
  GLB_MAGIC,
  LAYER_MATERIALS,
  SITE_CONTEXT_FORMAT_VERSION,
  UNSIGNED_INT,
  type GltfAccessor,
  type GltfContainerJson,
  type GltfNode,
  type SiteContextGlbMeta,
  type SiteContextGlbNodeExtras,
} from './glb-format.js';
import { SiteContextFormatError, validateEncodeFrame } from './glb-frame.js';
import type { SiteContextDocument, SiteContextLayerKind, SiteContextMesh } from './types.js';
import type { SiteContextFeature, SiteContextLayer } from './types.js';
import type { ContextSnapshotFeature, ContextSnapshotLayer } from './snapshot-types.js';

const textEncoder = new TextEncoder();

/** Site frame (east, north, up) → glTF (east, up, −north). Exact. */
function toGltfAxes(src: Float32Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    out[i] = src[i];
    out[i + 1] = src[i + 2];
    out[i + 2] = -src[i + 1];
  }
  return out;
}

/** Site frame → glTF axes with min/max computed in the same pass. Exact. */
function toGltfAxesWithBounds(src: Float32Array): {
  data: Float32Array;
  min: [number, number, number];
  max: [number, number, number];
} {
  const out = new Float32Array(src.length);
  let min0 = Infinity, min1 = Infinity, min2 = Infinity;
  let max0 = -Infinity, max1 = -Infinity, max2 = -Infinity;
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i];
    const y = src[i + 2];
    const z = -src[i + 1];
    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = z;
    if (x < min0) min0 = x;
    if (x > max0) max0 = x;
    if (y < min1) min1 = y;
    if (y > max1) max1 = y;
    if (z < min2) min2 = z;
    if (z > max2) max2 = z;
  }
  return { data: out, min: [min0, min1, min2], max: [max0, max1, max2] };
}

class BinWriter {
  readonly parts: Uint8Array[] = [];
  length = 0;
  readonly views: NonNullable<GltfContainerJson['bufferViews']> = [];
  readonly accessors: GltfAccessor[] = [];

  add(
    data: Float32Array | Uint32Array,
    target: number,
    type: GltfAccessor['type'],
    bounds?: { min: [number, number, number]; max: [number, number, number] },
  ): number {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.views.push({ buffer: 0, byteOffset: this.length, byteLength: bytes.byteLength, target });
    this.parts.push(bytes);
    this.length += bytes.byteLength; // always a multiple of 4
    const width = type === 'VEC3' ? 3 : type === 'VEC2' ? 2 : 1;
    const accessor: GltfAccessor = {
      bufferView: this.views.length - 1,
      componentType: data instanceof Float32Array ? FLOAT : UNSIGNED_INT,
      count: data.length / width,
      type,
    };
    if (bounds) {
      accessor.min = bounds.min;
      accessor.max = bounds.max;
    }
    this.accessors.push(accessor);
    return this.accessors.length - 1;
  }
}

function addMesh(bin: BinWriter, mesh: SiteContextMesh, material: number) {
  const pos = toGltfAxesWithBounds(mesh.positions);
  const attributes: { POSITION: number; NORMAL: number; TEXCOORD_0?: number } = {
    POSITION: bin.add(pos.data, ARRAY_BUFFER, 'VEC3', pos),
    NORMAL: bin.add(toGltfAxes(mesh.normals), ARRAY_BUFFER, 'VEC3'),
  };
  if (mesh.uvs) attributes.TEXCOORD_0 = bin.add(mesh.uvs, ARRAY_BUFFER, 'VEC2');
  const indices = bin.add(mesh.indices, ELEMENT_ARRAY_BUFFER, 'SCALAR');
  const out: NonNullable<GltfContainerJson['meshes']>[number] = { primitives: [{ attributes, indices, material, mode: 4 }] };
  // Parts stay index ranges of the one primitive, so a reader that ignores them still gets the whole mesh.
  if (mesh.parts) out.extras = { [EXTRAS_KEY]: { parts: mesh.parts.map((p) => ({ name: p.name, firstIndex: p.firstIndex, indexCount: p.indexCount })) } };
  return out;
}

export function encodeSiteContextGlb(doc: SiteContextDocument): Uint8Array {
  validateEncodeFrame(doc);
  return encodeContextGlb(doc.origin, doc.layers, {
    formatVersion: SITE_CONTEXT_FORMAT_VERSION,
    crs: doc.crs, verticalCrs: doc.verticalCrs, origin: [...doc.origin],
    ...(doc.originHeight ? { originHeight: { ...doc.originHeight } } : {}),
    axes: AXES_DESCRIPTION,
  });
}

type SerializationFeature = SiteContextFeature & Partial<Pick<ContextSnapshotFeature, 'sourceId' | 'sourceObjectId' | 'parentSourceObjectIds'>>;
type SerializationLayer = Omit<SiteContextLayer, 'features'> & {
  features: SerializationFeature[];
  coverage?: ContextSnapshotLayer['coverage'];
};

/** Geometry/container writer shared by validated v1 and v2 documents. */
export function encodeContextGlb(origin: [number, number, number], layers: SerializationLayer[], metadata: Record<string, unknown>, maxBytes = Infinity): Uint8Array {
  const bin = new BinWriter();
  const nodes: GltfNode[] = [{ name: 'site-context', children: [] }];
  const meshes: NonNullable<GltfContainerJson['meshes']> = [];
  const materials: unknown[] = [];
  const materialIndex = new Map<SiteContextLayerKind, number>();
  const layerMetadata: Array<SiteContextGlbMeta['layers'][number] & { coverage?: ContextSnapshotLayer['coverage'] }> = [];
  const meta = { ...metadata, layers: layerMetadata };
  const [e0, n0, h0] = origin;
  for (const layer of layers) {
    const layerNode = nodes.length;
    const group: GltfNode = { name: layer.kind, children: [] };
    nodes.push(group);
    nodes[0].children!.push(layerNode);
    layerMetadata.push({
      kind: layer.kind,
      attribution: layer.attribution,
      issues: layer.issues,
      complete: layer.complete,
      node: layerNode,
      ...(layer.provenance ? { provenance: layer.provenance } : {}),
      ...(metadata.formatVersion === 2 ? { coverage: layer.coverage } : {}),
    });
    for (const f of layer.features) {
      const extras: SiteContextGlbNodeExtras & Partial<Pick<ContextSnapshotFeature, 'sourceId' | 'sourceObjectId' | 'parentSourceObjectIds'>> = {
        id: f.id,
        ifcType: f.ifcType,
        name: f.name,
        origin: [...f.origin],
        attributes: f.attributes,
        provenance: f.provenance,
        ...(f.subject ? { subject: true as const } : {}),
        ...(metadata.formatVersion === 2 ? { sourceId: f.sourceId, sourceObjectId: f.sourceObjectId, ...(f.parentSourceObjectIds ? { parentSourceObjectIds: f.parentSourceObjectIds } : {}) } : {}),
      };
      const node: GltfNode = {
        name: f.name,
        translation: [f.origin[0] - e0, f.origin[2] - h0, -(f.origin[1] - n0)],
        extras: { [EXTRAS_KEY]: extras },
      };
      if (f.mesh && f.mesh.indices.length > 0) {
        let material = materialIndex.get(layer.kind);
        if (material === undefined) {
          const m = LAYER_MATERIALS[layer.kind];
          material = materials.length;
          materials.push({
            name: m.name,
            doubleSided: m.doubleSided,
            pbrMetallicRoughness: { baseColorFactor: m.color, metallicFactor: 0, roughnessFactor: 1 },
          });
          materialIndex.set(layer.kind, material);
        }
        node.mesh = meshes.length;
        meshes.push({ name: f.id, ...addMesh(bin, f.mesh, material) });
      }
      group.children!.push(nodes.length);
      nodes.push(node);
    }
  }
  const json: GltfContainerJson = {
    asset: { version: '2.0', generator: 'ifc-lite site-context', extras: { [EXTRAS_KEY]: meta } },
    scene: 0,
    scenes: [{ name: 'site context', nodes: [0] }],
    nodes,
    meshes,
    materials,
    accessors: bin.accessors,
    bufferViews: bin.views,
    buffers: [{ byteLength: bin.length }],
  };
  if (bin.length === 0) {
    delete json.bufferViews;
    delete json.buffers;
    delete json.accessors;
  }
  // glTF 2.0 requires at least one item wherever these arrays are present: an empty layer
  // (a failed terrain read, no parcel) leaves its group node without children (#10480 review).
  if (json.meshes?.length === 0) delete json.meshes;
  if (json.materials?.length === 0) delete json.materials;
  for (const node of json.nodes ?? []) if (node.children?.length === 0) delete node.children;
  const jsonRaw = textEncoder.encode(JSON.stringify(json));
  const jsonPaddedLen = Math.ceil(jsonRaw.byteLength / 4) * 4;
  const binPaddedLen = bin.length > 0 ? Math.ceil(bin.length / 4) * 4 : 0;
  const total = 12 + 8 + jsonPaddedLen + (binPaddedLen > 0 ? 8 + binPaddedLen : 0);
  if (total > maxBytes) throw new SiteContextFormatError('snapshot exceeds the encoded byte limit');
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, GLB_MAGIC, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonPaddedLen, true);
  dv.setUint32(16, CHUNK_JSON, true);
  out.set(jsonRaw, 20);
  for (let i = jsonRaw.byteLength; i < jsonPaddedLen; i++) out[20 + i] = 0x20;
  if (binPaddedLen > 0) {
    const at = 20 + jsonPaddedLen;
    dv.setUint32(at, binPaddedLen, true);
    dv.setUint32(at + 4, CHUNK_BIN, true);
    let offset = at + 8;
    for (let i = 0; i < bin.parts.length; i++) {
      const part = bin.parts[i];
      out.set(part, offset);
      offset += part.byteLength;
    }
  }
  return out;
}
