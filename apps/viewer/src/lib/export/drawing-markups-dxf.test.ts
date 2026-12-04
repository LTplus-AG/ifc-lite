/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { exportToDXF, parseDxf, DEFAULT_SECTION_CONFIG, type Drawing2D, type DxfEntity, type Point2D, type SectionPlaneConfig } from '@ifc-lite/drawing-2d';
import { markupsDxf } from './drawing-markups-dxf';

function exportNote(plane: SectionPlaneConfig, coordinateTransform: (p: Point2D) => Point2D): DxfEntity[] {
  const drawing = {
    config: { ...DEFAULT_SECTION_CONFIG, plane }, lines: [], cutPolygons: [], projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
  } as unknown as Drawing2D;
  const note = { id: 'n', position: { x: 3, y: 4 }, text: 'A\nB', fontSize: 14, color: '#000000', backgroundColor: '#ffffff', borderColor: '#000000' };
  const markups = markupsDxf({ areas: [], texts: [note], clouds: [] }, drawing, 100, coordinateTransform);
  return parseDxf(exportToDXF(drawing, { coordinateTransform, ...markups })).entities.filter(e => e.layer === 'MARKUP-TEXT');
}

/** The box hangs right and down from its anchor and its lines read left to right, top to bottom. */
function assertReadsOnPaper(entities: DxfEntity[], anchor: Point2D, label: string, height = 0.25): void {
  const box = entities.find(e => e.kind === 'polyline');
  assert.ok(box?.kind === 'polyline', label);
  const xs = box.vertices.map(v => v.x), ys = box.vertices.map(v => v.y);
  assert.ok(Math.abs(Math.min(...xs) - anchor.x) < 1e-9 && Math.abs(Math.max(...ys) - anchor.y) < 1e-9, `${label}: anchored top-left`);
  const [a, b] = entities.filter(e => e.kind === 'text').map(e => { assert.ok(e.kind === 'text'); return e; });
  assert.ok(a.text === 'A' && b.text === 'B' && a.y > b.y && a.rotationDeg === 0 && a.x > anchor.x, `${label}: lines`);
  assert.ok(Math.abs(a.height - height) < 1e-9, `${label}: height`);
}

it('a text box reads on paper whatever the output transform mirrors, rotates or scales (#12678)', () => {
  const section: SectionPlaneConfig = { axis: 'z', position: 0, flipped: false };
  const plan: SectionPlaneConfig = { axis: 'y', position: 0, flipped: false };
  // A front section: drawing Y is height and the DXF keeps it.
  assertReadsOnPaper(exportNote(section, p => p), { x: 3, y: 4 }, 'section');
  // A flipped plan written in world coordinates mirrors X; the box still grows to the right.
  assertReadsOnPaper(exportNote({ ...plan, flipped: true }, p => ({ x: -p.x, y: p.y })), { x: -3, y: -4 }, 'flipped plan');
  assertReadsOnPaper(exportNote(section, p => ({ x: p.x, y: -p.y })), { x: 3, y: -4 }, 'Y mirror');
  // A map grid turned half a turn (XAxisAbscissa -1).
  assertReadsOnPaper(exportNote(plan, p => ({ x: -p.x, y: -p.y })), { x: -3, y: 4 }, 'half turn');
  // A map scale: the glyphs grow with the box.
  assertReadsOnPaper(exportNote(section, p => ({ x: 3 * p.x, y: 3 * p.y })), { x: 9, y: 12 }, 'scaled', 0.75);
});
