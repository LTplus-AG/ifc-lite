/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decodeIfcxPointSource } from '@ifc-lite/pointcloud/ifcx';
import { ATTR, type ComposedNode, type UsdMesh } from './types.js';
import type { MeshData } from './geometry-extractor.js';
import type { PointCloudExtraction } from './pointcloud-extractor.js';
import { getNodeLineage, type TraversalFrame } from './traversal.js';
import { appendSourceTransform, ImportedSourceDocument, retainImportedSource } from './imported-source.js';
import type { TransformStack } from './imported-kernel.js';
import { stageUvs } from './imported-kernel.js';
import { ImportReader, ImportWriter } from './imported-wire.js';
import { sourceGraph, writeNodeSource, resolveImportedColor, validUsdMesh } from './imported-graph-source.js';
import { IFCX_APPEARANCE, IFCX_IMAGE, createIfcxImageDecoder, decodeIfcxAppearance } from './appearance-wire.js';
import type { EvaluatedScene } from './param/evaluator.js';
import { typeNodes } from './param/type-node.js';
import { ifcClassCode } from './definitions.js';

/** Hard ceilings on graph expansion and host<->kernel events to prevent exponential DAG hangs. */
const MAX_IMPORT_VISITS = 500_000;
const MAX_IMPORT_EVENTS = 2_000_000;

function assertBoundedExpansion(
  nodes: readonly ComposedNode[],
  indices: ReadonlyMap<ComposedNode, number>,
  edges?: ReadonlyMap<ComposedNode, ReadonlyMap<string, ComposedNode>>,
): void {
  const count = nodes.length;
  const inDegree = new Uint32Array(count);
  const childrenOf: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < count; i++) {
    const node = nodes[i];
    const children = edges?.get(node) ?? node.children;
    for (const child of children.values()) {
      const idx = indices.get(child);
      if (idx === undefined) continue;
      childrenOf[i].push(idx);
      inDegree[idx]++;
    }
  }
  const origInDegree = inDegree.slice();
  const visits = new Float64Array(count);
  const queue: number[] = [];
  for (let i = 0; i < count; i++) {
    if (inDegree[i] === 0) {
      visits[i] = 1;
      queue.push(i);
    }
  }
  let totalVisits = 0;
  for (let head = 0; head < queue.length; head++) {
    const u = queue[head];
    totalVisits += visits[u];
    if (totalVisits > MAX_IMPORT_VISITS) {
      throw new RangeError(`Imported geometry traversal exceeded event budget (${MAX_IMPORT_VISITS} visits)`);
    }
    for (const v of childrenOf[u]) {
      visits[v] += visits[u];
      if (--inDegree[v] === 0) queue.push(v);
    }
  }
  // If any cycle prevented Kahn's sort from visiting all nodes, bound simple-path expansion iteratively.
  if (queue.length < count) {
    const seenAny = new Uint8Array(count);
    const active = new Uint8Array(count);
    let dfsVisits = 0;
    const walkFrom = (start: number) => {
      const nodeStack: number[] = [start];
      const nextChild: number[] = [0];
      active[start] = 1;
      seenAny[start] = 1;
      dfsVisits++;
      while (nodeStack.length > 0) {
        if (dfsVisits > MAX_IMPORT_VISITS) {
          throw new RangeError(`Imported geometry traversal exceeded event budget (${MAX_IMPORT_VISITS} visits)`);
        }
        const top = nodeStack.length - 1;
        const u = nodeStack[top];
        const ci = nextChild[top];
        const kids = childrenOf[u];
        if (ci >= kids.length) {
          active[u] = 0;
          nodeStack.pop();
          nextChild.pop();
          continue;
        }
        nextChild[top] = ci + 1;
        const v = kids[ci];
        if (active[v]) continue;
        active[v] = 1;
        seenAny[v] = 1;
        dfsVisits++;
        nodeStack.push(v);
        nextChild.push(0);
      }
    };
    for (let i = 0; i < count; i++) {
      if (origInDegree[i] === 0) walkFrom(i);
    }
    for (let i = 0; i < count; i++) {
      if (!seenAny[i]) walkFrom(i);
    }
  }
}

/**
 * The host supplies reached source/asset replies. Rust owns traversal, pass
 * ordering, eligibility, occurrence identity, deduplication, numerical operations
 * and completion. No host geometry walker or precomputed operation list exists.
 */
