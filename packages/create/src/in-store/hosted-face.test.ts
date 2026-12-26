/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { StepExporter } from '@ifc-lite/export';
import { IfcParser } from '@ifc-lite/parser';
import { meshWallSession, prismMesh } from './mesh-wall-fixture.oracle.js';
import { addHostedElementInStore } from './hosted-element.js';
import { editHostedElementInStore } from './hosted-element-edit.js';
import { readHostedFill } from './hosted-fill-read.js';
import { AnchorEntityReader } from './resolve-anchor.js';
import { localBodyExtent } from './resolve-host.js';
import { applyFrame, placementInAncestor, refId } from './host-geometry-frame.js';

const WALL = 1222;
type Point = [number, number];

for (const millimetres of [false, true]) {
  it('matches the actual wall face, cut and filling after STEP export at every turn (#15254) ' + (millimetres ? 'mm' : 'm'), async () => {
    const k = millimetres ? 1000 : 1;
    const angles = new Set([...Array.from({ length: 72 }, (_, i) => i * 5), .3, 44.99, 89.97, 179.6, 359]);
    for (const degrees of angles) {
      const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      const xy = (x: number, y: number): Point => [x * c - y * s, x * s + y * c];
      const depth = millimetres ? .32 : .17;
      const ring = [xy(0, 0), xy(8, 0), xy(8, depth), xy(0, depth)];
      const mesh = prismMesh(ring, 0, 3, 'tri', { scale: k });
      const { store, editor, view } = await meshWallSession('tri', mesh, { millimetres });
      const placements = (['door', 'window', 'opening'] as const).map((kind, i) => {
        const x = 2 + 2 * i, point = xy(x, 0), Sill = i === 0 ? 0 : .8;
        const Offset = (c < -1e-10 || (Math.abs(c) <= 1e-10 && s < 0)) ? -x : x;
        const params = { Offset, WallFace: { point, normal: [-s, c] as Point }, Width: .9, Height: 2, Sill };
        return { ...addHostedElementInStore(store, editor, WALL, { kind, params }), x, Sill };
      });
      const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
      const loaded = await new IfcParser().parseColumnar(new Uint8Array(step).buffer, { disableWorkerScan: true });
      const reader = new AnchorEntityReader(loaded);
      const placement = (id: number) => refId(reader.entity(id)!.attributes[5])!;
      for (const { expressId, openingId, x, Sill } of placements) {
        expect(readHostedFill(loaded, expressId)?.hostId).toBe(WALL);
        const cut = placementInAncestor(reader, placement(openingId), placement(WALL))!;
        const bounds = localBodyExtent(loaded, openingId)!;
        expect(Math.abs(cut.x[0] * c + cut.x[1] * s)).toBeCloseTo(1, 7);
        expect(cut.o[2] / k).toBeCloseTo(Sill, 7);
        const faces = [bounds.min[2], bounds.max[2]].map(z => {
          const p = applyFrame(cut, [0, 0, z]);
          expect((p[0] * c + p[1] * s) / k).toBeCloseTo(x, 6);
          return (p[1] * c - p[0] * s) / k;
        });
        expect(Math.min(...faces)).toBeCloseTo(-.05, 6);
        expect(Math.max(...faces)).toBeCloseTo(depth + .05, 6);
        if (openingId === expressId) continue;
        const fill = placementInAncestor(reader, placement(expressId), placement(WALL))!;
        expect(Math.abs(fill.x[0] * c + fill.x[1] * s)).toBeCloseTo(1, 7);
        expect(fill.z[2]).toBeCloseTo(1, 7);
        expect((fill.o[1] * c - fill.o[0] * s) / k).toBeCloseTo(depth / 2, 6);
      }
    }
  }, 60000);
}

it('keeps adjacent diagonal cuts separate and resizes in the opening frame (#15254)', async () => {
  const xy = (x: number, y: number): Point => [(x - y) * Math.SQRT1_2, (x + y) * Math.SQRT1_2];
  const ring = [xy(0, 0), xy(8, 0), xy(8, .3), xy(0, .3)];
  const { store, editor, view } = await meshWallSession('tri', prismMesh(ring, 0, 3, 'tri'));
  const door = (Offset: number) => addHostedElementInStore(store, editor, WALL, { kind: 'door', params: { Offset, Width: .9, Height: 2 } });
  const first = door(2);
  door(3);
  expect(() => door(3.8)).toThrow(/overlaps/);
  const moved = editHostedElementInStore(store, editor, first.expressId, { Offset: 5, OverallWidth: 1.2, OverallHeight: 2.1, Sill: .1 });
  expect(moved.hostId).toBe(WALL);
  expect(moved.offset).toBeCloseTo(5, 7);
  const bounds = localBodyExtent(store, first.openingId, view)!;
  expect(bounds.max[0] - bounds.min[0]).toBeCloseTo(1.2, 7);
  expect(bounds.max[1] - bounds.min[1]).toBeCloseTo(2.1, 7);
  expect(bounds.max[2] - bounds.min[2]).toBeCloseTo(.4, 7);
});

