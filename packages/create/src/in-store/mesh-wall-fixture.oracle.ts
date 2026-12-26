/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFile } from 'node:fs/promises';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';

type P2 = [number, number];
type P3 = [number, number, number];

function cross2(a: P2, b: P2, c: P2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointInTri(p: P2, a: P2, b: P2, c: P2): boolean {
  const c1 = cross2(a, b, p), c2 = cross2(b, c, p), c3 = cross2(c, a, p);
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
}

/** Simple ear-clipping triangulation of a CCW simple 2D polygon; returns 0-based triangle index triples. */
function triangulateCCW(ring: readonly P2[]): Array<[number, number, number]> {
  const remaining = ring.map((_, i) => i);
  const tris: Array<[number, number, number]> = [];
  let guard = 0;
  while (remaining.length > 3 && ++guard < 10_000) {
    let clipped = false;
    for (let i = 0; i < remaining.length; i++) {
      const prev = remaining[(i + remaining.length - 1) % remaining.length];
      const curr = remaining[i];
      const next = remaining[(i + 1) % remaining.length];
      if (cross2(ring[prev], ring[curr], ring[next]) <= 1e-9) continue;
      const hasInside = remaining.some((k) => k !== prev && k !== curr && k !== next
        && pointInTri(ring[k], ring[prev], ring[curr], ring[next]));
      if (hasInside) continue;
      tris.push([prev, curr, next]);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) throw new Error('test helper: failed to triangulate ring');
  }
  if (remaining.length === 3) tris.push([remaining[0], remaining[1], remaining[2]]);
  return tris;
}

interface MeshData {
  coords: P3[];
  faces: number[][]; // 1-based into coords (before optional pnIndex remapping)
  closed?: boolean | null;
  pnIndex?: number[]; // 1-based into coords
  extraCoords?: P3[]; // prepended/appended into CoordList when pnIndex subsets it
  voidsByFace?: Map<number, number[][]>; // 1-based inner loops for IfcIndexedPolygonalFaceWithVoids
  normalIndex?: Array<[number, number, number]>; // IFC4 2013 nested NormalIndex in attr 4
}

/** Build a closed vertical prism mesh (triangles or polygons) from a CCW ring. */
export function prismMesh(ring: readonly P2[], zBot: number, zTop: number, kind: 'tri' | 'poly', opts?: {
  topCenter?: P3;
  scale?: number;
  inward?: boolean;
  hardEdges?: boolean;
  midRingZ?: number;
}): MeshData {
  const k = opts?.scale ?? 1;
  const n = ring.length;
  const coords: P3[] = [];
  for (const [x, y] of ring) coords.push([x * k, y * k, zBot * k]);
  for (const [x, y] of ring) coords.push([x * k, y * k, zTop * k]);
  const midStart = opts?.midRingZ !== undefined ? coords.length : -1;
  if (opts?.midRingZ !== undefined) {
    for (const [x, y] of ring) coords.push([x * k, y * k, opts.midRingZ * k]);
  }
  const faces: number[][] = [];
  if (opts?.topCenter) {
    const cIdx = coords.length + 1;
    coords.push([opts.topCenter[0] * k, opts.topCenter[1] * k, opts.topCenter[2] * k]);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      faces.push([n + i + 1, n + j + 1, cIdx]);
    }
    if (kind === 'tri') {
      for (const [a, b, c] of triangulateCCW(ring)) faces.push([a + 1, c + 1, b + 1]);
    } else {
      faces.push(Array.from({ length: n }, (_, i) => n - i));
    }
  } else if (kind === 'tri') {
    const tris = triangulateCCW(ring);
    for (const [a, b, c] of tris) faces.push([n + a + 1, n + b + 1, n + c + 1]);
    for (const [a, b, c] of tris) faces.push([a + 1, c + 1, b + 1]);
  } else {
    faces.push(Array.from({ length: n }, (_, i) => n + i + 1));
    faces.push(Array.from({ length: n }, (_, i) => n - i));
  }
  const addBand = (loOff: number, hiOff: number) => {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const b0 = loOff + i + 1, b1 = loOff + j + 1, t1 = hiOff + j + 1, t0 = hiOff + i + 1;
      if (kind === 'tri') {
        faces.push([b0, b1, t1], [b0, t1, t0]);
      } else {
        faces.push([b0, b1, t1, t0]);
      }
    }
  };
  if (midStart >= 0) {
    addBand(0, midStart);
    addBand(midStart, n);
  } else {
    addBand(0, n);
  }
  if (opts?.inward) {
    for (const f of faces) f.reverse();
  }
  if (opts?.hardEdges) {
    const splitCoords: P3[] = [];
    const splitFaces: number[][] = [];
    for (const f of faces) {
      const nf: number[] = [];
      for (const idx of f) {
        splitCoords.push([...coords[idx - 1]]);
        nf.push(splitCoords.length);
      }
      splitFaces.push(nf);
    }
    return { coords: splitCoords, faces: splitFaces, closed: true };
  }
  return { coords, faces, closed: true };
}

/** Combine two disjoint closed prism meshes into one face set. */
export function combineMeshes(a: MeshData, b: MeshData): MeshData {
  const off = a.coords.length;
  return {
    coords: [...a.coords, ...b.coords],
    faces: [...a.faces, ...b.faces.map((f) => f.map((i) => i + off))],
    closed: true,
  };
}

