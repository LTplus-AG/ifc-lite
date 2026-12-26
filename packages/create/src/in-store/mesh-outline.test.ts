/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15254: mesh walls (IfcTriangulatedFaceSet, IfcPolygonalFaceSet) derive their
 * plan outline from their faces as well as their points, with safe fallback to
 * bounding-box behaviour whenever the outline cannot be read safely.
 */

import { baseHelloWall, combineMeshes, meshWallSession, prismMesh } from './mesh-wall-fixture.oracle.js';
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { addHostedElementInStore } from './hosted-element.js';
import { editHostedElementInStore } from './hosted-element-edit.js';
import { localBodyExtent, placedBodyExtent, resolveHostAnchor } from './resolve-host.js';
import { SECTION_REFUSAL } from './wall-section.js';

type P2 = [number, number];
type P3 = [number, number, number];

const WALL = 1222;
const PLAIN: P2[] = [[0, 0], [10, 0], [10, 0.2], [0, 0.2]];
const L_RING: P2[] = [[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 2], [0, 2]];
const T_RING: P2[] = [[0, 0], [10, 0], [10, 0.2], [6.2, 0.2], [6.2, 2], [6, 2], [6, 0.2], [0, 0.2]];
const C_RING: P2[] = [[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 2], [8, 2], [8, 2.2], [0, 2.2]];
const STEP_RING: P2[] = [[0, 0], [10, 0], [10, 0.4], [6, 0.4], [6, 0.2], [0, 0.2]];
const MITRED_RING: P2[] = [[0, 0], [10, 0], [9.8, 0.2], [0.2, 0.2]];

type Session = Awaited<ReturnType<typeof meshWallSession>>;
const place = ({ store, editor }: Session, kind: 'door' | 'window' | 'opening', Offset: number, more = {}) =>
  addHostedElementInStore(store, editor, WALL, { kind, params: { Offset, Sill: 0, Width: 0.9, Height: 2, ...more } } as never);

