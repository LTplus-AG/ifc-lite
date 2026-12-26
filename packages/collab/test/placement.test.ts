/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createCollabDoc } from '../src/doc/schema.js';
import { createEntity } from '../src/doc/entity.js';
import { snapshotToIfcx } from '../src/snapshot/to-ifcx.js';
import {
  PLACEMENT_MOVE_FRAME_META,
  USD_XFORMOP,
  clearPlacementMoveFrame,
  getEntityPlacement,
  getPlacementMoveFrame,
  getPlacementPoint,
  matrixToPlacement,
  placementMoveFrameInvalid,
  placementToMatrix,
  setEntityPlacement,
  setPlacementBaseline,
  setPlacementMoveFrame,
  setPlacementPoint,
  type LocalPlacement,
} from '../src/doc/placement.js';

/**
 * Apply a row-vector matrix to a point the EXACT way `@ifc-lite/ifcx`
 * `applyTransform` does (the parser that consumes `usd::xformop`):
 *   out_j = Σ_i p_i · M[i][j] + M[3][j]
 * Keeping this identical to the consumer is the whole point of the test —
 * if the convention drifts, placed geometry lands in the wrong spot.
 */
function applyRowVec(m: number[][], p: [number, number, number]): [number, number, number] {
  const [x, y, z] = p;
  return [
    m[0][0] * x + m[1][0] * y + m[2][0] * z + m[3][0],
    m[0][1] * x + m[1][1] * y + m[2][1] * z + m[3][1],
    m[0][2] * x + m[1][2] * y + m[2][2] * z + m[3][2],
  ];
}

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);
const nearVec = (a: number[], b: number[]) => a.forEach((v, i) => near(v, b[i]));

describe('placement math', () => {
  it('translation-only placement round-trips through matrix', () => {
    const p: LocalPlacement = { location: [3, 4, 5] };
    const back = matrixToPlacement(placementToMatrix(p));
    nearVec(back.location, [3, 4, 5]);
    nearVec(back.axis!, [0, 0, 1]);
    nearVec(back.refDirection!, [1, 0, 0]);
  });

  it('places the local origin at `location` and offsets along the local axes', () => {
    const m = placementToMatrix({ location: [10, 20, 30] });
    nearVec(applyRowVec(m, [0, 0, 0]), [10, 20, 30]); // origin → location
    nearVec(applyRowVec(m, [1, 0, 0]), [11, 20, 30]); // +X local
    nearVec(applyRowVec(m, [0, 0, 1]), [10, 20, 31]); // +Z local
  });

  it('90° yaw about Z rotates local +X onto world +Y', () => {
    // refDirection = world +Y means the local +X axis points along world +Y.
    const m = placementToMatrix({ location: [0, 0, 0], axis: [0, 0, 1], refDirection: [0, 1, 0] });
    const worldX = applyRowVec(m, [1, 0, 0]);
    nearVec(worldX, [0, 1, 0]);
    // Decompose preserves the yaw direction.
    const back = matrixToPlacement(m);
    nearVec(back.refDirection!, [0, 1, 0]);
  });

  it('refDirection is orthonormalized against the axis (Gram–Schmidt)', () => {
    // refDirection not perpendicular to Z → projected back into the XY plane.
    const m = placementToMatrix({ location: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 5] });
    const back = matrixToPlacement(m);
    near(back.refDirection![2], 0); // Z component removed
    near(Math.hypot(...back.refDirection!), 1); // unit length
  });

  it('fills an absent refDirection as the renderer does, including on a -X axis (#5922)', () => {
    // Exactly -X: the renderer reads `$` as (0,0,1) x Axis = (0,-1,0).
    nearVec(placementToMatrix({ location: [0, 0, 0], axis: [-1, 0, 0] })[0], [0, -1, 0, 0]);
    // Exactly +X: world Y, per IfcFirstProjAxis.
    nearVec(placementToMatrix({ location: [0, 0, 0], axis: [1, 0, 0] })[0], [0, 1, 0, 0]);
    // Tilted: world X projected onto the plane normal to the axis.
    nearVec(
      placementToMatrix({ location: [0, 0, 0], axis: [1, 0, 1] })[0],
      [Math.SQRT1_2, 0, -Math.SQRT1_2, 0],
    );
  });
});

