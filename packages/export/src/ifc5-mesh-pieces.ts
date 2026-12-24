/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The geometry of one element that is drawn in several pieces (#14901).
 *
 * IFCX gives a mesh one colour and one opacity. An element in one colour stays one mesh on its own
 * node. An element in several colours gets one child mesh node per colour, and a textured one keeps
 * a node per piece, because each piece has its own UVs and image.
 *
 * Pieces arrive in another order when a model is reopened from a stored copy, so they are sorted by
 * what is written of them, and by nothing else. Two pieces that compare equal write the same data,
 * and then their order cannot show. Item ids are left out on purpose: they are not in the file, an
 * instanced or merged piece may have none, and a federated model shifts them on one path only.
 */

import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { IfcxPixels } from '@ifc-lite/ifcx';
import type { Ifc5AppearanceWriter } from './ifc5-appearance.js';
import { convertIfc5MeshesToUsd } from './ifc5-mesh-geometry.js';
import type { IfcxNodeOutput } from './ifc5-types.js';

type Rgba = MeshData['color'];

/** The pieces of one colour, merged into one mesh. */
interface Ifc5ColourGroup { color: Rgba; meshes: MeshData[] }

function compareArrays(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/** Opaque first, then by red, green and blue. In single precision, which is what a stored copy keeps. */
function compareColours(a: Rgba, b: Rgba): number {
  for (const channel of [3, 0, 1, 2]) {
    const x = Math.fround(a[channel]), y = Math.fround(b[channel]);
    if (x !== y) return channel === 3 ? y - x : x - y;
  }
  return 0;
}

/** Compares the points as written (origin + position). Different pieces nearly always differ in the first few numbers. */
function comparePoints(a: MeshData, b: MeshData): number {
  const p = a.positions, q = b.positions;
  if (p.length !== q.length) return p.length - q.length;
  for (let i = 0; i < p.length; i++) {
    const x = p[i] + (a.origin?.[i % 3] ?? 0), y = q[i] + (b.origin?.[i % 3] ?? 0);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** The image file kept beside the pixels. It is written too, so equal pixels from two files are two images. */
function imageFile(mesh: MeshData): ArrayLike<number> {
  return (mesh.texture as IfcxPixels | undefined)?.original?.bytes ?? [];
}

/** Everything a textured node carries beyond its mesh and colour. */
function compareTextures(a: MeshData, b: MeshData): number {
  const s = a.texture ?? a.textureRef, t = b.texture ?? b.textureRef;
  if (!s || !t) return Number(Boolean(s)) - Number(Boolean(t));
  const urlA = a.textureRef?.url ?? '', urlB = b.textureRef?.url ?? '';
  if (urlA !== urlB) return urlA < urlB ? -1 : 1;
  return Number(s.repeatS) - Number(t.repeatS) || Number(s.repeatT) - Number(t.repeatT)
    || compareArrays(a.uvs ?? [], b.uvs ?? [])
    || (a.texture?.width ?? 0) - (b.texture?.width ?? 0)
    || (a.texture?.rgba === b.texture?.rgba ? 0 : compareArrays(a.texture?.rgba ?? [], b.texture?.rgba ?? []))
    || compareArrays(imageFile(a), imageFile(b));
}

function comparePieces(a: MeshData, b: MeshData): number {
  return compareColours(a.color, b.color) || a.indices.length - b.indices.length || comparePoints(a, b)
    || compareArrays(a.indices, b.indices) || compareTextures(a, b) || compareArrays(a.color, b.color);
}

/** One colour for a group: as it came when all pieces agree, else the single precision value they share. */
function groupColour(meshes: readonly MeshData[]): Rgba {
  const [first] = meshes;
  if (meshes.every((mesh) => compareArrays(mesh.color, first.color) === 0)) return first.color;
  const [r, g, b, a] = first.color;
  return [Math.fround(r), Math.fround(g), Math.fround(b), Math.fround(a)];
}

/** Sorted pieces, split where the colour changes. */
function colourGroups(sorted: MeshData[]): Ifc5ColourGroup[] {
  const groups: MeshData[][] = [];
  for (const mesh of sorted) {
    const last = groups.at(-1);
    if (last && compareColours(last[0].color, mesh.color) === 0) last.push(mesh);
    else groups.push([mesh]);
  }
  return groups.map((meshes) => ({ color: groupColour(meshes), meshes }));
}

/**
 * Write an element's pieces: onto its own node (`owner`, `attributes`) when they have one colour, else
 * as child nodes added to `nodes`. `opacity` is left out at 1 on the element, and always stated on a child.
 * Returns the number of meshes written.
 */
export function writeIfc5Geometry(
  nodes: IfcxNodeOutput[], owner: IfcxNodeOutput, attributes: Record<string, unknown>, meshes: MeshData[] | undefined,
  appearance: Ifc5AppearanceWriter, coordinateInfo?: GeometryResult['coordinateInfo'],
): number {
  if (!meshes?.length) return 0;
  const convert = (pieces: MeshData[]) => convertIfc5MeshesToUsd(pieces, coordinateInfo);
  const sorted = meshes.length > 1 ? [...meshes].sort(comparePieces) : meshes;
  let parts: IfcxNodeOutput[];
  if (sorted.some((mesh) => mesh.texture || mesh.textureRef)) {
    parts = appearance.fragments(owner, sorted, (mesh) => convert([mesh]));
  } else {
    const groups = colourGroups(sorted);
    if (groups.length === 1) {
      const [r, g, b, a] = groups[0].color;
      attributes['usd::usdgeom::mesh'] = convert(sorted);
      attributes['bsi::ifc::presentation::diffuseColor'] = [r, g, b];
      if (a < 1.0) attributes['bsi::ifc::presentation::opacity'] = a;
      return 1;
    }
    parts = groups.map((group, index) => appearance.part(owner, index, group.color, convert(group.meshes)));
  }
  for (const part of parts) nodes.push(part);
  return parts.length;
}
