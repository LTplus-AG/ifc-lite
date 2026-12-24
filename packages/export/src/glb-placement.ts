/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Column-major 4x4, as glTF writes it. */
type Mat4 = readonly number[];

export interface PlacedNode {
  children?: unknown;
  matrix?: unknown;
  translation?: unknown;
  rotation?: unknown;
  scale?: unknown;
}

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function numbers(value: unknown, length: number, absent: Mat4): Mat4 {
  if (value === undefined) return absent;
  if (!Array.isArray(value) || value.length !== length || !value.every(Number.isFinite)) {
    throw new Error('GLB node has an invalid transform');
  }
  return value as number[];
}

function local(node: PlacedNode): Mat4 {
  if (node.matrix !== undefined) return numbers(node.matrix, 16, IDENTITY);
  const [tx, ty, tz] = numbers(node.translation, 3, [0, 0, 0]);
  const [x, y, z, w] = numbers(node.rotation, 4, [0, 0, 0, 1]);
  const [sx, sy, sz] = numbers(node.scale, 3, [1, 1, 1]);
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

/** Every node's transform down from its root, by node index. */
export function worldMatrices(nodes: readonly PlacedNode[]): Mat4[] {
  const children = (i: number): number[] => {
    const list = nodes[i]?.children;
    return Array.isArray(list) ? list.filter((c) => Number.isInteger(c) && c >= 0 && c < nodes.length) : [];
  };
  const isChild = new Set<number>(nodes.flatMap((_, i) => children(i)));
  const world: Mat4[] = new Array(nodes.length);
  // Roots first; a node only a cycle reaches is then its own root.
  const starts = [...nodes.keys()].sort((a, b) => Number(isChild.has(a)) - Number(isChild.has(b)));
  for (const start of starts) {
    const open: Array<[number, Mat4]> = [[start, IDENTITY]];
    for (let next = open.pop(); next; next = open.pop()) {
      const [i, parent] = next;
      if (world[i]) continue;
      world[i] = multiply(parent, local(nodes[i] ?? {}));
      for (const child of children(i)) open.push([child, world[i]]);
    }
  }
  return world;
}

/**
 * Turn and scale a mesh by `m`; its translation is returned as the origin, in
 * full precision, not added to the 32-bit positions.
 */
export function placeMesh(
  m: Mat4,
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
): [number, number, number] | undefined {
  const [a, d, g, , b, e, h, , c, f, i] = m;
  if (a !== 1 || e !== 1 || i !== 1 || b || c || d || f || g || h) {
    // Normals turn by the cofactors: the inverse transpose without the division.
    const n = [e * i - f * h, f * g - d * i, d * h - e * g, c * h - b * i, a * i - c * g, b * g - a * h, b * f - c * e, c * d - a * f, a * e - b * d];
    const side = a * n[0] + b * n[1] + c * n[2] < 0 ? -1 : 1;
    for (let v = 0; v + 2 < positions.length; v += 3) {
      const [x, y, z] = [positions[v], positions[v + 1], positions[v + 2]];
      positions[v] = a * x + b * y + c * z;
      positions[v + 1] = d * x + e * y + f * z;
      positions[v + 2] = g * x + h * y + i * z;
    }
    for (let v = 0; v + 2 < normals.length; v += 3) {
      const [x, y, z] = [normals[v], normals[v + 1], normals[v + 2]];
      const nx = side * (n[0] * x + n[3] * y + n[6] * z);
      const ny = side * (n[1] * x + n[4] * y + n[7] * z);
      const nz = side * (n[2] * x + n[5] * y + n[8] * z);
      const length = Math.hypot(nx, ny, nz) || 1;
      normals[v] = nx / length;
      normals[v + 1] = ny / length;
      normals[v + 2] = nz / length;
    }
    // A mirror turns the triangles over; glTF readers wind them back.
    if (side < 0) {
      for (let t = 0; t + 2 < indices.length; t += 3) {
        [indices[t + 1], indices[t + 2]] = [indices[t + 2], indices[t + 1]];
      }
    }
  }
  return m[12] || m[13] || m[14] ? [m[12], m[13], m[14]] : undefined;
}