it('a window slides around a curve and keeps its new tangent under a rotated copy (#15254)', async () => {
  const { copyBatchInStore } = await import('./copy-batch.js');
  const arc = (r: number) => Array.from({ length: 61 }, (_, i): Point => {
    const a = i * Math.PI / 90;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const ring = [...arc(5), ...arc(4.8).reverse()];
  const { store, editor, view } = await meshWallSession('poly', prismMesh(ring, 0, 3, 'poly'));
  const placed = addHostedElementInStore(store, editor, WALL, { kind: 'window', params: {
    Width: .9, Height: 1.2, Sill: .9, Offset: 0, WallFace: { point: arc(5)[15] },
  } });
  const moved = editHostedElementInStore(store, editor, placed.expressId, { WallFace: { point: arc(5)[30] } });
  editHostedElementInStore(store, editor, placed.expressId, { OverallWidth: 1.1, Sill: .8 });
  const [copy] = copyBatchInStore(store, editor, [WALL], [{ turn: .37, offset: [10, 0, 0] }]);
  const reader = new AnchorEntityReader(store, view);
  const placement = (id: number) => refId(reader.entity(id)!.attributes[5])!;
  for (const [host, id] of [[WALL, moved.openingId], [copy.copyId, copy.openingIds[0]]]) {
    expect(readHostedFill(store, id, view)?.hostId).toBe(host);
    const frame = placementInAncestor(reader, placement(id), placement(host))!;
    expect(frame.x[0]).toBeCloseTo(Math.sqrt(3) / 2, 7);
    expect(frame.x[1]).toBeCloseTo(-.5, 7);
    expect(frame.o[2]).toBeCloseTo(.8, 7);
    expect(Math.hypot(frame.o[0], frame.o[1])).toBeCloseTo(5.05, 6);
  }
});

it('keeps a mirrored mesh cut aligned through site, building, storey and wall turns (#15254)', async () => {
  const a = .31, c = Math.cos(a), s = Math.sin(a);
  const xy = (x: number, y: number): Point => [x * c - y * s, x * s + y * c];
  const ring = [xy(0, 0), xy(6, 0), xy(6, .2), xy(0, .2)];
  const { store, editor, view } = await meshWallSession('tri', prismMesh(ring, 0, 3, 'tri'), {
    mappedMirror: true,
    extraStep: step => [51, 57, 63].reduce((text, id, i) => {
      const angle = (i + 1) * .11;
      return text.replace(new RegExp('^#' + id + '=.*$', 'm'), `#${id}=IFCDIRECTION((${Math.cos(angle)},${Math.sin(angle)},0.));`);
    }, step),
  });
  const door = addHostedElementInStore(store, editor, WALL, { kind: 'door', params: {
    Width: .9, Height: 2, Offset: 3, WallFace: { point: [3 * c, -3 * s] },
  } });
  for (const angle of [0, .45]) {
    if (angle) {
      editor.setPositionalAttribute(1233, 0, [Math.cos(angle), Math.sin(angle), 0]);
      editor.setPositionalAttribute(1231, 0, [10, 3, 0]);
    }
    const reader = new AnchorEntityReader(store, view);
    for (const id of [door.expressId, door.openingId]) {
      const frame = placementInAncestor(reader, refId(reader.entity(id)!.attributes[5])!, null)!;
      const turn = .66 + angle - a;
      expect(frame.x[0]).toBeCloseTo(Math.cos(turn), 7);
      expect(frame.x[1]).toBeCloseTo(Math.sin(turn), 7);
      const x = frame.o[0] - (angle ? 10 * Math.cos(.66) - 3 * Math.sin(.66) : 0);
      const y = frame.o[1] - (angle ? 10 * Math.sin(.66) + 3 * Math.cos(.66) : 0);
      expect(x * Math.cos(turn) + y * Math.sin(turn)).toBeCloseTo(3, 7);
      expect(y * Math.cos(turn) - x * Math.sin(turn)).toBeCloseTo(id === door.expressId ? -.1 : .05, 7);
    }
  }
});
