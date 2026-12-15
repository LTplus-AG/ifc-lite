/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Canonical bytes and the node-hash-v0 Merkle DAG of a merge-model state
 * (`merge-model.ts`): the convergence oracle and the root hash commutation
 * certificates carry.
 */

import { assertUniqueComponentKeys, encodePropertySet } from './composite-encoding.js';
import { ProvenanceDag, type AnyNodeSpec } from './dag-engine.js';
import { assertGeometryMeshDomain, bytesToHex } from './node-hash.js';
import type {
  ElementPayload,
  GeometryMeshPayload,
  LayerPayload,
  PropertySetPayload,
  RelationshipPayload,
} from './node-hash.js';
import type { EntityState, ModelState } from './merge-model.js';

/* ------------------------------------------------------------------ */
/* Canonical bytes ("the deterministic kernel model")                    */
/* ------------------------------------------------------------------ */

/** Keep the sign of -0: the `geometry-mesh` hash encodes raw float bits, so
 *  -0 and 0 are different meshes there, while `JSON.stringify` writes both as
 *  `0`. */
function signedNumbers(values: ArrayLike<number>): (number | string)[] {
  return Array.from(values, (v) => (Object.is(v, -0) ? '-0' : v));
}

/** A mesh after the same domain check its `geometry-mesh` hash runs. Values
 *  stay f64 on purpose: the hash narrows to f32, but an oracle that did too
 *  would call replicas with different f64 geometry converged. */
function canonicalMesh(payload: GeometryMeshPayload): unknown {
  assertGeometryMeshDomain(payload);
  return {
    expressId: payload.expressId,
    geometryClass: payload.geometryClass,
    positions: signedNumbers(payload.positions),
    normals: signedNumbers(payload.normals),
    indices: Array.from(payload.indices as ArrayLike<number>),
    origin: signedNumbers(payload.origin),
  };
}

/** The element hash's component keys, shared so the oracle checks the same ones. */
const meshComponentKey = (meshId: string) => `geometry-mesh:${meshId}`;
const psetComponentKey = (psetId: string) => `pset:${psetId}`;

/** A pset as the hex of the exact bytes its node hash covers, so the oracle
 *  inherits that encoding's rules instead of restating them: NFC names sorted
 *  by their normalized bytes, duplicate names rejected, -0 folded to 0, and
 *  null / NaN / ±Infinity kept distinct. */
function canonicalPset(payload: PropertySetPayload): string {
  return bytesToHex(encodePropertySet(payload));
}

/**
 * Canonical serialization of the whole state: storeys and entities sorted,
 * psets/meshes sorted by node id, each pset in its node-hash encoding.
 * Insertion order never leaks into the output, so two replicas that hold the
 * same logical state produce byte-identical output regardless of the order
 * edits arrived in -- this string (UTF-8) IS the "model bytes" the
 * merge-soundness contract quantifies over in this prototype. Pset contents,
 * storey order and meshes use the same canonical form as
 * {@link hashModelState}, so the two agree on convergence there (#13756).
 */
export function canonicalStateBytes(state: ModelState): string {
  const entityIds = [...state.entities.keys()].sort();
  const entities = entityIds.map((id) => {
    const entity = state.entities.get(id) as EntityState;
    const psetIds = [...entity.psets.keys()].sort();
    const meshIds = [...entity.meshes.keys()].sort();
    assertUniqueComponentKeys([...meshIds.map(meshComponentKey), ...psetIds.map(psetComponentKey)]);
    return {
      id,
      // NFC, as the element hash encodes them.
      key: entity.key.normalize('NFC'),
      ifcType: entity.ifcType.normalize('NFC'),
      storeyId: entity.storeyId,
      // Hosting is part of the logical state (an opening cut into a different
      // wall is a different model), so the convergence oracle sees it.
      hostId: entity.hostId ?? null,
      psets: psetIds.map((pid) => ({ id: pid, pset: canonicalPset(entity.psets.get(pid) as PropertySetPayload) })),
      meshes: meshIds.map((mid) => ({ id: mid, ...(canonicalMesh(entity.meshes.get(mid) as GeometryMeshPayload) as object) })),
    };
  });
  return JSON.stringify({ storeys: [...state.storeyIds].sort(), entities });
}

