// SPDX-License-Identifier: MPL-2.0
import { multiply4 } from './copc/copcLodCamera.js';
import { array, isIndex, isObject, refuse, type Json } from './gaussianGltfJson.js';

/** The renderer's uniform placement-scale range (normal float32, as gaussian-placement's decomposeSimilarity). */
const FLOAT32_MIN_NORMAL = 2 ** -126;
const FLOAT32_MAX = 3.4028234663852886e38;

// The node transform of a glTF splat primitive: its one instancing node's global matrix, checked placeable.

function localMatrix(node: Json): number[] {
  const finite = (value: unknown, length: number): value is number[] =>
    Array.isArray(value) && value.length === length && value.every(Number.isFinite);
  // In the node hierarchy null is treated as absent, as for the scene and child lists.
  if (node.matrix != null) {
    // glTF forbids both; like common loaders the matrix wins, but say so.
    if (!finite(node.matrix, 16)) refuse('nodeMatrixMalformed');
    if (node.translation != null || node.rotation != null || node.scale != null) console.warn('[gaussian] glTF node has a matrix and TRS; using the matrix.');
    return [...node.matrix];
  }
  const [tx, ty, tz] = node.translation == null ? [0, 0, 0] : finite(node.translation, 3) ? node.translation : refuse('nodeTranslationMalformed');
  const [x, y, z, w] = node.rotation == null ? [0, 0, 0, 1] : finite(node.rotation, 4) ? node.rotation : refuse('nodeRotationMalformed');
  const [sx, sy, sz] = node.scale == null ? [1, 1, 1] : finite(node.scale, 3) ? node.scale : refuse('nodeScaleMalformed');
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

/** Global transform of the one node of the default scene that instances `mesh`. */
export function instanceTransform(json: Json, mesh: number): number[] {
  if (json.scene != null && !isIndex(json.scene)) refuse('sceneIndexMalformed');
  const scenes = array(json.scenes, 'scenes');
  const at = json.scene ?? 0;
  const scene = scenes[at];
  if (!isObject(scene)) {
    if (at < scenes.length) refuse('sceneMalformed', { index: at });
    if (json.scene != null) refuse('sceneMissing', { index: at });
    refuse('noScene');
  }
  const nodes = array(json.nodes, 'nodes');
  // Entries link to their parent; a transform is composed only for the splat node's ancestor chain, so an
  // unrelated node (a camera, an empty) with an odd transform cannot refuse the capture.
  type Entry = { node: Json; parent?: Entry };
  const found: Entry[] = [];
  // glTF nodes have at most one parent: a node reached twice (including a cycle) is invalid, and
  // refusing it bounds the walk to one visit per node.
  const seen = new Set<number>();
  // An explicit work list, not recursion: a deep chain in a 16 MiB JSON chunk must not overflow the stack.
  // Nodes are marked when queued, so the list never holds more entries than there are distinct nodes.
  const work: Entry[] = [];
  const enqueueAll = (indices: unknown, parent: Entry | undefined, kind: 'scene' | 'children') => {
    const malformedCode = kind === 'scene' ? 'malformedSceneNodes' : 'malformedNodeChildren';
    const missingCode = kind === 'scene' ? 'missingSceneNode' : 'missingChildNode';
    for (const index of array(indices, kind, malformedCode)) {
      const node = isIndex(index) ? nodes[index] : undefined;
      if (!isIndex(index) || !isObject(node)) refuse(missingCode);
      if (seen.has(index)) refuse('nodeVisitedTwice');
      seen.add(index);
      work.push({ node, parent });
    }
  };
  enqueueAll(scene.nodes, undefined, 'scene');
  for (let next = work.pop(); next; next = work.pop()) {
    if (next.node.mesh === mesh) {
      if (isObject(next.node.extensions) && 'EXT_mesh_gpu_instancing' in next.node.extensions) refuse('gpuInstancedNode');
      found.push(next);
    }
    enqueueAll(next.node.children, next, 'children');
  }
  if (found.length !== 1) refuse('instanceCount', { count: found.length });
  // glTF places a skinned mesh by its skeleton, not its node: not a capture placement.
  if (found[0].node.skin != null) refuse('skinnedNode');
  // Animations are ignored: a capture is placed by its static (rest) transform.
  let world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let entry: Entry | undefined = found[0]; entry; entry = entry.parent) world = multiply4(localMatrix(entry.node), world);
  assertSimilarity(world);
  return world;
}

/**
 * The renderer places captures by a similarity only (`decomposeSimilarity` in
 * renderer gaussian-placement.ts, same tolerance and scale range). Checked here so a node it cannot
 * apply is refused before decoding, without loading the renderer's Gaussian module. This checks the
 * node transform alone: the final placement (with any user placement), per-row covariance and anchor
 * range stay the renderer's to refuse, with its own message.
 */
function assertSimilarity(m: readonly number[]): void {
  // Finite locals can still compose to an infinite translation (two 1e308 shifts).
  if (!m.every(Number.isFinite)) refuse('transformNonFinite');
  if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) refuse('transformNotAffine');
  const magnitude = Math.max(...[0, 1, 2, 4, 5, 6, 8, 9, 10].map(i => Math.abs(m[i])));
  if (!(magnitude > 0)) refuse('transformNoLinear');
  const c = [0, 4, 8].map(first => [m[first] / magnitude, m[first + 1] / magnitude, m[first + 2] / magnitude]);
  const dot = (a: number, b: number) => c[a][0] * c[b][0] + c[a][1] * c[b][1] + c[a][2] * c[b][2];
  const unit2 = (dot(0, 0) + dot(1, 1) + dot(2, 2)) / 3;
  if ([[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]].some(([a, b]) => !(Math.abs(dot(a, b) - (a === b ? unit2 : 0)) <= 1e-6 * unit2))) {
    refuse('transformShear');
  }
  const determinant = c[0][0] * (c[1][1] * c[2][2] - c[1][2] * c[2][1]) - c[1][0] * (c[0][1] * c[2][2] - c[0][2] * c[2][1])
    + c[2][0] * (c[0][1] * c[1][2] - c[0][2] * c[1][1]);
  if (determinant < 0) refuse('transformMirrored');
  const scale = magnitude * Math.sqrt(unit2);
  if (!(scale >= FLOAT32_MIN_NORMAL && scale <= FLOAT32_MAX)) refuse('transformScaleRange', { scale: String(scale) });
}