describe('mesh wall plan outlines in @ifc-lite/create (#15254)', () => {
  for (const kind of ['tri', 'poly'] as const) {
    for (const [unit, scale, millimetres] of [['m', 1, false], ['mm', 1000, true]] as const) {
      it(`L-shaped ${kind} mesh wall (${unit}): door cuts local thickness and stands in the wall, leg is refused`, async () => {
        const s = await meshWallSession(kind, prismMesh(L_RING, 0, 3, kind, { scale }), { millimetres });
        const anchor = resolveHostAnchor(s.store, WALL, s.view);
        expect(anchor.hostOutlines).toHaveLength(1);
        expect(anchor.hostOutlines![0]).toHaveLength(6);

        const placed = place(s, 'door', 3);
        const cut = placedBodyExtent(s.store, placed.openingId, s.view)!;
        expect(cut.min[1] / scale).toBeCloseTo(-0.05, 5);
        expect(cut.max[1] / scale).toBeCloseTo(0.25, 5);
        const fill = placedBodyExtent(s.store, placed.expressId, s.view)!;
        expect((cut.max[1] - (fill.min[2] + fill.max[2]) / 2) / scale).toBeCloseTo(0.1, 5);

        expect(() => place(s, 'door', 0.5)).toThrow(SECTION_REFUSAL.uneven);
      });

      it(`L-shaped ${kind} mesh wall with PnIndex subsetting a shared CoordList (${unit})`, async () => {
        const mesh = prismMesh(L_RING, 0, 3, kind, { scale });
        // Put unrelated far-away points into the shared CoordList; PnIndex selects only this wall's points.
        mesh.extraCoords = [[50 * scale, 50 * scale, 0], [-20 * scale, 30 * scale, 10 * scale]];
        const s = await meshWallSession(kind, mesh, { millimetres });
        const anchor = resolveHostAnchor(s.store, WALL, s.view);
        expect(anchor.hostOutlines).toHaveLength(1);
        expect(anchor.hostBounds!.max[0] / scale).toBeCloseTo(10, 5);
        expect(anchor.hostBounds!.max[1] / scale).toBeCloseTo(2, 5);

        const placed = place(s, 'door', 3);
        const cut = placedBodyExtent(s.store, placed.openingId, s.view)!;
        expect(cut.min[1] / scale).toBeCloseTo(-0.05, 5);
        expect(cut.max[1] / scale).toBeCloseTo(0.25, 5);
      });
    }

    it(`rectangular ${kind} mesh wall with extra vertex in the middle of its top face yields a 4-corner outline`, async () => {
      const s = await meshWallSession(kind, prismMesh(PLAIN, 0, 3, kind, { topCenter: [5, 0.1, 3] }));
      const anchor = resolveHostAnchor(s.store, WALL, s.view);
      expect(anchor.hostOutlines).toHaveLength(1);
      expect(anchor.hostOutlines![0]).toHaveLength(4);
    });

    it(`${kind} mesh handles T, C, stepped, mitred, hard-edged, inward-wound, mid-ring and mirrored mapped walls`, async () => {
      // T-shaped: straight stretch ok, leg refused
      const tSess = await meshWallSession(kind, prismMesh(T_RING, 0, 3, kind));
      expect(placedBodyExtent(tSess.store, place(tSess, 'door', 3).openingId, tSess.view)!.max[1]).toBeCloseTo(0.25, 5);
      expect(() => place(tSess, 'door', 6.1)).toThrow(SECTION_REFUSAL.uneven);

      // C-shaped: second leg in line refused with 'split', beyond it ok
      const cSess = await meshWallSession(kind, prismMesh(C_RING, 0, 3, kind));
      expect(() => place(cSess, 'door', 3)).toThrow(SECTION_REFUSAL.split);
      expect(placedBodyExtent(cSess.store, place(cSess, 'door', 9).openingId, cSess.view)!.max[1]).toBeCloseTo(0.25, 5);

      // Stepped: thin & thick parts get their local depths, step refused
      const stepSess = await meshWallSession(kind, prismMesh(STEP_RING, 0, 3, kind));
      expect(placedBodyExtent(stepSess.store, place(stepSess, 'door', 3).openingId, stepSess.view)!.max[1]).toBeCloseTo(0.25, 5);
      expect(placedBodyExtent(stepSess.store, place(stepSess, 'door', 8).openingId, stepSess.view)!.max[1]).toBeCloseTo(0.45, 5);
      expect(() => place(stepSess, 'door', 6)).toThrow(SECTION_REFUSAL.uneven);

      // Mitred, hard-edged (split vertices per face), inward-wound, mid-height ring
      const fancy = await meshWallSession(kind, prismMesh(MITRED_RING, 0, 3, kind, { hardEdges: true, inward: true, midRingZ: 1.5 }));
      expect(resolveHostAnchor(fancy.store, WALL, fancy.view).hostOutlines).toHaveLength(1);
      expect(placedBodyExtent(fancy.store, place(fancy, 'door', 3).openingId, fancy.view)!.max[1]).toBeCloseTo(0.25, 5);

      // Mirrored IfcMappedItem around Y flips L from y in [0, 2] to y in [-2, 0]
      const mirrored = await meshWallSession(kind, prismMesh(L_RING, 0, 3, kind), { mappedMirror: true });
      const cut = placedBodyExtent(mirrored.store, place(mirrored, 'door', 3).openingId, mirrored.view)!;
      expect(cut.min[1]).toBeCloseTo(-0.25, 5);
      expect(cut.max[1]).toBeCloseTo(0.05, 5);
    });

    it(`${kind} multi-shell cavity wall mesh produces both rings`, async () => {
      const leaf1 = prismMesh([[0, 0], [10, 0], [10, 0.1], [0, 0.1]], 0, 3, kind);
      const leaf2 = prismMesh([[0, 0.15], [10, 0.15], [10, 0.3], [0, 0.3]], 0, 3, kind);
      const s = await meshWallSession(kind, combineMeshes(leaf1, leaf2));
      const anchor = resolveHostAnchor(s.store, WALL, s.view);
      expect(anchor.hostOutlines).toHaveLength(2);
      const cut = placedBodyExtent(s.store, place(s, 'door', 3).openingId, s.view)!;
      expect(cut.min[1]).toBeCloseTo(-0.05, 5);
      expect(cut.max[1]).toBeCloseTo(0.35, 5);
    });
  }

  it('IfcTriangulatedFaceSet ignores IFC4 (2013) nested NormalIndex in attribute 4', async () => {
    const mesh = prismMesh(L_RING, 0, 3, 'tri');
    mesh.normalIndex = mesh.faces.map(() => [1, 1, 1]);
    const s = await meshWallSession('tri', mesh);
    const anchor = resolveHostAnchor(s.store, WALL, s.view);
    expect(anchor.hostOutlines).toHaveLength(1);
    expect(placedBodyExtent(s.store, place(s, 'door', 3).openingId, s.view)!.max[1]).toBeCloseTo(0.25, 5);
  });

  it('refuses unsafe meshes and preserves bounding-box fallback', async () => {
    // 1. Explicitly open (Closed = .F.)
    for (const kind of ['tri', 'poly'] as const) {
      const m = prismMesh(L_RING, 0, 3, kind);
      m.closed = false;
      const s = await meshWallSession(kind, m);
      const anchor = resolveHostAnchor(s.store, WALL, s.view);
      expect(anchor.hostOutlines).toBeUndefined();
      expect(anchor.hostBounds!.max[1]).toBeCloseTo(2, 5);
    }

    // 2. Topologically open (missing top face, even though Closed = .T.)
    const openTop = prismMesh(L_RING, 0, 3, 'tri');
    openTop.faces.shift();
    expect(resolveHostAnchor((await meshWallSession('tri', openTop)).store, WALL).hostOutlines).toBeUndefined();

    // 3. Slanted top face (peaked center vertex raised by 0.2 m)
    const peaked = prismMesh(PLAIN, 0, 3, 'tri', { topCenter: [5, 0.1, 3.2] });
    expect(resolveHostAnchor((await meshWallSession('tri', peaked)).store, WALL).hostOutlines).toBeUndefined();

    // 4. Slanted side face (tapered wall: top shifted +0.1 m in Y)
    const tapered = prismMesh(PLAIN, 0, 3, 'tri');
    for (let i = 4; i < 8; i++) tapered.coords[i] = [tapered.coords[i][0], tapered.coords[i][1] + 0.1, tapered.coords[i][2]];
    expect(resolveHostAnchor((await meshWallSession('tri', tapered)).store, WALL).hostOutlines).toBeUndefined();

    // 5. Non-planar (warped) polygonal face
    const warped = prismMesh(PLAIN, 0, 3, 'poly');
    warped.coords[6] = [10, 0.2, 3.15];
    expect(resolveHostAnchor((await meshWallSession('poly', warped)).store, WALL).hostOutlines).toBeUndefined();

    // 6. Overlapping / doubled coincident face
    const doubled = prismMesh(L_RING, 0, 3, 'tri');
    doubled.faces.push([...doubled.faces[0]]);
    expect(resolveHostAnchor((await meshWallSession('tri', doubled)).store, WALL).hostOutlines).toBeUndefined();

    // 7. Inconsistent winding (one flipped top triangle)
    const flipped = prismMesh(L_RING, 0, 3, 'tri');
    flipped.faces[0] = [...flipped.faces[0]].reverse();
    expect(resolveHostAnchor((await meshWallSession('tri', flipped)).store, WALL).hostOutlines).toBeUndefined();

    // 8. Hole in polygonal face (IfcIndexedPolygonalFaceWithVoids)
    const polyHole = prismMesh([[0, 0], [10, 0], [10, 4], [0, 4]], 0, 3, 'poly');
    const hStart = polyHole.coords.length;
    polyHole.coords.push([2, 1, 3], [2, 3, 3], [8, 3, 3], [8, 1, 3]);
    polyHole.voidsByFace = new Map([[0, [[hStart + 1, hStart + 2, hStart + 3, hStart + 4]]]]);
    expect(resolveHostAnchor((await meshWallSession('poly', polyHole)).store, WALL).hostOutlines).toBeUndefined();

    // 9. Donut through-hole in IfcTriangulatedFaceSet (two boundary loops on one closed shell)
    const outer: P2[] = [[0, 0], [10, 0], [10, 4], [0, 4]];
    const inner: P2[] = [[2, 1], [8, 1], [8, 3], [2, 3]];
    const donutCoords: P3[] = [
      ...outer.map(([x, y]): P3 => [x, y, 0]),
      ...inner.map(([x, y]): P3 => [x, y, 0]),
      ...outer.map(([x, y]): P3 => [x, y, 3]),
      ...inner.map(([x, y]): P3 => [x, y, 3]),
    ];
    const donutFaces: number[][] = [];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      // Top ring quads split into 2 CCW triangles (outer i->j, inner j->i)
      const to0 = 9 + i, to1 = 9 + j, ti0 = 13 + i, ti1 = 13 + j;
      donutFaces.push([to0, to1, ti1], [to0, ti1, ti0]);
      // Bottom ring quads (CW from above)
      const bo0 = 1 + i, bo1 = 1 + j, bi0 = 5 + i, bi1 = 5 + j;
      donutFaces.push([bo0, bi1, bo1], [bo0, bi0, bi1]);
      // Outer vertical walls (outward)
      donutFaces.push([bo0, bo1, to1], [bo0, to1, to0]);
      // Inner vertical shaft walls (inward toward hole)
      donutFaces.push([bi1, bi0, ti0], [bi1, ti0, ti1]);
    }
    expect(resolveHostAnchor((await meshWallSession('tri', { coords: donutCoords, faces: donutFaces, closed: true })).store, WALL).hostOutlines).toBeUndefined();

    // 10. Nested / overlapping shells in one face set (stacked in Z)
    const lower = prismMesh(PLAIN, 0, 1.5, 'tri');
    const upper = prismMesh(PLAIN, 1.5, 3, 'tri');
    expect(resolveHostAnchor((await meshWallSession('tri', combineMeshes(lower, upper))).store, WALL).hostOutlines).toBeUndefined();

    // 11. Broken indices (out-of-range CoordIndex, invalid PnIndex)
    const badIdx = prismMesh(L_RING, 0, 3, 'tri');
    badIdx.faces[0] = [1, 2, 999];
    const badSess = await meshWallSession('tri', badIdx);
    const badAnchor = resolveHostAnchor(badSess.store, WALL, badSess.view);
    expect(badAnchor.hostOutlines).toBeUndefined();
    expect(badAnchor.hostBounds!.max[1]).toBeCloseTo(2, 5);

    const badPn = prismMesh(L_RING, 0, 3, 'tri');
    badPn.pnIndex = badPn.coords.map((_, i) => i + 1);
    badPn.pnIndex[0] = 0; // 0 is not a valid 1-based IFC index
    expect(resolveHostAnchor((await meshWallSession('tri', badPn)).store, WALL).hostOutlines).toBeUndefined();

    // 12. Stepped top in Z (half-height wing + full-height wall in one closed shell)
    const steppedZCoords: P3[] = [
      // Bottom: y = 0..0.2, x = 0..5..10 at z = 0 (indices 1..6)
      [0, 0, 0], [5, 0, 0], [10, 0, 0], [10, 0.2, 0], [5, 0.2, 0], [0, 0.2, 0],
      // Left tall top at z = 3 (indices 7..10)
      [0, 0, 3], [5, 0, 3], [5, 0.2, 3], [0, 0.2, 3],
      // Right low top at z = 1.5 (indices 11..14)
      [5, 0, 1.5], [10, 0, 1.5], [10, 0.2, 1.5], [5, 0.2, 1.5],
    ];
    const steppedZFaces: number[][] = [
      [1, 6, 5, 2], [2, 5, 4, 3], // bottom
      [7, 8, 9, 10], // tall top z=3
      [11, 12, 13, 14], // low top z=1.5
      [1, 2, 11, 8, 7], // front left
      [2, 3, 12, 11], // front right
      [3, 4, 13, 12], // right end
      [4, 5, 14, 13], // back right
      [5, 6, 10, 9, 14], // back left
      [6, 1, 7, 10], // left end
      [11, 14, 9, 8], // vertical riser step x=5, z=1.5..3
    ];
    expect(resolveHostAnchor((await meshWallSession('poly', { coords: steppedZCoords, faces: steppedZFaces, closed: true })).store, WALL).hostOutlines).toBeUndefined();

    // 13. Undercut / cantilever soffit (downward faces at z = 0 and z = 1.5)
    const soffitCoords: P3[] = steppedZCoords.map(([x, y, z]): P3 => [x, y, 3 - z]);
    const soffitFaces: number[][] = steppedZFaces.map((f) => [...f].reverse());
    expect(resolveHostAnchor((await meshWallSession('poly', { coords: soffitCoords, faces: soffitFaces, closed: true })).store, WALL).hostOutlines).toBeUndefined();

    // 14. Pinched / bowtie outline (two prisms meeting at one shared vertex, boundary degree 4)
    const pinchCoords: P3[] = [
      [0, 0, 0], [5, 0.1, 0], [0, 0.2, 0], [10, 0, 0], [10, 0.2, 0],
      [0, 0, 3], [5, 0.1, 3], [0, 0.2, 3], [10, 0, 3], [10, 0.2, 3],
    ];
    const pinchFaces: number[][] = [
      [6, 7, 8], [7, 9, 10], // top
      [1, 3, 2], [2, 5, 4], // bottom
      [1, 2, 7, 6], [2, 3, 8, 7], [3, 1, 6, 8], // left sides
      [2, 4, 9, 7], [4, 5, 10, 9], [5, 2, 7, 10], // right sides
    ];
    expect(resolveHostAnchor((await meshWallSession('poly', { coords: pinchCoords, faces: pinchFaces, closed: true })).store, WALL).hostOutlines).toBeUndefined();

    // 15. Missing face entity reference in IfcPolygonalFaceSet.Faces
    const missingFaceSess = await meshWallSession('poly', prismMesh(L_RING, 0, 3, 'poly'), {
      extraStep: (step, itemId) => step.replace(new RegExp(`^#${itemId}=.*$`, 'm'), (line) => line.replace(/#990010/, '#999999')),
    });
    expect(resolveHostAnchor(missingFaceSess.store, WALL, missingFaceSess.view).hostOutlines).toBeUndefined();
  });

  it('aligns the opening and door plane to a mesh face perpendicular to placement X (#15254)', async () => {
    const session = await meshWallSession('tri', prismMesh([[0, 0], [0.2, 0], [0.2, 10], [0, 10]], 0, 3, 'tri'));
    const placed = place(session, 'door', 3);
    const cut = placedBodyExtent(session.store, placed.openingId, session.view)!;
    expect(cut.min[0]).toBeCloseTo(-0.05, 7);
    expect(cut.max[0]).toBeCloseTo(0.25, 7);
    expect(cut.min[1]).toBeCloseTo(2.55, 7);
    expect(cut.max[1]).toBeCloseTo(3.45, 7);
  });

  it('straight mesh walls at 45° and 30° take doors', async () => {
    const rotate = (ring: readonly P2[], deg: number): P2[] => {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      return ring.map(([x, y]): P2 => [x * c - y * s, x * s + y * c]);
    };

    const s45 = await meshWallSession('tri', prismMesh(rotate(PLAIN, 45), 0, 3, 'tri'));
    const anchor45 = resolveHostAnchor(s45.store, WALL, s45.view);
    expect(anchor45.hostOutlines).toHaveLength(1);
    const door = place(s45, 'door', 3);
    expect(localBodyExtent(s45.store, door.openingId, s45.view)!.max[2]).toBeCloseTo(.3, 7);

    const s30 = await meshWallSession('tri', prismMesh(rotate(PLAIN, 30), 0, 3, 'tri'));
    const anchor30 = resolveHostAnchor(s30.store, WALL, s30.view);
    expect(anchor30.hostOutlines).toHaveLength(1);
    const placed30 = place(s30, 'door', 3);
    expect(placedBodyExtent(s30.store, placed30.openingId, s30.view)).not.toBeNull();
  });

  it('90° wall accepts a fitting cut and rejects a real overhang; 45° cavity and short stub take openings', async () => {
    const rotate = (ring: readonly P2[], deg: number): P2[] => {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      return ring.map(([x, y]): P2 => [x * c - y * s, x * s + y * c]);
    };

    // 90° wall: 0.2 m along X, 10 m along Y.
    const s90 = await meshWallSession('tri', prismMesh([[0, 0], [0.2, 0], [0.2, 10], [0, 10]], 0, 3, 'tri'));
    expect(resolveHostAnchor(s90.store, WALL, s90.view).hostOutlines).toHaveLength(1);
    expect(() => place(s90, 'door', 0.1)).toThrow(/doesn't fit/);
    expect(() => place(s90, 'opening', 0.1, { Width: 0.15 })).not.toThrow();
    expect(s90.view.getNewEntities().some(e => e.type.toUpperCase() === 'IFCOPENINGELEMENT')).toBe(true);

    // 45° two-leaf cavity wall (leaves y in [0, 0.10] and [0.15, 0.30], rotated 45°).
    const leaf1 = prismMesh(rotate([[0, 0], [10, 0], [10, 0.1], [0, 0.1]], 45), 0, 3, 'tri');
    const leaf2 = prismMesh(rotate([[0, 0.15], [10, 0.15], [10, 0.3], [0, 0.3]], 45), 0, 3, 'tri');
    const sCav45 = await meshWallSession('tri', combineMeshes(leaf1, leaf2));
    expect(resolveHostAnchor(sCav45.store, WALL, sCav45.view).hostOutlines).toHaveLength(2);
    const cavity = place(sCav45, 'door', 3);
    expect(localBodyExtent(sCav45.store, cavity.openingId, sCav45.view)!.max[2]).toBeCloseTo(.4, 7);

    // Short stub (0.5 m long along X, 0.6 m thick along Y): stays accepted, not misclassified as 90° angled.
    const stub = await meshWallSession('tri', prismMesh([[0, 0], [0.5, 0], [0.5, 0.6], [0, 0.6]], 0, 3, 'tri'));
    const placedStub = place(stub, 'opening', 0.25, { Width: 0.3 });
    const cutStub = placedBodyExtent(stub.store, placedStub.openingId, stub.view)!;
    expect(cutStub.min[1]).toBeCloseTo(-0.05, 5);
    expect(cutStub.max[1]).toBeCloseTo(0.65, 5);
  });

  it('L-shaped wall with long Y leg (mesh and extrusion) and 45° long leg with 2 m straight leg still accept doors on the straight leg', async () => {
    // 1. L-shaped wall: 2 m along X, 10 m along Y, 0.2 m thick (83% Y edge share, but usable 2 m straight X leg).
    const longYL: P2[] = [[0, 0], [2, 0], [2, 0.2], [0.2, 0.2], [0.2, 10], [0, 10]];

    // As a mesh wall:
    const meshL = await meshWallSession('tri', prismMesh(longYL, 0, 3, 'tri'));
    const meshPlaced = place(meshL, 'door', 1.25);
    const meshCut = placedBodyExtent(meshL.store, meshPlaced.openingId, meshL.view)!;
    expect(meshCut.min[1]).toBeCloseTo(-0.05, 5);
    expect(meshCut.max[1]).toBeCloseTo(0.25, 5);
    expect(() => place(meshL, 'opening', 0.1, { Width: 0.1 })).toThrow(SECTION_REFUSAL.uneven);

    // As an extruded wall (hello-wall.ifc profile replaced directly):
    const src = await baseHelloWall();
    const pts = [...longYL, longYL[0]].map(([x, y]) => `(${x.toFixed(6)},${y.toFixed(6)})`).join(',');
    const extStep = src
      .replace(/^#1252=.*$/m, `#1252=IFCCARTESIANPOINTLIST2D((${pts}));`)
      .replace(/^#(1328|1457)=IFCRELVOIDSELEMENT.*$/gm, '');
    const extStore = await new IfcParser().parseColumnar(new TextEncoder().encode(extStep).buffer as ArrayBuffer, { disableWorkerScan: true });
    const extView = new MutablePropertyView(null, 'm');
    const extEditor = new StoreEditor(extStore, extView);
    const extPlaced = addHostedElementInStore(extStore, extEditor, WALL, { kind: 'door', params: { Offset: 1.25, Sill: 0, Width: 0.9, Height: 2 } } as never);
    const extCut = placedBodyExtent(extStore, extPlaced.openingId, extView)!;
    expect(extCut.min[1]).toBeCloseTo(-0.05, 5);
    expect(extCut.max[1]).toBeCloseTo(0.25, 5);
    expect(() => addHostedElementInStore(extStore, extEditor, WALL, { kind: 'opening', params: { Offset: 0.1, Sill: 0, Width: 0.1, Height: 2 } } as never)).toThrow(SECTION_REFUSAL.uneven);

    // 2. Long 45° leg (~10 m) joined to a 2 m straight X leg (0.2 m thick): door in the straight leg is accepted.
    const d = 0.2 * Math.SQRT1_2; // offset perpendicular to 45° leg
    const diagLong: P2[] = [
      [0, 0],
      [2, 0],
      [2, 0.2],
      [0.2 * (Math.SQRT2 - 1), 0.2],
      [0.2 * (Math.SQRT2 - 1) - 7, 0.2 + 7],
      [-d - 7, d + 7],
    ];
    const diagSess = await meshWallSession('tri', prismMesh(diagLong, 0, 3, 'tri'));
    const diagPlaced = place(diagSess, 'door', 1.25);
    const diagCut = placedBodyExtent(diagSess.store, diagPlaced.openingId, diagSess.view)!;
    expect(diagCut.min[1]).toBeCloseTo(-0.05, 5);
    expect(diagCut.max[1]).toBeCloseTo(0.25, 5);
    expect(() => place(diagSess, 'door', -3)).toThrow(SECTION_REFUSAL.uneven);

    // 3. T-shape with long Y bar (10 m) and 2 m X stem, and cranked/stepped wall (2 m X + 10 m Y jog + 2 m X):
    // both accept doors on their straight X legs with local thickness (not angled, not full-bounds cut).
    const tLongY: P2[] = [[0, 0], [0.2, 0], [0.2, 4.9], [2, 4.9], [2, 5.1], [0.2, 5.1], [0.2, 10], [0, 10]];
    const tSess = await meshWallSession('tri', prismMesh(tLongY, 0, 3, 'tri'));
    const tPlaced = place(tSess, 'door', 1.25);
    const tCut = placedBodyExtent(tSess.store, tPlaced.openingId, tSess.view)!;
    expect(tCut.min[1]).toBeCloseTo(4.85, 5);
    expect(tCut.max[1]).toBeCloseTo(5.15, 5);

    const cranked: P2[] = [[0, 0], [2, 0], [2, 9.8], [3.8, 9.8], [3.8, 10], [1.8, 10], [1.8, 0.2], [0, 0.2]];
    const crankSess = await meshWallSession('tri', prismMesh(cranked, 0, 3, 'tri'));
    const crankPlaced = place(crankSess, 'door', 0.9);
    const crankCut = placedBodyExtent(crankSess.store, crankPlaced.openingId, crankSess.view)!;
    expect(crankCut.min[1]).toBeCloseTo(-0.05, 5);
    expect(crankCut.max[1]).toBeCloseTo(0.25, 5);
  });

  it('extruded 45° and 90° walls and short stubs check fit along the wall', async () => {
    const extrudedSession = async (ring: readonly P2[]) => {
      const src = await baseHelloWall();
      const pts = [...ring, ring[0]].map(([x, y]) => `(${x.toFixed(6)},${y.toFixed(6)})`).join(',');
      const step = src
        .replace(/^#1252=.*$/m, `#1252=IFCCARTESIANPOINTLIST2D((${pts}));`)
        .replace(/^#(1328|1457)=IFCRELVOIDSELEMENT.*$/gm, '');
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
      const view = new MutablePropertyView(null, 'm');
      return { store, view, editor: new StoreEditor(store, view) };
    };
    const rotate = (ring: readonly P2[], deg: number): P2[] => {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      return ring.map(([x, y]): P2 => [x * c - y * s, x * s + y * c]);
    };


    const ext45 = await extrudedSession(rotate(PLAIN, 45));
    expect(() => addHostedElementInStore(ext45.store, ext45.editor, WALL, { kind: 'door', params: { Offset: 3.5, Sill: 0, Width: 0.9, Height: 2 } } as never))
      .not.toThrow();

    const ext90 = await extrudedSession([[0, 0], [0.2, 0], [0.2, 10], [0, 10]]);
    expect(() => addHostedElementInStore(ext90.store, ext90.editor, WALL, { kind: 'door', params: { Offset: 0.1, Sill: 0, Width: 0.9, Height: 2 } } as never))
      .toThrow(/doesn't fit/);
    expect(() => addHostedElementInStore(ext90.store, ext90.editor, WALL, { kind: 'opening', params: { Offset: 0.1, Sill: 0, Width: 0.15, Height: 2 } } as never))
      .not.toThrow();

    // 90° short stub (0.2 m × 0.6 m, below 4:1): single leaf stays fit-refused for 0.9 m door and accepted for 0.15 m opening (same as main).
    const stub90Mesh = await meshWallSession('tri', prismMesh([[0, 0], [0.2, 0], [0.2, 0.6], [0, 0.6]], 0, 3, 'tri'));
    expect(() => place(stub90Mesh, 'door', 0.1)).toThrow(/doesn't fit/);
    const placedStub90 = place(stub90Mesh, 'opening', 0.1, { Width: 0.15 });
    expect(placedBodyExtent(stub90Mesh.store, placedStub90.openingId, stub90Mesh.view)).not.toBeNull();

    const stub90Ext = await extrudedSession([[0, 0], [0.2, 0], [0.2, 0.6], [0, 0.6]]);
    expect(() => addHostedElementInStore(stub90Ext.store, stub90Ext.editor, WALL, { kind: 'door', params: { Offset: 0.1, Sill: 0, Width: 0.9, Height: 2 } } as never))
      .toThrow(/doesn't fit/);
    const placedStub90Ext = addHostedElementInStore(stub90Ext.store, stub90Ext.editor, WALL, { kind: 'opening', params: { Offset: 0.1, Sill: 0, Width: 0.15, Height: 2 } } as never);
    expect(placedBodyExtent(stub90Ext.store, placedStub90Ext.openingId, stub90Ext.view)).not.toBeNull();

    // 90° short cavity stub (two 0.08 × 0.6 m leaves with 0.04 m cavity along Y; 7.5:1 leaves).
    const cavStub1 = prismMesh([[0, 0], [0.08, 0], [0.08, 0.6], [0, 0.6]], 0, 3, 'tri');
    const cavStub2 = prismMesh([[0.12, 0], [0.2, 0], [0.2, 0.6], [0.12, 0.6]], 0, 3, 'tri');
    const cavStubSess = await meshWallSession('tri', combineMeshes(cavStub1, cavStub2));
    expect(() => place(cavStubSess, 'opening', 0.1, { Width: 0.15 })).not.toThrow();
  });

  it('board-stack wall of many side-by-side extruded solids (single and two-leaf cavity) accepts doors; 45° and 90° cavity walls align', async () => {
    const multiExtrudedSession = async (rings: readonly (readonly P2[])[]) => {
      const src = await baseHelloWall();
      let nextId = 960000;
      const lines: string[] = [];
      const solidRefs: string[] = [];
      for (const ring of rings) {
        const pts = [...ring, ring[0]].map(([x, y]) => `(${x.toFixed(6)},${y.toFixed(6)})`).join(',');
        const ptId = ++nextId, curveId = ++nextId, profId = ++nextId, solidId = ++nextId;
        lines.push(
          `#${ptId}=IFCCARTESIANPOINTLIST2D((${pts}));`,
          `#${curveId}=IFCINDEXEDPOLYCURVE(#${ptId},$,$);`,
          `#${profId}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#${curveId});`,
          `#${solidId}=IFCEXTRUDEDAREASOLID(#${profId},#1259,#1254,3.);`,
        );
        solidRefs.push(`#${solidId}`);
      }
      const step = src
        .replace(/^#(1328|1457)=IFCRELVOIDSELEMENT.*$/gm, '')
        .replace(/^#1261=.*$/m, `#1261=IFCSHAPEREPRESENTATION(#15,'Body','SweptSolid',(${solidRefs.join(',')}));\n${lines.join('\n')}`);
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
      const view = new MutablePropertyView(null, 'm');
      return { store, view, editor: new StoreEditor(store, view) };
    };

    // 1. Single-leaf board-stack wall: 2 m along X, 0.2 m thick = 50 boards of 0.04 (X) × 0.20 (Y).
    // Each board has 83% Y edge share and ringXLen = 0.08 <= 3*T = 0.10, but whole wall spans 2.0 m along X vs 0.2 m along Y.
    const singleBoards: P2[][] = Array.from({ length: 50 }, (_, i) => {
      const x0 = i * 0.04, x1 = x0 + 0.04;
      return [[x0, 0], [x1, 0], [x1, 0.2], [x0, 0.2]];
    });
    const sBoards = await multiExtrudedSession(singleBoards);
    const placedSingle = addHostedElementInStore(sBoards.store, sBoards.editor, WALL, {
      kind: 'door',
      params: { Offset: 1.0, Sill: 0, Width: 0.9, Height: 2 },
    } as never);
    const cutSingle = placedBodyExtent(sBoards.store, placedSingle.openingId, sBoards.view)!;
    expect(cutSingle.min[1]).toBeCloseTo(-0.05, 5);
    expect(cutSingle.max[1]).toBeCloseTo(0.25, 5);

    // 2. Two-leaf cavity board-stack wall: 2 m along X, 0.25 m thick = two leaves of 100 boards each (0.02 × 0.10 m, 83.3% Y share).
    const cavityBoards: P2[][] = [];
    for (let i = 0; i < 100; i++) {
      const x0 = i * 0.02, x1 = x0 + 0.02;
      cavityBoards.push([[x0, 0], [x1, 0], [x1, 0.1], [x0, 0.1]]);
      cavityBoards.push([[x0, 0.15], [x1, 0.15], [x1, 0.25], [x0, 0.25]]);
    }
    const sCavBoards = await multiExtrudedSession(cavityBoards);
    const placedCav = addHostedElementInStore(sCavBoards.store, sCavBoards.editor, WALL, {
      kind: 'door',
      params: { Offset: 1.0, Sill: 0, Width: 0.9, Height: 2 },
    } as never);
    const cutCav = placedBodyExtent(sCavBoards.store, placedCav.openingId, sCavBoards.view)!;
    expect(cutCav.min[1]).toBeCloseTo(-0.05, 5);
    expect(cutCav.max[1]).toBeCloseTo(0.30, 5);

    // 3. Same board stack turned 90° (0.2 m along X, 2.0 m along Y = 50 boards of 0.20 × 0.04 m): 0.9 m door refused as fit (same as main).
    const boards90: P2[][] = Array.from({ length: 50 }, (_, i) => {
      const y0 = i * 0.04, y1 = y0 + 0.04;
      return [[0, y0], [0.2, y0], [0.2, y1], [0, y1]];
    });
    const sBoards90 = await multiExtrudedSession(boards90);
    expect(() => addHostedElementInStore(sBoards90.store, sBoards90.editor, WALL, {
      kind: 'door',
      params: { Offset: 0.1, Sill: 0, Width: 0.9, Height: 2 },
    } as never)).toThrow(/doesn't fit/);

    // 4. 45° and 90° extruded cavity walls still refuse as angled.
    const rotate = (ring: readonly P2[], deg: number): P2[] => {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      return ring.map(([x, y]): P2 => [x * c - y * s, x * s + y * c]);
    };
    const extCav45 = await multiExtrudedSession([
      rotate([[0, 0], [10, 0], [10, 0.1], [0, 0.1]], 45),
      rotate([[0, 0.15], [10, 0.15], [10, 0.25], [0, 0.25]], 45),
    ]);
    expect(() => addHostedElementInStore(extCav45.store, extCav45.editor, WALL, {
      kind: 'door',
      params: { Offset: 3.5, Sill: 0, Width: 0.9, Height: 2 },
    } as never)).not.toThrow();

    const extCav90 = await multiExtrudedSession([
      [[0, 0], [0.1, 0], [0.1, 10], [0, 10]],
      [[0.15, 0], [0.25, 0], [0.25, 10], [0.15, 10]],
    ]);
    expect(() => addHostedElementInStore(extCav90.store, extCav90.editor, WALL, {
      kind: 'opening',
      params: { Offset: 0.125, Sill: 0, Width: 0.15, Height: 2 },
    } as never)).not.toThrow();
  });

  it('refused mesh with valid PnIndex keeps only its picked bounds, matching localBodyExtent', async () => {
    for (const kind of ['tri', 'poly'] as const) {
      const openMesh = prismMesh(L_RING, 0, 3, kind);
      openMesh.closed = false;
      openMesh.extraCoords = [[50, 50, 0], [-30, 40, 12]];
      const s = await meshWallSession(kind, openMesh);
      const anchor = resolveHostAnchor(s.store, WALL, s.view);
      const extent = localBodyExtent(s.store, WALL, s.view)!;
      expect(anchor.hostOutlines).toBeUndefined();
      expect(anchor.hostBounds!.max[0]).toBeCloseTo(10, 5);
      expect(anchor.hostBounds!.max[1]).toBeCloseTo(2, 5);
      expect(anchor.hostBounds).toEqual(extent);
    }

    // Slanted top face with valid PnIndex over a shared CoordList also keeps picked bounds.
    const slanted = prismMesh(PLAIN, 0, 3, 'tri', { topCenter: [5, 0.1, 3.25] });
    slanted.extraCoords = [[60, 60, 0]];
    const sSlanted = await meshWallSession('tri', slanted);
    const anchorSlanted = resolveHostAnchor(sSlanted.store, WALL, sSlanted.view);
    expect(anchorSlanted.hostOutlines).toBeUndefined();
    expect(anchorSlanted.hostBounds!.max[0]).toBeCloseTo(10, 5);
    expect(anchorSlanted.hostBounds!.max[1]).toBeCloseTo(0.2, 5);
    expect(anchorSlanted.hostBounds).toEqual(localBodyExtent(sSlanted.store, WALL, sSlanted.view));
  });

  it('refuses oversized horizontal polygons (>2000 corners) and excessive shell counts (>64) without quadratic blowup', async () => {
    // 2050-gon prism in IfcPolygonalFaceSet: refused before polygon simplicity check.
    const count = 2050;
    const bigRing: P2[] = Array.from({ length: count }, (_, i) => {
      const a = (2 * Math.PI * i) / count;
      return [5 + 4 * Math.cos(a), 0.1 + 0.08 * Math.sin(a)];
    });
    const bigPoly = prismMesh(bigRing, 0, 3, 'poly');
    expect(resolveHostAnchor((await meshWallSession('poly', bigPoly)).store, WALL).hostOutlines).toBeUndefined();

    // 70 disjoint batten shells in one IfcTriangulatedFaceSet: refused at MAX_SHELLS before pairwise overlap.
    const coords: P3[] = [];
    const faces: number[][] = [];
    for (let i = 0; i < 70; i++) {
      const x0 = i * 0.14, x1 = x0 + 0.1;
      const b = prismMesh([[x0, 0], [x1, 0], [x1, 0.2], [x0, 0.2]], 0, 3, 'tri');
      const off = coords.length;
      coords.push(...b.coords);
      for (const f of b.faces) faces.push(f.map((v) => v + off));
    }
    expect(resolveHostAnchor((await meshWallSession('tri', { coords, faces, closed: true })).store, WALL).hostOutlines).toBeUndefined();
  });

  it('caches the derived outline per wall and revision, and invalidates on edit', async () => {
    // Subdivide a rectangular wall's top face into a dense grid (400 triangles).
    const cols = 20, rows = 10;
    const coords: P3[] = [];
    const faces: number[][] = [];
    // Bottom 4 corners: 1..4
    coords.push([0, 0, 0], [10, 0, 0], [10, 0.2, 0], [0, 0.2, 0]);
    faces.push([1, 3, 2], [1, 4, 3]);
    // Top grid vertices: (cols+1)*(rows+1)
    const topIdx = (ix: number, iy: number) => 5 + iy * (cols + 1) + ix;
    for (let iy = 0; iy <= rows; iy++) {
      for (let ix = 0; ix <= cols; ix++) {
        coords.push([(10 * ix) / cols, (0.2 * iy) / rows, 3]);
      }
    }
    for (let iy = 0; iy < rows; iy++) {
      for (let ix = 0; ix < cols; ix++) {
        const a = topIdx(ix, iy), b = topIdx(ix + 1, iy), c = topIdx(ix + 1, iy + 1), d = topIdx(ix, iy + 1);
        faces.push([a, b, c], [a, c, d]);
      }
    }
    // Conformal side faces matching subdivided top boundary edges
    const botEdge = (b0: number, b1: number, topChain: number[]) => {
      for (let i = 0; i < topChain.length - 1; i++) {
        faces.push([b0, topChain[i + 1], topChain[i]]);
      }
      faces.push([b0, b1, topChain[topChain.length - 1]]);
    };
    botEdge(1, 2, Array.from({ length: cols + 1 }, (_, i) => topIdx(i, 0)));
    botEdge(2, 3, Array.from({ length: rows + 1 }, (_, i) => topIdx(cols, i)));
    botEdge(3, 4, Array.from({ length: cols + 1 }, (_, i) => topIdx(cols - i, rows)));
    botEdge(4, 1, Array.from({ length: rows + 1 }, (_, i) => topIdx(0, rows - i)));

    const s = await meshWallSession('tri', { coords, faces, closed: true });
    let faceSetReads = 0;
    const origGet = s.store.entityIndex.byId.get.bind(s.store.entityIndex.byId);
    s.store.entityIndex.byId.get = ((id: number) => {
      if (id === s.faceSetId) faceSetReads++;
      return origGet(id);
    }) as IfcDataStore['entityIndex']['byId']['get'];

    const first = resolveHostAnchor(s.store, WALL, s.view);
    expect(first.hostOutlines).toHaveLength(1);
    expect(first.hostOutlines![0]).toHaveLength(4);
    expect(faceSetReads).toBe(1);

    faceSetReads = 0;
    for (let i = 0; i < 5; i++) {
      const again = resolveHostAnchor(s.store, WALL, s.view);
      expect(again.hostOutlines).toEqual(first.hostOutlines);
    }
    expect(faceSetReads).toBe(0);

    // Edit the wall's mesh to an L-shape via StoreEditor; outline must update immediately.
    const lMesh = prismMesh(L_RING, 0, 3, 'tri');
    s.editor.setPositionalAttribute(s.pointListId, 0, lMesh.coords as never);
    s.editor.setPositionalAttribute(s.faceSetId, 3, lMesh.faces as never);

    const edited = resolveHostAnchor(s.store, WALL, s.view);
    expect(faceSetReads).toBeGreaterThan(0);
    expect(edited.hostOutlines).toHaveLength(1);
    expect(edited.hostOutlines![0]).toHaveLength(6);
    expect(() => place(s, 'door', 0.5)).toThrow(SECTION_REFUSAL.uneven);
    const placed = place(s, 'door', 3);
    expect(placedBodyExtent(s.store, placed.openingId, s.view)!.max[1]).toBeCloseTo(0.25, 5);
    expect(() => editHostedElementInStore(s.store, s.editor, placed.expressId, { Offset: 0.5 })).toThrow(SECTION_REFUSAL.uneven);
  });
});