export function executeImportedGraph(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  mode: 1 | 2 | 3,
  evaluated?: EvaluatedScene,
  invalidBakePaths?: ReadonlySet<string>,
) {
  const { nodes, indices } = sourceGraph(composed, evaluated?.edges);
  const types = typeNodes(composed);
  assertBoundedExpansion(nodes, indices, evaluated?.edges);
  const source = new ImportedSourceDocument();
  const open = new ImportWriter(100).u64(source.store).u64(source.revision).u32(mode).u32(composed.size).u32(nodes.length);
  for (const node of nodes) {
    const children = evaluated?.edges.get(node) ?? node.children;
    open.identityString(node.path).u32(children.size);
    for (const [edge, child] of children) {
      const index = indices.get(child);
      if (index === undefined) throw new Error('Imported geometry: source graph changed during admission');
      open.identityString(edge).u32(index);
    }
  }
  const handle = open.run().u32();
  const meshes: MeshData[] = [];
  const displayOnlyMeshes: MeshData[] = [];
  const pointClouds: PointCloudExtraction[] = [];
  const decodeImage = createIfcxImageDecoder();
  let frame: TraversalFrame | null = null;
  let transforms: TransformStack = [];
  let events = 0;
  try {
    for (;;) {
      if (++events > MAX_IMPORT_EVENTS) {
        throw new RangeError(`Imported geometry traversal exceeded event budget (${MAX_IMPORT_EVENTS})`);
      }
      const event = new ImportWriter(101).u32(handle).run();
      const kind = event.u32();
      if (kind === 0) break;
      const sequence = event.u32();
      const occurrence = event.u64();
      const nodeIndex = event.u32();
      const node = nodes[nodeIndex];
      if (!node) throw new Error('Imported geometry: invalid reached source identity');
      if (kind === 1) {
        ({ frame, transforms } = readFrame(event, nodes));
        const reply = new ImportWriter(102).u32(handle).u32(sequence);
        writeNodeSource(reply, frame, pathToId, types, evaluated?.meshes.has(node));
        reply.run();
        continue;
      }
      const contextIndex = event.u32();
      const contextNode = nodes[contextIndex];
      if (!contextNode || !frame || frame.node !== node) throw new Error('Imported geometry: stale reached occurrence');
      const expressId = pathToId.get(contextNode.path);
      if (expressId === undefined) throw new Error('Imported geometry: context changed during admission');
      const ifcType = ifcClassCode(contextNode);
      const identity = { store: source.store, revision: source.revision, definition: nodeIndex + 1, occurrence };
      if (kind === 2) {
        const transform = event.floats();
        readColor(event); // Rust's resolved numeric opinion; wire identity is JS-authoritative.
        const color = resolveImportedColor(frame);
        const key = [node.path, expressId, transform.length ? transform.join(',') : 'identity', color ? color.join(',') : 'default'].join('|');
        new ImportWriter(103).u32(handle).u32(sequence).identityString(key).run();
      } else if (kind === 3) {
        const reply = new ImportWriter(104).u32(handle).u32(sequence);
        const mesh = evaluated?.meshes.get(node);
        if (mesh) {
          // Feed evaluated buffers into the same Rust placement and normals path.
          reply.triples(mesh.positions).values(mesh.indices).u32(0).u32(0);
        } else {
          const raw = validUsdMesh(node.attributes.get(ATTR.MESH));
          if (!raw) {
            reply.u32(0).u32(0).u32(0).u32(0);
          } else {
            const { definition } = source.admitMesh(frame, transforms, raw, identity);
            // Older sources may omit faceVertexIndices.
            reply.rows(definition.points).values(definition.faceVertexIndices ?? [])
              .u32(definition.faceVertexCounts ? 1 : 0);
            if (definition.faceVertexCounts) reply.values(definition.faceVertexCounts);
            reply.u32(definition.normals ? 1 : 0);
            if (definition.normals) reply.rows(definition.normals);
          }
        }
        reply.run();
      } else if (kind === 4) {
        const points = source.pointDefinitions.get(node.path) ?? decodeIfcxPointSource(node.attributes);
        const reply = new ImportWriter(105).u32(handle).u32(sequence).u32(points ? 1 : 0);
        if (points) {
          source.admitPoints(frame, transforms, points, identity);
          reply.values(points.positions).u32(points.colors ? 1 : 0);
          if (points.colors) reply.values(points.colors);
          reply.f64(points.pointCount).string(points.sourcePrecision).string(points.sourceEncoding);
        }
        reply.run();
      } else if (kind === 5) {
        readColor(event);
        const mesh: MeshData = { expressId, ifcType, positions: event.floats(), normals: event.floats(),
          indices: event.indices(), color: resolveImportedColor(frame) ?? [0.8, 0.8, 0.8, 1] };
        // A classless bake part can own a recorded mesh without having an
        // express ID. Use the reached lineage as well as the product context.
        let invalidStoredBake = false;
        if (invalidBakePaths?.size) {
          const lineage = getNodeLineage(frame);
          const product = lineage.lastIndexOf(contextNode);
          if (invalidBakePaths.has(contextNode.path) || lineage.slice(product + 1).some(part => invalidBakePaths.has(part.path))) {
            invalidStoredBake = true;
          }
        }
        const wire = node.attributes.get(IFCX_APPEARANCE);
        if (wire !== undefined) {
          const evaluatedMesh = evaluated?.meshes.get(node);
          const raw = evaluatedMesh ? undefined : validUsdMesh(node.attributes.get(ATTR.MESH));
          const emittedVertexCount = mesh.positions.length / 3;
          const sourceVertexCount = evaluatedMesh
            ? evaluatedMesh.positions.length / 3
            : raw
              ? raw.points.length
              : emittedVertexCount;
          const appearance = decodeIfcxAppearance(wire, sourceVertexCount);
          const pixels = decodeImage(appearance.image.ref, composed.get(appearance.image.ref)?.attributes.get(IFCX_IMAGE));
          // Without authored normals the kernel renumbers points by first use, even when it splits none.
          const uvs = evaluatedMesh
            ? remapSplitUvs(appearance.uvs, emittedVertexCount, mesh.indices, { sourceIndices: evaluatedMesh.indices })
            : raw && !raw.normals
              ? remapSplitUvs(appearance.uvs, emittedVertexCount, mesh.indices, { raw })
              : appearance.uvs;
          mesh.uvs = stageUvs(uvs);
          mesh.texture = { ...pixels, repeatS: appearance.repeatS, repeatT: appearance.repeatT };
        }
        if (!evaluated?.meshes.has(node)) {
          retainImportedSource(mesh, source); retainImportedSource(mesh.positions, source);
        }
        (invalidStoredBake ? displayOnlyMeshes : meshes).push(mesh);
        new ImportWriter(106).u32(handle).u32(sequence).run();
      } else if (kind === 6) {
        const positions = event.floats();
        const colors = event.u32() ? event.floats() : undefined;
        const cloud: PointCloudExtraction = { expressId, ifcType, positions, colors, pointCount: event.f64(),
          bbox: { min: event.triple(), max: event.triple() } };
        retainImportedSource(cloud, source); retainImportedSource(positions, source);
        pointClouds.push(cloud);
        new ImportWriter(106).u32(handle).u32(sequence).run();
      } else {
        throw new Error(`Imported geometry: invalid operation ${kind}`);
      }
    }
    retainImportedSource(meshes, source); retainImportedSource(pointClouds, source);
    return { meshes, displayOnlyMeshes, pointClouds };
  } finally {
    new ImportWriter(107).u32(handle).run();
  }
}

