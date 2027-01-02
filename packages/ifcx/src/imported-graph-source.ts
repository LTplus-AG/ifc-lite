/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { ATTR, type ComposedNode, type UsdMesh, type UsdTransform } from './types.js';
import { POINTCLOUD_ATTR_KEYS } from '@ifc-lite/pointcloud/ifcx';
import { getNodeLineage, type TraversalFrame } from './traversal.js';
import { ImportWriter } from './imported-wire.js';
import { isOccurrenceOf } from './param/type-node.js';

function isFiniteF32(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(Math.fround(value));
}

function isFiniteTriple(value: unknown): value is [number, number, number] {
  return Array.isArray(value)
    && value.length === 3
    && isFiniteF32(value[0])
    && isFiniteF32(value[1])
    && isFiniteF32(value[2]);
}

function isFiniteTripleRows(value: unknown): value is number[][] {
  return Array.isArray(value) && value.every(isFiniteTriple);
}

function isNonNegativeIntArray(value: unknown): value is number[] {
  return Array.isArray(value)
    && value.every((item) => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0);
}

function isUsdMeshCore(value: unknown): value is Omit<UsdMesh, 'normals'> & { normals?: unknown } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  if (!isFiniteTripleRows(raw.points)) return false;
  if (raw.faceVertexIndices !== undefined && !isNonNegativeIntArray(raw.faceVertexIndices)) return false;
  if (raw.faceVertexCounts !== undefined && !isNonNegativeIntArray(raw.faceVertexCounts)) return false;
  return true;
}

/** Validate `usd::usdgeom::mesh` structure before advertising or serializing it.
 * Invalid `normals` are discarded so the geometry kernel can recompute finite normals. */
export function validUsdMesh(value: unknown): UsdMesh | undefined {
  if (!isUsdMeshCore(value)) return undefined;
  if (value.normals === undefined) return value as UsdMesh;
  if (isFiniteTripleRows(value.normals) && value.normals.length > 0) {
    return value as UsdMesh;
  }
  return {
    points: value.points,
    faceVertexIndices: value.faceVertexIndices,
    ...(value.faceVertexCounts !== undefined ? { faceVertexCounts: value.faceVertexCounts } : {}),
  };
}

function validDiffuseColor(value: unknown): readonly [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined;
  const [r, g, b] = value;
  return typeof r === 'number' && Number.isFinite(r)
    && typeof g === 'number' && Number.isFinite(g)
    && typeof b === 'number' && Number.isFinite(b)
    ? [r, g, b]
    : undefined;
}

function validOpacity(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 1;
}

/** Snapshot ordered source edges. This enumerates source, never geometry work. */
export function sourceGraph(
  composed: Map<string, ComposedNode>,
  edges?: ReadonlyMap<ComposedNode, ReadonlyMap<string, ComposedNode>>,
) {
  const nodes = [...composed.values()];
  const indices = new Map(nodes.map((node, index) => [node, index]));
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    for (const child of (edges?.get(node) ?? node.children).values()) {
      if (!indices.has(child)) { indices.set(child, nodes.length); nodes.push(child); }
    }
  }
  return { nodes, indices };
}

/**
 * Rust leaves out a node whose STEP instance is a type, with everything below it. The parts of an
 * IFCX type node state the same fact in that form.
 */
const TYPE_INSTANCE = '=IfcType(';

/** Only called when Rust requests this reached node's original attributes. */
export function writeNodeSource(
  writer: ImportWriter, { node, parent }: TraversalFrame, pathToId: Map<string, number>,
  types: ReadonlyMap<string, unknown>, hasEvaluatedMesh = false, invalidMeshes?: Set<string>,
): void {
  // A type node shows no geometry of its own, and no part below it is drawn at the type. The one
  // thing a type can list that is placed is an occurrence of it.
  const isType = types.has(node.path);
  const isTypePart = parent !== null && types.has(parent.node.path) && !isOccurrenceOf(node, parent.node.path);
  const customData = node.attributes.get('customdata') as { originalStepInstance?: unknown } | undefined;
  const original = isTypePart ? TYPE_INSTANCE : customData?.originalStepInstance;
  const visibility = (node.attributes.get(ATTR.VISIBILITY) as { visibility?: unknown } | undefined)?.visibility;
  const diffuse = validDiffuseColor(node.attributes.get(ATTR.DIFFUSE_COLOR));
  const opacity = validOpacity(node.attributes.get(ATTR.OPACITY));
  const matrix = (node.attributes.get(ATTR.TRANSFORM) as UsdTransform | undefined)?.transform;
  writer.u32(isTypePart || pathToId.get(node.path) !== undefined ? 1 : 0)
    .optionalString(typeof original === 'string' ? original : undefined)
    .optionalString(typeof visibility === 'string' ? visibility : undefined).u32(diffuse ? 1 : 0);
  if (diffuse) writer.values([diffuse[0], diffuse[1], diffuse[2]]);
  writer.f64(opacity).u32(matrix ? 1 : 0);
  if (matrix) writer.matrix(matrix);
  const mesh = node.attributes.get(ATTR.MESH);
  const hasMesh = !isType && (hasEvaluatedMesh || isUsdMeshCore(mesh));
  if (!isType && !hasMesh && mesh !== undefined) invalidMeshes?.add(node.path);
  writer.u32(hasMesh ? 1 : 0);
  writer.u32(!isType && [...POINTCLOUD_ATTR_KEYS].some(key => node.attributes.has(key)) ? 1 : 0);
}

/** Existing format presentation authority; Rust chooses when it is reached. */
export function resolveImportedColor(frame: TraversalFrame): [number, number, number, number] | null {
  const lineage = getNodeLineage(frame);
  for (let i = lineage.length - 1; i >= 0; i--) {
    const diffuse = validDiffuseColor(lineage[i].attributes.get(ATTR.DIFFUSE_COLOR));
    if (diffuse) {
      const opacity = validOpacity(lineage[i].attributes.get(ATTR.OPACITY));
      return [diffuse[0], diffuse[1], diffuse[2], opacity];
    }
  }
  return null;
}