/* ------------------------------------------------------------------ */
/* DAG construction and Merkle root                                      */
/* ------------------------------------------------------------------ */

function storeyNodeId(storeyId: string): string {
  return `storey-rel:${storeyId}`;
}

export const MERGE_MODEL_ROOT_NODE_ID = 'root';

/**
 * Build the (unhashed) node-hash-v0 DAG for a state: mesh/pset leaves ->
 * element nodes -> one `relationship` node per storey -> one root `layer`
 * node. Same shape and kinds as g1/g2 and the fixed test fixture, so
 * footprint.ts's container-kind crux rule applies unchanged. Call
 * `await dag.build()` to hash it; structure-only uses (footprints) don't
 * need to.
 */
export function buildStateDag(state: ModelState): ProvenanceDag {
  const dag = new ProvenanceDag();
  const specs: AnyNodeSpec[] = [];
  const elementsByStorey = new Map<string, string[]>();
  for (const storeyId of state.storeyIds) elementsByStorey.set(storeyId, []);

  const entityIds = [...state.entities.keys()].sort();
  for (const entityId of entityIds) {
    const entity = state.entities.get(entityId) as EntityState;
    const byStorey = elementsByStorey.get(entity.storeyId);
    if (!byStorey) {
      throw new Error(`@ifc-lite/provenance: buildStateDag: entity "${entityId}" references unknown storey "${entity.storeyId}"`);
    }
    byStorey.push(entityId);

    const psetIds = [...entity.psets.keys()].sort();
    const meshIds = [...entity.meshes.keys()].sort();
    for (const pid of psetIds) {
      specs.push({ id: pid, kind: 'property-set', payload: entity.psets.get(pid) as PropertySetPayload });
    }
    for (const mid of meshIds) {
      specs.push({ id: mid, kind: 'geometry-mesh', payload: entity.meshes.get(mid) as GeometryMeshPayload });
    }
    const children = [...meshIds, ...psetIds];
    specs.push({
      id: entityId,
      kind: 'element',
      children,
      buildPayload: (h): ElementPayload => ({
        key: entity.key,
        ifcType: entity.ifcType,
        components: [
          ...meshIds.map((mid) => ({ componentKey: meshComponentKey(mid), hash: h.get(mid) as string })),
          ...psetIds.map((pid) => ({ componentKey: psetComponentKey(pid), hash: h.get(pid) as string })),
        ],
      }),
    });
  }

  for (const storeyId of state.storeyIds) {
    const elementIds = elementsByStorey.get(storeyId) as string[];
    specs.push({
      id: storeyNodeId(storeyId),
      kind: 'relationship',
      children: elementIds,
      buildPayload: (h): RelationshipPayload => ({
        relType: 'IfcRelContainedInSpatialStructure',
        roles: [{ roleName: 'RelatedElements', refs: elementIds.map((id) => h.get(id) as string) }],
      }),
    });
  }

  const storeyNodeIds = state.storeyIds.map(storeyNodeId);
  specs.push({
    id: MERGE_MODEL_ROOT_NODE_ID,
    kind: 'layer',
    children: storeyNodeIds,
    buildPayload: (h): LayerPayload => ({
      layerId: 'blake3:merge-model-v0-root',
      childHashes: storeyNodeIds.map((id) => h.get(id) as string),
    }),
  });

  for (const spec of specs) dag.addNode(spec);
  return dag;
}

/** node-hash-v0 Merkle root of the state -- the commitment commutation
 *  certificates carry. Deterministic: same logical state, same root hash
 *  (child sets are sorted both here and inside the composite encodings). */
export async function hashModelState(state: ModelState): Promise<string> {
  const dag = buildStateDag(state);
  await dag.build();
  return dag.getHash(MERGE_MODEL_ROOT_NODE_ID) as string;
}