function readColor(event: ImportReader): [number, number, number, number] | null {
  return event.u32() ? [event.f64(), event.f64(), event.f64(), event.f64()] : null;
}

/** Remap authored per-source-vertex UVs onto crease-split emitted vertices via 1-to-1 triangle order. */
function remapSplitUvs(
  sourceUvs: readonly number[],
  emittedVertexCount: number,
  emittedIndices: Uint32Array,
  source: { raw: UsdMesh } | { sourceIndices: ArrayLike<number> },
): number[] {
  let sourceTriIndices: ArrayLike<number>;
  if ('sourceIndices' in source) {
    sourceTriIndices = source.sourceIndices;
  } else {
    const raw = source.raw;
    const rawIndices = raw.faceVertexIndices ?? [];
    sourceTriIndices = rawIndices;
    if (raw.faceVertexCounts && raw.faceVertexCounts.length > 0) {
      const fanned: number[] = [];
      let offset = 0;
      for (const count of raw.faceVertexCounts) {
        if (!Number.isFinite(count) || count < 0 || count % 1 !== 0) break;
        const available = rawIndices.length - offset;
        const n = count >= available ? available : count;
        for (let i = 1; i < n - 1; i++) {
          fanned.push(rawIndices[offset], rawIndices[offset + i], rawIndices[offset + i + 1]);
        }
        offset += n;
        if (count > available) break;
      }
      sourceTriIndices = fanned;
    }
  }
  const out = new Array<number>(emittedVertexCount * 2).fill(0);
  const len = Math.min(emittedIndices.length, sourceTriIndices.length);
  for (let c = 0; c < len; c++) {
    const dst = emittedIndices[c] * 2;
    const src = sourceTriIndices[c] * 2;
    if (dst + 1 < out.length && src >= 0 && src + 1 < sourceUvs.length) {
      out[dst] = sourceUvs[src];
      out[dst + 1] = sourceUvs[src + 1];
    }
  }
  return out;
}
function readFrame(event: ImportReader, nodes: ComposedNode[]): { frame: TraversalFrame; transforms: TransformStack } {
  let frame: TraversalFrame | null = null;
  let transforms: TransformStack = [];
  const count = event.u32();
  for (let index = 0; index < count; index++) {
    const node = nodes[event.u32()];
    const edgeName = event.optionalIdentityString() ?? null;
    if (!node) throw new Error('Imported geometry: invalid source lineage');
    frame = { node, parent: frame, edgeName, depth: index };
    transforms = appendSourceTransform(node, transforms);
  }
  if (!frame) throw new Error('Imported geometry: empty source lineage');
  return { frame, transforms };
}
