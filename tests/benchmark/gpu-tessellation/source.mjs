// SPDX-License-Identifier: MPL-2.0

import { getAttributeNamesAcrossSchemas } from '../../../packages/parser/dist/ifc-schema.js';

export const classes = [
  'IfcExtrudedAreaSolid',
  'IfcSweptDiskSolid',
  'IfcRevolvedAreaSolid',
  'IfcSurfaceCurveSweptAreaSolid',
];

export const classByKind = {
  parametric: classes[0],
  arbitrary: classes[0],
  sweptDisk: classes[1],
  revolved: classes[2],
  surfaceSweep: classes[3],
};

const classByType = new Map(classes.map(name => [name.toUpperCase(), name]));
classByType.set('IFCEXTRUDEDAREASOLIDTAPERED', classes[0]);
classByType.set('IFCSWEPTDISKSOLIDPOLYGONAL', classes[1]);
classByType.set('IFCREVOLVEDAREASOLIDTAPERED', classes[2]);

// Representation-only edges for the independent coverage inventory. The WASM
// admission result controls actual routing. This walk also sees solids behind
// booleans and maps, even when the CPU mesh has lost the source solid's ID.
const representationSlots = new Map([
  ['IFCPRODUCTDEFINITIONSHAPE', [2]],
  ['IFCPRODUCTREPRESENTATION', [2]],
  ['IFCSHAPEREPRESENTATION', [3]],
  ['IFCREPRESENTATIONMAP', [1]],
  ['IFCMAPPEDITEM', [0]],
  ['IFCCSGSOLID', [0]],
  ['IFCBOOLEANRESULT', [1, 2]],
  ['IFCBOOLEANCLIPPINGRESULT', [1, 2]],
]);

function inventory(api, bytes, EntityExtractor) {
  const { ids, starts, lengths, typeIndices, typeStrings } =
    api.scanEntityIndexShard(bytes, 0, bytes.length, true);
  if (!typeIndices || !typeStrings) throw new Error('WASM entity scan omitted STEP types');
  const types = typeStrings.map(type => type.toUpperCase());
  const productTypes = types.map(type => getAttributeNamesAcrossSchemas(type)[6] === 'Representation');
  const products = [];
  const records = new Map();
  for (let i = 0; i < ids.length; i++) {
    const typeIndex = typeIndices[i];
    const type = types[typeIndex];
    if (productTypes[typeIndex]) products.push(ids[i]);
    if (productTypes[typeIndex] || classByType.has(type) || representationSlots.has(type)) {
      records.set(ids[i], {
        expressId: ids[i], type, byteOffset: starts[i], byteLength: lengths[i], lineNumber: 0,
      });
    }
  }
  const extractor = new EntityExtractor(bytes);
  const children = new Map();
  const candidates = new Map();
  for (const id of products) {
    const root = records.get(id);
    // IFC product Representation. The root must refer to a product shape, so
    // a type product or another non-product job cannot enter this inventory.
    const shape = extractor.extractAttribute(root, 6);
    const shapeType = records.get(shape)?.type;
    if (shapeType !== 'IFCPRODUCTDEFINITIONSHAPE' && shapeType !== 'IFCPRODUCTREPRESENTATION') continue;
    const pending = [shape];
    const seen = new Set();
    const found = new Set();
    while (pending.length && found.size < classes.length) {
      const next = pending.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      const record = records.get(next);
      if (!record) continue;
      const kind = classByType.get(record.type);
      if (kind) {
        found.add(kind);
        continue;
      }
      if (!children.has(next)) {
        const refs = [];
        for (const slot of representationSlots.get(record.type) ?? []) {
          const value = extractor.extractAttribute(record, slot);
          for (const ref of Array.isArray(value) ? value : [value]) {
            if (typeof ref === 'number' && records.has(ref)) refs.push(ref);
          }
        }
        // A declared Body can supersede a duplicate fallback shape. Use
        // the emitted classes for GPU products, whose selected tier is known.
        if (record.type === 'IFCPRODUCTDEFINITIONSHAPE' || record.type === 'IFCPRODUCTREPRESENTATION') {
          const role = ref => {
            const child = records.get(ref);
            return child.type === 'IFCSHAPEREPRESENTATION'
              ? String(extractor.extractAttribute(child, 1) ?? '').trim().toLowerCase() : '';
          };
          const hasBody = refs.some(ref => role(ref) === 'body');
          children.set(next, refs.filter(ref => !hasBody || role(ref) !== 'body-fallback'));
        } else {
          children.set(next, refs);
        }
      }
      for (const child of children.get(next)) pending.push(child);
    }
    if (found.size) candidates.set(id, found);
  }
  return candidates;
}

export function openModel(IfcAPI, bytes, EntityExtractor) {
  const api = new IfcAPI();
  const close = () => {
    api.clearPrePassCache();
    api.free();
  };
  try {
    api.setSourceBytes(bytes);
    const pre = api.buildPrePassOnce(bytes);
    if (pre.unitRefused) throw new Error('WASM prepass refused the model units');
    if (pre.styleFinishes?.length) api.setStyleFinishes(pre.styleIds, pre.styleFinishes);
    const candidates = inventory(api, bytes, EntityExtractor);
    const args = [
      pre.unitScale, ...pre.rtcOffset, pre.needsShift,
      pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
      pre.planeAngleToRadians, pre.materialElementIds, pre.materialColorCounts, pre.materialColors,
    ];
    const batch = (jobs, gpu, visitMesh) => {
      api.setGpuParametricEnabled(gpu);
      const meshes = api.processGeometryBatchFromSource(jobs, ...args);
      try {
        for (let i = 0; i < meshes.length; i++) {
          const mesh = meshes.takeMesh(i);
          try { visitMesh(mesh); } finally { mesh.free(); }
        }
        return meshes.takeGpuParametric();
      } finally {
        meshes.free();
      }
    };
    return { jobs: pre.jobs, candidates, batch, close };
  } catch (error) {
    close();
    throw error;
  }
}

export function decodeBatch(renderer, blob) {
  if (!blob.length) return { buckets: [], products: new Map() };
  const buckets = renderer.decodeGpuParametricBlob(blob);
  const products = new Map();
  let decoded = 0;
  for (const bucket of buckets) {
    for (const kind of Object.keys(classByKind)) {
      for (const { entityId } of bucket[kind]) {
        const items = products.get(entityId) ?? [];
        items.push(kind);
        products.set(entityId, items);
        decoded++;
      }
    }
  }
  // IFGP v1's declared item count. A partially decoded wire payload is an
  // oracle error, since it could silently remove a failing span or product.
  const declared = new DataView(blob.buffer, blob.byteOffset, blob.byteLength).getUint32(8, true);
  if (decoded !== declared || decoded === 0) {
    throw new Error(`Decoded ${decoded} of ${declared} IFGP descriptors`);
  }
  return { buckets, products };
}

export function selectJobs(jobs, ids) {
  const selected = new Uint32Array(ids.size * 3);
  let cursor = 0;
  for (let i = 0; i < jobs.length; i += 3) {
    if (!ids.has(jobs[i])) continue;
    selected.set(jobs.subarray(i, i + 3), cursor);
    cursor += 3;
  }
  if (cursor !== selected.length) throw new Error('IFGP product has no unique corresponding CPU job');
  return selected;
}