describe('placement on the Y.Doc', () => {
  it('set / get round-trips through usd::xformop', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wall-1', { ifcClass: 'IfcWall' });
    setEntityPlacement(doc, '/wall-1', { location: [1, 2, 3], axis: [0, 0, 1], refDirection: [0, 1, 0] });

    const got = getEntityPlacement(doc, '/wall-1');
    expect(got).not.toBeNull();
    nearVec(got!.location, [1, 2, 3]);
    nearVec(got!.refDirection!, [0, 1, 0]);
  });

  it('getEntityPlacement returns null when no placement is set', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wall-2', { ifcClass: 'IfcWall' });
    expect(getEntityPlacement(doc, '/wall-2')).toBeNull();
  });

  it('placement rides through snapshotToIfcx as a node attribute (no writer change)', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wall-3', { ifcClass: 'IfcWall' });
    setEntityPlacement(doc, '/wall-3', { location: [9, 8, 7] });

    const ifcx = snapshotToIfcx(doc);
    const node = ifcx.data.find((n) => n.path === '/wall-3');
    expect(node).toBeDefined();
    const xform = node!.attributes?.[USD_XFORMOP] as { transform: number[][] } | undefined;
    expect(xform).toBeDefined();
    // Row 3 carries the translation.
    nearVec(xform!.transform[3], [9, 8, 7, 1]);
  });

  it('holds the point turns go about, changed by the last write and never in the snapshot', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/wall-4', { ifcClass: 'IfcWall' });
    expect(getPlacementPoint(doc, '/wall-4')).toBeNull();
    setPlacementPoint(doc, '/wall-4', [1, 2, 3]);
    setPlacementPoint(doc, '/wall-4', [4, 5.5, -6]);
    expect(getPlacementPoint(doc, '/wall-4')).toEqual([4, 5.5, -6]);

    let updates = 0;
    doc.on('update', () => { updates++; });
    setPlacementPoint(doc, '/wall-4', [4, 5.5, -6]); // the same again
    setPlacementPoint(doc, '/wall-4', [Number.NaN, 0, 0]);
    setPlacementPoint(doc, '/missing', [1, 1, 1]);
    expect(updates).toBe(0);
    expect(JSON.stringify(snapshotToIfcx(doc))).not.toContain('placementPoint');
  });

  it('tracks placementMoveFrame, never writes it to IFCX, preserves across Yjs reload, and detects ABA / copy / split writes (#14913)', () => {
    const doc = createCollabDoc();
    createEntity(doc, '/win-1', { ifcClass: 'IfcWindow' });
    expect(getPlacementMoveFrame(doc, '/win-1')).toBeNull();
    expect(setPlacementMoveFrame(doc, '/win-1', 0)).toBe(false);

    // 1. Round-trip at national coordinates (exact ===) with explicit framedMove and never emitted to IFCX.
    doc.transact(() => {
      setEntityPlacement(doc, '/win-1', { location: [2_600_001, 1_200_000, 0] });
      expect(setPlacementMoveFrame(doc, '/win-1', Math.PI / 4, [1, 2, 0])).toBe(true);
    });
    const frame = getPlacementMoveFrame(doc, '/win-1');
    expect(frame).not.toBeNull();
    expect(frame!.location).toEqual([2_600_001, 1_200_000, 0]);
    expect(frame!.framedMove).toEqual([1, 2, 0]);
    expect(frame!.carrierYaw).toBe(Math.PI / 4);
    expect(JSON.stringify(snapshotToIfcx(doc))).not.toContain(PLACEMENT_MOVE_FRAME_META);

    // 1b. Sticky unknown sentinel (`framedMove: null`) round-trips cleanly and stays out of IFCX.
    doc.transact(() => {
      setEntityPlacement(doc, '/win-1', { location: [2_600_001, 1_200_000, 0] });
      expect(setPlacementMoveFrame(doc, '/win-1', Math.PI / 4, null)).toBe(true);
    });
    expect(getPlacementMoveFrame(doc, '/win-1')?.framedMove).toBeNull();
    expect(JSON.stringify(snapshotToIfcx(doc))).not.toContain('framedMove');

    // Restore framedMove for reload/copy checks.
    doc.transact(() => {
      setEntityPlacement(doc, '/win-1', { location: [2_600_001, 1_200_000, 0] });
      expect(setPlacementMoveFrame(doc, '/win-1', Math.PI / 4, [1, 2, 0])).toBe(true);
    });
    const frame2 = getPlacementMoveFrame(doc, '/win-1')!;

    // 2. Saved and reloaded via Yjs update keeps the valid note verbatim.
    const reloaded = createCollabDoc();
    Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(doc));
    expect(getPlacementMoveFrame(reloaded, '/win-1')).toEqual(frame2);

    // 3. Rebuilt / copied into a fresh Y.Doc changes item [client, clock] -> note counts as absent.
    const copied = createCollabDoc();
    createEntity(copied, '/win-1', { ifcClass: 'IfcWindow' });
    setEntityPlacement(copied, '/win-1', { location: [2_600_001, 1_200_000, 0] });
    const copiedMeta = (copied.getMap('entities').get('/win-1') as Y.Map<unknown>).get('meta') as Y.Map<unknown>;
    copiedMeta.set(PLACEMENT_MOVE_FRAME_META, { ...frame2 });
    expect(getPlacementMoveFrame(copied, '/win-1')).toBeNull();

    // 4. Plain move in a new viewer refreshes cleanly; clearing removes it cleanly.
    doc.transact(() => {
      setEntityPlacement(doc, '/win-1', { location: [2_600_002, 1_200_000, 0] });
      expect(setPlacementMoveFrame(doc, '/win-1', Math.PI / 2)).toBe(true);
    });
    expect(getPlacementMoveFrame(doc, '/win-1')?.carrierYaw).toBe(Math.PI / 2);

    // 5. Old viewer ABA overwrite: moves away then back to the EXACT noted location without updating meta -> invalidated.
    setEntityPlacement(doc, '/win-1', { location: [2_600_009, 1_200_000, 0] });
    setEntityPlacement(doc, '/win-1', { location: [2_600_002, 1_200_000, 0] });
    expect(getPlacementMoveFrame(doc, '/win-1')).toBeNull();
    expect(placementMoveFrameInvalid(doc, '/win-1')).toBe('turned');

    // Re-stamp and clear.
    setPlacementMoveFrame(doc, '/win-1', 0);
    expect(getPlacementMoveFrame(doc, '/win-1')).not.toBeNull();
    expect(placementMoveFrameInvalid(doc, '/win-1')).toBe(false);
    clearPlacementMoveFrame(doc, '/win-1');
    expect(getPlacementMoveFrame(doc, '/win-1')).toBeNull();
    expect(placementMoveFrameInvalid(doc, '/win-1')).toBe(false);
  });

  it('concurrent moves from two peers always yield matching note+location or null (#14913)', () => {
    for (const oldPeerB of [false, true]) {
      const base = createCollabDoc();
      createEntity(base, '/win-c', { ifcClass: 'IfcWindow' });
      const seed = Y.encodeStateAsUpdate(base);
      const docA = createCollabDoc();
      const docB = createCollabDoc();
      Y.applyUpdate(docA, seed);
      Y.applyUpdate(docB, seed);

      docA.transact(() => {
        setEntityPlacement(docA, '/win-c', { location: [1, 0, 0] });
        setPlacementMoveFrame(docA, '/win-c', 0);
      });
      docB.transact(() => {
        setEntityPlacement(docB, '/win-c', { location: [0, 3, 0] });
        if (!oldPeerB) setPlacementMoveFrame(docB, '/win-c', Math.PI / 2);
      });

      const updA = Y.encodeStateAsUpdate(docA);
      const updB = Y.encodeStateAsUpdate(docB);
      Y.applyUpdate(docA, updB);
      Y.applyUpdate(docB, updA);

      for (const merged of [docA, docB]) {
        const loc = getEntityPlacement(merged, '/win-c')!.location;
        const mf = getPlacementMoveFrame(merged, '/win-c');
        if (loc[0] === 1 && loc[1] === 0) {
          // Peer A won usd::xformop: either note matches A (yaw=0) or is null (never B's yaw).
          expect(mf === null || mf.carrierYaw === 0).toBe(true);
        } else {
          // Peer B won usd::xformop: if B was old, note MUST be null; if B was new, note matches B (yaw=pi/2) or null.
          expect(loc).toEqual([0, 3, 0]);
          if (oldPeerB) expect(mf).toBeNull();
          else expect(mf === null || mf.carrierYaw === Math.PI / 2).toBe(true);
        }
      }
    }
  });

  it('classifies invalidated zero-yaw notes with framed/plain divergence as turned, and stays plain after 200 moves at 2.6e6 m baseline (Astra #2 & L3-A)', () => {
    // Astra #2: carrierYaw=0 but framed=(1,-1,0) diverges from plain=(2,0,0) -> old overwrite must classify as 'turned'.
    const docDiv = createCollabDoc();
    createEntity(docDiv, '/win-div', { ifcClass: 'IfcWindow' });
    setPlacementBaseline(docDiv, '/win-div', { location: [0, 0, 0] });
    docDiv.transact(() => {
      setEntityPlacement(docDiv, '/win-div', { location: [2, 0, 0] });
      setPlacementMoveFrame(docDiv, '/win-div', 0, [1, -1, 0]);
    });
    expect(placementMoveFrameInvalid(docDiv, '/win-div')).toBe(false);
    // Old viewer adds +0.5 X without touching meta.placementMoveFrame
    setEntityPlacement(docDiv, '/win-div', { location: [2.5, 0, 0] });
    expect(getPlacementMoveFrame(docDiv, '/win-div')).toBeNull();
    expect(getPlacementMoveFrame(docDiv, '/win-div', { includeInvalid: true })?.framedMove).toEqual([1, -1, 0]);
    expect(placementMoveFrameInvalid(docDiv, '/win-div')).toBe('turned');

    // L3 Point A: 200 small moves (0.1..0.7 m) at map coordinates (2,600,000 / 1,200,000), no turn,
    // summing location and framedMove separately, then one foreign overwrite without a note -> MUST be 'plain'.
    const docFar = createCollabDoc();
    createEntity(docFar, '/wall-far', { ifcClass: 'IfcWall' });
    const bx = 2_600_000, by = 1_200_000;
    setPlacementBaseline(docFar, '/wall-far', { location: [bx, by, 0] });
    let lx = bx, ly = by, fx = 0, fy = 0;
    for (let i = 0; i < 200; i++) {
      const dx = 0.1 + ((i * 7) % 7) * 0.1;
      const dy = 0.1 + ((i * 5) % 6) * 0.1;
      lx += dx; ly += dy;
      fx += dx; fy += dy;
      docFar.transact(() => {
        setEntityPlacement(docFar, '/wall-far', { location: [lx, ly, 0] });
        setPlacementMoveFrame(docFar, '/wall-far', 0, [fx, fy, 0]);
      });
    }
    expect(getPlacementMoveFrame(docFar, '/wall-far')).not.toBeNull();
    // Foreign overwrite without a note at map coordinates
    setEntityPlacement(docFar, '/wall-far', { location: [lx + 0.5, ly, 0] });
    expect(getPlacementMoveFrame(docFar, '/wall-far')).toBeNull();
    expect(placementMoveFrameInvalid(docFar, '/wall-far')).toBe('plain');

    // Sticky null note overwritten by foreign xform-only write -> 'unknown'
    const docUnk = createCollabDoc();
    createEntity(docUnk, '/win-unk', { ifcClass: 'IfcWindow' });
    docUnk.transact(() => {
      setEntityPlacement(docUnk, '/win-unk', { location: [1.5, 0, 0] });
      setPlacementMoveFrame(docUnk, '/win-unk', 0, null);
    });
    expect(getPlacementMoveFrame(docUnk, '/win-unk')?.framedMove).toBeNull();
    expect(placementMoveFrameInvalid(docUnk, '/win-unk')).toBe(false);
    setEntityPlacement(docUnk, '/win-unk', { location: [2, 0, 0] });
    expect(getPlacementMoveFrame(docUnk, '/win-unk')).toBeNull();
    expect(placementMoveFrameInvalid(docUnk, '/win-unk')).toBe('unknown');
  });
});
