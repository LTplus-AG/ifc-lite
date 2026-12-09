/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Storey level markers on sections and elevations (issue #12707). Every test
 * enters through an export that already exists (`generateSection` /
 * `Drawing2DGenerator`, `generateFloorPlan`, `exportToSVG`, `exportToDXF`), so
 * a tree without the feature fails on an assertion, not on an import.
 */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator, generateFloorPlan, generateSection } from './drawing-generator.js';
import { createSectionConfig } from './section-config.js';
import { exportToSVG } from './svg-exporter.js';
import { exportToDXF } from './dxf-exporter.js';
import { parseDxf } from './dxf/parser.js';
import { boundsEmpty } from './math.js';
import type { DxfLineEntity, DxfTextEntity } from './dxf/types.js';
import { COMMON_SCALES, PAPER_SIZES } from './styles.js';

/** A wall-like box: x 0..12, y 99.5..109 (the section's height), z -1..1, cut by z = 0 and x = 6. */
function wall(): MeshData {
  const [x0, y0, z0, x1, y1, z1] = [0, 99.5, -1, 12, 109, 1];
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const indices = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  return { expressId: 1, ifcType: 'IfcWall', modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [1, 1, 1, 1] };
}

// Elevations in metres (unit scale already applied); the drawing frame sits
// 100 m above the model-relative one, as a model placed at height does.
const STOREYS = [
  { name: 'Ground', elevation: 0, y: 100 },
  { name: 'First', elevation: 3.1, y: 103.1 },
  { name: 'Roof', elevation: 6.15, y: 106.15 },
];

type Marking = Parameters<typeof generateSection>[3];
const section = (axis: 'x' | 'z', options: Marking = {}) =>
  generateSection([wall()], axis, axis === 'z' ? 0 : 6, { useGPU: false, mergeLines: false, ...options });
const marked = (axis: 'x' | 'z' = 'z', levelMarkerOptions = {}, levelStoreys = STOREYS) =>
  section(axis, { levelStoreys, levelMarkerOptions });
const svgOf = (d: Awaited<ReturnType<typeof section>>) =>
  exportToSVG(d, { paperSize: PAPER_SIZES.A3_LANDSCAPE, scale: COMMON_SCALES.find((s) => s.factor === 100)! });