function fmtPt([x, y, z]: P3): string {
  return `(${x.toFixed(12)},${y.toFixed(12)},${z.toFixed(12)})`;
}

function emitFaceSetStep(
  kind: 'tri' | 'poly',
  mesh: MeshData,
  baseId = 990000,
): { itemId: number; lines: string; faceSetId: number; pointListId: number; faceIds: number[] } {
  const pointListId = baseId;
  const faceSetId = baseId + 1;
  const allCoords = [...(mesh.extraCoords ?? []), ...mesh.coords];
  const coordShift = mesh.extraCoords?.length ?? 0;
  const closedToken = mesh.closed === true ? '.T.' : mesh.closed === false ? '.F.' : '$';
  const lines: string[] = [];
  lines.push(`#${pointListId}=IFCCARTESIANPOINTLIST3D((${allCoords.map(fmtPt).join(',')}));`);

  let pnToken = '$';
  let facesToEmit = mesh.faces;
  if (mesh.pnIndex) {
    pnToken = `(${mesh.pnIndex.join(',')})`;
  } else if (coordShift > 0) {
    // Permute + subset through PnIndex (offset into shared CoordList, reversed order).
    const pn = mesh.coords.map((_, i) => coordShift + mesh.coords.length - i);
    pnToken = `(${pn.join(',')})`;
    facesToEmit = mesh.faces.map((f) => f.map((idx) => mesh.coords.length - idx + 1));
  }

  const faceIds: number[] = [];
  if (kind === 'tri') {
    const coordIdx = facesToEmit.map((f) => `(${f.join(',')})`).join(',');
    const attr4 = mesh.normalIndex
      ? `(${mesh.normalIndex.map((t) => `(${t.join(',')})`).join(',')})`
      : pnToken;
    lines.push(`#${faceSetId}=IFCTRIANGULATEDFACESET(#${pointListId},$,${closedToken},(${coordIdx}),${attr4});`);
  } else {
    let nextFaceId = baseId + 10;
    for (let i = 0; i < facesToEmit.length; i++) {
      const fid = nextFaceId++;
      faceIds.push(fid);
      const voids = mesh.voidsByFace?.get(i);
      if (voids) {
        const inner = voids.map((v) => `(${v.join(',')})`).join(',');
        lines.push(`#${fid}=IFCINDEXEDPOLYGONALFACEWITHVOIDS((${facesToEmit[i].join(',')}),(${inner}));`);
      } else {
        lines.push(`#${fid}=IFCINDEXEDPOLYGONALFACE((${facesToEmit[i].join(',')}));`);
      }
    }
    lines.push(`#${faceSetId}=IFCPOLYGONALFACESET(#${pointListId},${closedToken},(${faceIds.map((id) => `#${id}`).join(',')}),${pnToken});`);
  }
  return { itemId: faceSetId, lines: lines.join('\n'), faceSetId, pointListId, faceIds };
}

let helloWallSource: string | null = null;
export async function baseHelloWall(): Promise<string> {
  helloWallSource ??= await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'latin1');
  return helloWallSource;
}

export async function meshWallSession(
  kind: 'tri' | 'poly',
  mesh: MeshData,
  opts?: { millimetres?: boolean; mappedMirror?: boolean; extraStep?: (step: string, itemId: number) => string },
) {
  const source = await baseHelloWall();
  const emitted = emitFaceSetStep(kind, mesh);
  let bodyRef = `#${emitted.itemId}`;
  let extraLines = emitted.lines;
  if (opts?.mappedMirror) {
    // Wrap the face set in an IfcMappedItem that mirrors across Y (negative determinant).
    const originId = 995001, ptId = 995002, mapRepId = 995003, mapId = 995004, opId = 995005, yDirId = 995006, mappedId = 995007;
    extraLines += '\n' + [
      `#${ptId}=IFCCARTESIANPOINT((0.,0.,0.));`,
      `#${originId}=IFCAXIS2PLACEMENT3D(#${ptId},$,$);`,
      `#${mapRepId}=IFCSHAPEREPRESENTATION(#15,'Body','Tessellation',(#${emitted.itemId}));`,
      `#${mapId}=IFCREPRESENTATIONMAP(#${originId},#${mapRepId});`,
      `#${yDirId}=IFCDIRECTION((0.,-1.,0.));`,
      `#${opId}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,#${yDirId},#${ptId},1.,$);`,
      `#${mappedId}=IFCMAPPEDITEM(#${mapId},#${opId});`,
    ].join('\n');
    bodyRef = `#${mappedId}`;
  }

  let step = source
    .replace(/^#(1328|1457)=IFCRELVOIDSELEMENT.*$/gm, '')
    .replace(/^#1261=.*$/m, `#1261=IFCSHAPEREPRESENTATION(#15,'Body','Tessellation',(${bodyRef}));\n${extraLines}`);

  if (opts?.millimetres) {
    step = step.replace(/IFCSIUNIT\(\*,\.LENGTHUNIT\.,\$,\.METRE\.\)/, 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)');
  }
  if (opts?.extraStep) step = opts.extraStep(step, emitted.itemId);

  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  return { store, view, editor: new StoreEditor(store, view), ...emitted };
}