describe('level markers', () => {
  it('puts each datum line at the storey height, labelled against the +/-0.00 storey', async () => {
    const markers = (await marked()).levelMarkers;
    expect(markers?.map((m) => m.label)).toEqual(['Ground ±0.00', 'First +3.10', 'Roof +6.15']);
    expect(markers?.map((m) => m.line.start.y)).toEqual([100, 103.1, 106.15]);
    expect(markers?.every((m) => m.line.end.y === m.line.start.y)).toBe(true);
  });

  it('is off by default: no markers, and no level layer in either export', async () => {
    const plain = await section('z');
    expect(plain.levelMarkers).toBeUndefined();
    expect(svgOf(plain)).not.toContain('level-markers');
    expect(exportToDXF(plain)).not.toContain('IFC-LEVELS');
  });

  it('spans the drawing extent and widens the bounds to hold symbol and label', async () => {
    const original = (await section('z')).bounds;
    const out = await marked();
    expect(out.levelMarkers?.length).toBe(3);
    for (const m of out.levelMarkers ?? []) {
      expect(m.line.start.x).toBeLessThan(original.min.x);
      expect(m.line.end.x).toBe(original.max.x);
    }
    expect(out.bounds.min.x).toBeLessThan(original.min.x);
    expect(out.bounds.max.y).toBeGreaterThanOrEqual(106.15);
  });

  it('holds the whole label in the bounds, not just its anchor (a storey at the drawing edge)', async () => {
    const original = (await section('z')).bounds;
    // A storey right on the bottom edge: its label is centred on the line, so
    // half the label height hangs below it.
    const out = await marked('z', {}, [{ name: 'Base', elevation: 0, y: original.min.y }]);
    const text = out.levelMarkers![0].text;
    expect(text.heightM).toBeCloseTo(0.25, 6);
    expect(out.bounds.min.y).toBeLessThanOrEqual(original.min.y - text.heightM / 2 + 1e-9);
  });

  it('uses a chosen reference storey and signs levels below it', async () => {
    const out = await marked('z', { referenceElevation: 3.1 });
    expect(out.levelMarkers?.map((m) => m.label)).toEqual(['Ground -3.10', 'First ±0.00', 'Roof +3.05']);
  });

  it('falls back to the lowest storey when none reads 0', async () => {
    const out = await marked('x', {}, [{ name: 'B', elevation: 2, y: 2 }, { name: 'A', elevation: -1, y: -1 }]);
    expect(out.levelMarkers?.map((m) => m.label)).toEqual(['A ±0.00', 'B +3.00']);
  });

  it('labels in the project length unit while the geometry stays in metres', async () => {
    const mm = await marked('z', { labelUnitScale: 0.001 });
    expect(mm.levelMarkers?.map((m) => m.label)).toEqual(['Ground ±0.00', 'First +3100.00', 'Roof +6150.00']);
    expect(mm.levelMarkers?.map((m) => m.elevation)).toEqual([0, 3.1, 6.15].map((e) => expect.closeTo(e, 9)));
    expect(mm.levelMarkers?.map((m) => m.line.start.y)).toEqual([100, 103.1, 106.15]);
    // A metre project (the default) keeps the metre label.
    expect((await marked('z', { labelUnitScale: 1 })).levelMarkers?.[1].label).toBe('First +3.10');
  });

  it('marks nothing on a plan, a custom plane or an empty storey list', async () => {
    expect((await generateFloorPlan([wall()], 100, { useGPU: false, levelStoreys: STOREYS })).levelMarkers).toBeUndefined();
    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const config = createSectionConfig('z', 0, { projectionDepth: 10, scale: 100 });
    const customPlane = { normal: { x: 0, y: 0, z: 1 }, distance: 0, origin: { x: 0, y: 0, z: 0 }, tangent: { x: 1, y: 0, z: 0 }, bitangent: { x: 0, y: 1, z: 0 } };
    const custom = await generator.generate([wall()], { ...config, plane: { ...config.plane, customPlane } }, { useGPU: false, levelStoreys: STOREYS });
    expect(custom.levelMarkers).toBeUndefined();
    expect((await marked('z', {}, [])).levelMarkers).toBeUndefined();
    expect((await marked('z', {}, [{ name: 'X', elevation: NaN, y: 0 }])).levelMarkers).toBeUndefined();
  });

  it('writes a storey name with line breaks as a one-line label in the marker, SVG and DXF', async () => {
    // #12760: jsPDF splits text on line feeds, and the label bounds hold one line of text.
    const name = '\nA\nB\r\nC\rD\u2028E\u2029F\vG\fH \n\n I\tJ\u0001K\u0085L\u0001 \u0085M\n';
    const drawing = await marked('z', {}, [{ name, elevation: 0, y: 100 }]);
    const marker = drawing.levelMarkers?.[0];
    expect(marker?.label).toBe('A B C D E F G H I J K L M ±0.00');
    expect(marker?.text.value).toBe(marker?.label);
    expect(svgOf(drawing)).toContain('>A B C D E F G H I J K L M ±0.00</text>');
    const texts = parseDxf(exportToDXF(drawing)).entities.filter((e): e is DxfTextEntity => e.kind === 'text' && e.layer === 'IFC-LEVELS');
    expect(texts.map((t) => t.text)).toEqual(['A B C D E F G H I J K L M ±0.00']);
  });

  it('folds a long run of spaces in a storey name in linear time', async () => {
    // #12760: a `\s*` on each side of the break class backtracked quadratically
    // over a run of spaces with no break in it (about 20 s for this name).
    const spaces = ' '.repeat(200_000);
    const started = performance.now();
    const drawing = await marked('z', {}, [{ name: `A${spaces}B\nC`, elevation: 0, y: 100 }]);
    const elapsed = performance.now() - started;
    expect(drawing.levelMarkers?.[0].label).toBe(`A${spaces}B C ±0.00`);
    expect(elapsed).toBeLessThan(2000);
  });

  it('writes the markers to SVG at paper-true spacing, with the label text', async () => {
    const svg = svgOf(await marked());
    expect(svg).toContain('id="level-markers"');
    expect(svg).toContain('>First +3.10</text>');
    const ys = [...svg.matchAll(/<g data-level="([^"]+)"[^>]*>\s*<line [^>]*y1="([-\d.]+)"/g)].map((m) => [m[1], Number(m[2])] as const);
    expect(ys.map(([n]) => n)).toEqual(['Ground', 'First', 'Roof']);
    // Paper Y runs against drawing Y; 1:100 is 10 mm of paper per metre.
    expect(ys[0][1] - ys[1][1]).toBeCloseTo(31, 2);
    expect(ys[1][1] - ys[2][1]).toBeCloseTo(30.5, 2);
  });

  it('writes the markers to DXF as LINEs and TEXT on IFC-LEVELS, in drawing metres', async () => {
    const doc = parseDxf(exportToDXF(await marked()));
    const lines = doc.entities.filter((e): e is DxfLineEntity => e.kind === 'line' && e.layer === 'IFC-LEVELS');
    const texts = doc.entities.filter((e): e is DxfTextEntity => e.kind === 'text' && e.layer === 'IFC-LEVELS');
    expect(texts.map((t) => t.text)).toEqual(['Ground ±0.00', 'First +3.10', 'Roof +6.15']);
    expect(texts.map((t) => t.y)).toEqual([100, 103.1, 106.15]);
    const datum = lines.filter((l) => l.y1 === l.y2 && l.x2 - l.x1 > 10).map((l) => l.y1).sort((a, b) => a - b);
    expect(datum).toEqual([100, 103.1, 106.15]);
    expect(texts[0].height).toBeCloseTo(0.25, 6);
  });

  it('keeps the label on the outer side, and upright, when an x section mirrors the sheet', async () => {
    const mirrored = await marked('x');
    expect(exportToSVG(mirrored)).toContain('text-anchor="start"');
    expect(exportToSVG(await marked('z'))).toContain('text-anchor="end"');
    const text = (d: Awaited<ReturnType<typeof section>>) =>
      parseDxf(exportToDXF(d)).entities.filter((e): e is DxfTextEntity => e.kind === 'text' && e.layer === 'IFC-LEVELS');
    const mirroredTexts = text(mirrored);
    expect(mirroredTexts.length).toBe(3);
    // Left-aligned on the mirrored sheet, and not turned half a turn over.
    expect(mirroredTexts.map((t) => [t.hAlign, t.rotationDeg])).toEqual([['left', 0], ['left', 0], ['left', 0]]);
    const plain = text(await marked('z'));
    expect(plain.map((t) => [t.hAlign, t.rotationDeg])).toEqual([['right', 0], ['right', 0], ['right', 0]]);
  });

  it('puts the markers on a drawing finished from a batch session, as generateFromSource does', async () => {
    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const config = createSectionConfig('z', 0, { projectionDepth: 10, scale: 100 });
    const levelMarkerOptions = { textMm: 3 };
    const session = generator.beginDrawing(config, { useGPU: false, mergeLines: false, levelStoreys: STOREYS, levelMarkerOptions });
    await session.addGeometry([wall()]);
    const needs = session.endGeometry();
    if (needs.depthRaster || needs.openSurfaceEntities.size > 0) session.addOcclusion([wall()]);
    const drawing = session.finish();
    expect(drawing.levelMarkers?.map((m) => m.label)).toEqual(['Ground ±0.00', 'First +3.10', 'Roof +6.15']);
    const whole = await generator.generate([wall()], config, { useGPU: false, mergeLines: false, levelStoreys: STOREYS, levelMarkerOptions });
    expect(drawing.levelMarkers).toEqual(whole.levelMarkers);
    expect(drawing.bounds).toEqual(whole.bounds);
  });

  it('keeps the symbol and label at their paper size when the sheet is exported at another scale', async () => {
    const drawing = await marked(); // built at 1:100: 3 mm symbol, 2.5 mm label
    const at = (factor: number) => {
      const svg = exportToSVG(drawing, { paperSize: PAPER_SIZES.A3_LANDSCAPE, scale: COMMON_SCALES.find((s) => s.factor === factor)! });
      const group = /<g data-level="Ground"[^>]*>([\s\S]*?)<\/g>/.exec(svg)![1];
      const lines = [...group.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/g)].map((m) => m.slice(1).map(Number));
      return { fontSize: Number(/font-size="([\d.]+)"/.exec(group)![1]), symbolMm: Math.abs(lines[1][0] - lines[1][2]), datum: lines[0] };
    };
    for (const factor of [100, 200, 50]) {
      const { fontSize, symbolMm, datum } = at(factor);
      expect(fontSize, `1:${factor}`).toBeCloseTo(2.5, 3);
      expect(symbolMm, `1:${factor}`).toBeCloseTo(3, 3);
      // The datum line still starts at the symbol's outer edge and runs across the drawing.
      expect(Math.abs(datum[2] - datum[0]), `1:${factor}`).toBeGreaterThan(1.5);
    }
  });

  it('aligns the DXF label away from the drawing under a coordinateTransform that turns the sheet', async () => {
    const turned = parseDxf(exportToDXF(await marked('z'), { coordinateTransform: (p) => ({ x: -p.x, y: -p.y }) }))
      .entities.filter((e): e is DxfTextEntity => e.kind === 'text' && e.layer === 'IFC-LEVELS');
    expect(turned.length).toBe(3);
    // Drawing -X (away from the drawing) is output +X: the text hangs from its left and still reads upright.
    expect(turned.map((t) => [t.hAlign, t.rotationDeg])).toEqual([['left', 0], ['left', 0], ['left', 0]]);
  });

  it('offsets the symbol apex in paper mm at 1:500 so it never encroaches into the drawing', async () => {
    const scale500 = { name: '1:500', factor: 500, useCase: '' };
    for (const axis of ['z', 'x'] as const) {
      const drawing = await marked(axis); // built at 1:100: 3 mm symbol
      const svg = exportToSVG(drawing, { paperSize: PAPER_SIZES.A3_LANDSCAPE, scale: scale500 });
      const cutGroup = /<g id="cut-lines"[^>]*>([\s\S]*?)<\/g>/.exec(svg)![1];
      const cutXs = [...cutGroup.matchAll(/<line x1="([-\d.]+)"[^>]*x2="([-\d.]+)"/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
      const drawingMinX = Math.min(...cutXs);
      const drawingMaxX = Math.max(...cutXs);
      const levelGroup = /<g data-level="Ground"[^>]*>([\s\S]*?)<\/g>/.exec(svg)![1];
      const lines = [...levelGroup.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/g)].map((m) => m.slice(1).map(Number));
      // lines[1] is [left, right], lines[2] is [right, apex]
      const symbolMinX = Math.min(lines[1][0], lines[1][2]);
      const symbolMaxX = Math.max(lines[1][0], lines[1][2]);
      const apexX = lines[2][2];
      expect(symbolMaxX - symbolMinX, axis).toBeCloseTo(3, 3);
      if (axis === 'z') {
        expect(apexX, axis).toBeCloseTo(drawingMinX - 3, 2);
        expect(symbolMaxX, axis).toBeCloseTo(drawingMinX - 1.5, 2);
        expect(symbolMaxX, axis).toBeLessThan(drawingMinX);
      } else {
        expect(apexX, axis).toBeCloseTo(drawingMaxX + 3, 2);
        expect(symbolMinX, axis).toBeCloseTo(drawingMaxX + 1.5, 2);
        expect(symbolMinX, axis).toBeGreaterThan(drawingMaxX);
      }
    }
  });

  const makeBox = (x1: number, y1: number, axis: 'z' | 'x' = 'z'): MeshData => {
    const [x0, bx1, y0, z0, z1] = axis === 'z' ? [0, x1, 0, -1, 1] : [-1, 1, 0, 0, x1];
    const positions = new Float32Array([x0, y0, z0, bx1, y0, z0, bx1, y1, z0, x0, y1, z0, x0, y0, z1, bx1, y0, z1, bx1, y1, z1, x0, y1, z1]);
    const indices = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
    return { expressId: 1, ifcType: 'IfcWall', modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [1, 1, 1, 1] };
  };

  it('fits paper-space level markers inside the sheet and requested padding on tall and wide sections', async () => {
    const scale100 = COMMON_SCALES.find((s) => s.factor === 100)!;
    const paper = PAPER_SIZES.A3_LANDSCAPE;

    const assertFits = (svg: string, padding: number, tag: string) => {
      const layer = /<g id="level-markers"[^>]*>([\s\S]*?)\n  <\/g>/.exec(svg)![1];
      const lineMatches = [...layer.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/g)];
      expect(lineMatches.length, `${tag} marker lines`).toBeGreaterThanOrEqual(4);
      for (const [, x1s, y1s, x2s, y2s] of lineMatches) {
        for (const x of [Number(x1s), Number(x2s)]) {
          expect(x, `${tag} line x`).toBeGreaterThanOrEqual(padding - 1e-3);
          expect(x, `${tag} line x`).toBeLessThanOrEqual(paper.width - padding + 1e-3);
        }
        for (const y of [Number(y1s), Number(y2s)]) {
          expect(y, `${tag} line y`).toBeGreaterThanOrEqual(padding - 1e-3);
          expect(y, `${tag} line y`).toBeLessThanOrEqual(paper.height - padding + 1e-3);
        }
      }
      const textMatches = [...layer.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"[^>]*font-size="([\d.]+)"[^>]*text-anchor="(start|end)"[^>]*>([^<]+)<\/text>/g)];
      expect(textMatches.length, `${tag} marker texts`).toBeGreaterThanOrEqual(1);
      for (const [, xs, ys, fs, anchor, text] of textMatches) {
        const [x, y, fontSize] = [Number(xs), Number(ys), Number(fs)];
        expect(fontSize, `${tag} font-size`).toBeCloseTo(2.5, 3);
        expect(y - fontSize / 2, `${tag} text top`).toBeGreaterThanOrEqual(padding - 1e-3);
        expect(y + fontSize / 2, `${tag} text bottom`).toBeLessThanOrEqual(paper.height - padding + 1e-3);
        const width = text.length * fontSize * 0.6;
        const textMinX = anchor === 'end' ? x - width : x;
        const textMaxX = anchor === 'end' ? x : x + width;
        expect(textMinX, `${tag} text left`).toBeGreaterThanOrEqual(padding - 1e-3);
        expect(textMaxX, `${tag} text right`).toBeLessThanOrEqual(paper.width - padding + 1e-3);
      }
      const firstGroup = /<g data-level="[^"]+"[^>]*>([\s\S]*?)<\/g>/.exec(layer)![1];
      const firstLines = [...firstGroup.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/g)].map((m) => m.slice(1).map(Number));
      expect(Math.abs(firstLines[1][0] - firstLines[1][2]), `${tag} symbol mm`).toBeCloseTo(3, 3);
    };

    // Tall section (y = 0..1000 m) with storeys at top and bottom.
    const tall = await generateSection([makeBox(12, 1000)], 'z', 0, {
      useGPU: false,
      mergeLines: false,
      levelStoreys: [
        { name: 'Base', elevation: 0, y: 0 },
        { name: 'Roof', elevation: 1000, y: 1000 },
      ],
    });
    for (const padding of [0, 20]) {
      assertFits(exportToSVG(tall, { paperSize: paper, scale: scale100, padding }), padding, `tall padding=${padding}`);
    }

    // Wide section (x = 0..2000 m) so the fixed-mm label overhang must fit horizontally.
    const wide = await generateSection([makeBox(2000, 10)], 'z', 0, {
      useGPU: false,
      mergeLines: false,
      levelStoreys: [{ name: 'Ground Floor', elevation: 0, y: 0 }],
    });
    for (const padding of [0, 20]) {
      assertFits(exportToSVG(wide, { paperSize: paper, scale: scale100, padding }), padding, `wide padding=${padding}`);
    }

    // Section created at 1:100 and exported at 1:200 (72 m wide -> 360 mm at 1:200):
    // keeps the exact 3 mm symbol / 2.5 mm label physical size and fits the full label inside padding.
    const scale200 = COMMON_SCALES.find((s) => s.factor === 200)!;
    const section72 = await generateSection([makeBox(72, 10)], 'z', 0, {
      useGPU: false,
      mergeLines: false,
      levelStoreys: [{ name: 'Ground Floor', elevation: 0, y: 0 }],
    });
    for (const padding of [0, 20]) {
      assertFits(exportToSVG(section72, { paperSize: paper, scale: scale200, padding }), padding, `1:100->1:200 padding=${padding}`);
    }

    // Infeasible fixed paper-mm extent (padding=1000 clamps usable area to 1 mm < 3.85 mm marker):
    // warns explicitly rather than silently discarding the margin constraint, and still emits valid SVG.
    const warns: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(' ')); };
    try {
      const svg = exportToSVG(section72, { paperSize: paper, scale: scale100, padding: 1000 });
      expect(svg).toContain('id="level-markers"');
      expect(warns.some((w) => w.includes('Fixed paper-mm level-marker extent'))).toBe(true);
    } finally {
      console.warn = origWarn;
    }
  });

  it('keeps wide all-W level labels inside the paper bounds on both front and side axes', async () => {
    const paper = PAPER_SIZES.A3_LANDSCAPE;
    const scale100 = COMMON_SCALES.find((s) => s.factor === 100)!;
    const padding = 20;
    const cases = [
      // Actual Arial/Helvetica AFM advances: 'W' = 0.944 em, '©' = 0.737 em, '¼' = 0.834 em.
      { name: 'W'.repeat(40), charEm: 0.944 },
      { name: '©'.repeat(40), charEm: 0.737 },
      { name: '¼'.repeat(40), charEm: 0.834 },
    ];
    for (const { name, charEm } of cases) {
      const actualWidthMm = (40 * charEm + 3.08) * 2.5;
      for (const axis of ['z', 'x'] as const) {
        const drawing = await generateSection([makeBox(35, 10, axis)], axis, 0, {
          useGPU: false,
          mergeLines: false,
          levelStoreys: [{ name, elevation: 0, y: 0 }],
        });
        const svg = exportToSVG(drawing, { paperSize: paper, scale: scale100, padding });
        const layer = /<g id="level-markers"[^>]*>([\s\S]*?)<\/g>\s*<\/svg>/.exec(svg)![1];
        const text = /<text x="([-\d.]+)" y="([-\d.]+)"[^>]*font-size="([\d.]+)"[^>]*text-anchor="(start|end)"[^>]*>([^<]+)<\/text>/.exec(layer)!;
        const x = Number(text[1]);
        const anchor = text[4];
        const minX = anchor === 'end' ? x - actualWidthMm : x;
        const maxX = anchor === 'end' ? x : x + actualWidthMm;
        expect(minX, `${axis} ${name[0]} label left`).toBeGreaterThanOrEqual(padding - 1e-3);
        expect(maxX, `${axis} ${name[0]} label right`).toBeLessThanOrEqual(paper.width - padding + 1e-3);
      }
    }
  });

  it('keeps level markers clear of the title block when showTitleBlock is enabled', async () => {
    const paper = PAPER_SIZES.A3_LANDSCAPE;
    const scale100 = COMMON_SCALES.find((s) => s.factor === 100)!;
    // Mirrored ('x' axis) 30 x 24 m section at 1:100 on A3: without excluding the title block,
    // the y=0 label lands inside the title block rectangle (x=230..410, y=237..287).
    const drawing = await generateSection([makeBox(30, 24, 'x')], 'x', 0, {
      useGPU: false,
      mergeLines: false,
      levelStoreys: [
        { name: 'Ground', elevation: 0, y: 0 },
        { name: 'Roof', elevation: 24, y: 24 },
      ],
    });
    const svgWithTitle = exportToSVG(drawing, { paperSize: paper, scale: scale100, padding: 20, showTitleBlock: true });
    const titleBlockTop = paper.height - 60;
    const layer = /<g id="level-markers"[^>]*>([\s\S]*?)<\/g>\s*<g id="title-block"/.exec(svgWithTitle)?.[1];
    expect(layer, 'expected level-markers layer before title-block').toBeDefined();
    const lines = [...layer!.matchAll(/<line[^>]*y1="([-\d.]+)"[^>]*y2="([-\d.]+)"/g)];
    const texts = [...layer!.matchAll(/<text[^>]*y="([-\d.]+)"[^>]*font-size="([\d.]+)"[^>]*>([^<]+)<\/text>/g)];
    expect(lines.length).toBeGreaterThanOrEqual(8);
    expect(texts.map((m) => m[3])).toEqual(['Ground ±0.00', 'Roof +24.00']);
    for (const [, y1s, y2s] of lines) {
      expect(Number(y1s)).toBeLessThan(titleBlockTop);
      expect(Number(y2s)).toBeLessThan(titleBlockTop);
    }
    for (const [, ys, fs] of texts) {
      expect(Number(ys) + Number(fs) / 2).toBeLessThan(titleBlockTop);
    }

    // With showTitleBlock disabled, the existing full-height fit is preserved (bottom marker sits below titleBlockTop).
    const svgPlain = exportToSVG(drawing, { paperSize: paper, scale: scale100, padding: 20, showTitleBlock: false });
    const plainLayer = /<g id="level-markers"[^>]*>([\s\S]*?)<\/g>\s*<\/svg>/.exec(svgPlain)![1];
    const groundTextY = Number(/<text[^>]*y="([-\d.]+)"[^>]*>Ground ±0\.00<\/text>/.exec(plainLayer)![1]);
    expect(groundTextY).toBeGreaterThan(titleBlockTop);
  });

  it('fits paper exports using geometry-only bounds rather than generation-scale marker padding', async () => {
    const paper = PAPER_SIZES.A3_LANDSCAPE;
    const scale50 = COMMON_SCALES.find((s) => s.factor === 50)!;
    // 12 m wide section generated at 1:1000: widened drawing.bounds extends ~26 m left of model,
    // but at 1:50 on A3 (380 mm printable width) geometry (240 mm) + paper marker (~26 mm) fits un-clamped!
    const drawing = await new Drawing2DGenerator().generate(
      [makeBox(12, 6)],
      createSectionConfig('z', 0, { scale: 1000 }),
      {
        useGPU: false,
        mergeLines: false,
        levelStoreys: [{ name: 'Level 1', elevation: 0, y: 0 }],
      },
    );
    // Metre-based drawing.bounds stays widened for direct/DXF consumers.
    expect(drawing.bounds.min.x).toBeLessThan(-20);
    expect(drawing.geometryBounds?.min.x).toBeCloseTo(0, 6);
    expect(drawing.geometryBounds?.max.x).toBeCloseTo(12, 6);

    const svg = exportToSVG(drawing, { paperSize: paper, scale: scale50, padding: 20 });
    const layer = /<g id="level-markers"[^>]*>([\s\S]*?)<\/g>\s*<\/svg>/.exec(svg)![1];
    const datumLine = /<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/.exec(layer)!;
    // Datum runs from edge - 4.5 mm to edge + 12 m * 20 mm/m (240 mm) -> total span 244.5 mm at exact 1:50!
    const datumSpanMm = Math.abs(Number(datumLine[3]) - Number(datumLine[1]));
    expect(datumSpanMm).toBeCloseTo(244.5, 1);
  });
  it('keeps a marker without paperMm on the paper when geometry bounds leave its metre extent out', async () => {
    const generated = await marked();
    const geometryBounds = generated.geometryBounds!;
    expect(geometryBounds.max.x - geometryBounds.min.x).toBeCloseTo(12, 6);
    // Assembled outside `withLevelMarkers`: no paper sizes, datum reaching 30 m left of the section.
    const levelMarkers = generated.levelMarkers!.map(({ paperMm: _paperMm, ...m }) => ({
      ...m,
      line: { start: { x: -30, y: m.line.start.y }, end: m.line.end },
    }));
    const svg = svgOf({ ...generated, levelMarkers });
    const layer = /<g id="level-markers"[^>]*>([\s\S]*?)<\/g>\s*<\/svg>/.exec(svg)![1];
    const xs = [...layer.matchAll(/x[12]?="([-\d.]+)"/g)].map((m) => Number(m[1]));
    expect(xs.length).toBeGreaterThan(0);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThanOrEqual(PAPER_SIZES.A3_LANDSCAPE.width);
  });
  it('marks nothing when the cut holds nothing, rather than writing infinite coordinates', async () => {
    // z = 50 misses the wall (z -1..1): nothing is cut, the bounds stay empty.
    const empty = await generateSection([wall()], 'z', 50, { useGPU: false, mergeLines: false, levelStoreys: STOREYS });
    expect(Number.isFinite(empty.bounds.min.x)).toBe(false);
    expect(empty.levelMarkers).toBeUndefined();
    expect(empty.geometryBounds).toBeUndefined();
  });

  it('marks nothing when the anchor bounds it is given are empty', async () => {
    const drawing = await marked('z', { anchorBounds: boundsEmpty() });
    expect(drawing.levelMarkers).toBeUndefined();
    expect(drawing.bounds).toEqual((await section('z')).bounds);
  });
});
