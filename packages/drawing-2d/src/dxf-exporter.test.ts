/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DXF exporter tests (issue #1861). Mirrors `svg-exporter.test.ts`'s fixture
 * style so the two exporters are exercised against comparable input.
 */

import { describe, expect, it, vi } from 'vitest';
import { exportToDXF, isDxfDimensionExportable } from './dxf-exporter.js';
import { parseDxf } from './dxf/parser.js';
import { cssToAci } from './dxf/aci-colors.js';
import { LINE_STYLES } from './styles.js';
import {
  DEFAULT_SECTION_CONFIG,
  type Drawing2D,
  type DrawingLine,
  type DrawingPolygon,
  type SectionPlaneConfig,
} from './types.js';
import type { DxfUnderlay } from './dxf/types.js';
import type { DxfLineEntity, DxfPolylineEntity, DxfTextEntity } from './dxf/types.js';

/** `DEFAULT_SECTION_CONFIG` omits `plane`; a horizontal plan cut stands in for it. */
const PLAN_PLANE: SectionPlaneConfig = { axis: 'z', position: 0, flipped: false };

const emptyDrawing = (): Drawing2D => ({
  config: { ...DEFAULT_SECTION_CONFIG, plane: PLAN_PLANE, scale: 100 },
  lines: [],
  cutPolygons: [],
  projectionPolygons: [],
  bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
  stats: {
    cutLineCount: 0,
    projectionLineCount: 0,
    hiddenLineCount: 0,
    silhouetteLineCount: 0,
    polygonCount: 0,
    totalTriangles: 0,
    processingTimeMs: 0,
  },
});

/** A real plan cut (`y`): drawing Y is render z, IFC south, so `exportToDXF` writes it negated, north-up. */
const planDrawing = (): Drawing2D => ({ ...emptyDrawing(), config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 0, flipped: false }, scale: 100 } });

function makeLine(overrides: Partial<DrawingLine> = {}): DrawingLine {
  return {
    line: { start: { x: 0, y: 0 }, end: { x: 5, y: 0 } },
    category: 'cut',
    visibility: 'visible',
    entityId: 1,
    ifcType: 'IfcWall',
    modelIndex: 0,
    depth: 0,
    ...overrides,
  };
}

function makePolygon(overrides: Partial<DrawingPolygon> = {}): DrawingPolygon {
  return {
    polygon: { outer: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }], holes: [] },
    entityId: 2,
    ifcType: 'IfcWall',
    modelIndex: 0,
    isCut: true,
    ...overrides,
  };
}

const underlay = (): DxfUnderlay => ({
  name: 'site.dxf',
  unitScale: 1,
  skipped: {},
  warnings: [],
  bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
  layers: [
    {
      name: 'ANNO',
      color: '#112233',
      visible: true,
      fills: [],
      paths: [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }],
      texts: [
        { position: { x: 5, y: 5 }, text: 'Label', height: 2, dirX: 1, dirY: 0, align: 'left', valign: 'baseline' },
      ],
    },
  ],
});

describe('DXF entity colour is BYLAYER unless it differs from its layer (#12667)', () => {
  it('writes lines whose colour is their layer colour BYLAYER, and keeps the layer colour in the table', () => {
    const drawing = emptyDrawing();
    drawing.lines = [
      makeLine({ category: 'cut', line: { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } } }),
      makeLine({ category: 'hidden', visibility: 'hidden', line: { start: { x: 0, y: 1 }, end: { x: 1, y: 1 } } }),
    ];
    const doc = parseDxf(exportToDXF(drawing));
    expect(doc.entities.map(e => e.colorNumber)).toEqual([256, 256]);
    expect(doc.layers.get('IFC-CUT')?.colorNumber).toBe(7);
    expect(doc.layers.get('IFC-HIDDEN')?.colorNumber).toBe(252);
  });

  it('writes group 62 only for a hatch boundary whose stroke differs from the fill layer', () => {
    const drawing = emptyDrawing();
    const ring = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }];
    drawing.cutPolygons = [
      makePolygon({ ifcType: 'IfcWall', polygon: { outer: ring, holes: [] } }),
      makePolygon({ ifcType: 'IfcSlab', polygon: { outer: ring.map(p => ({ x: p.x + 5, y: p.y })), holes: [] } }),
    ];
    const doc = parseDxf(exportToDXF(drawing));
    // IfcWall strokes #000000 (ACI 7), unlike the #666666 fill layer; IfcSlab strokes #666666.
    expect(doc.layers.get('IFC-FILL')?.colorNumber).toBe(cssToAci('#666666'));
    expect(doc.entities.filter(e => e.kind === 'polyline').map(e => e.colorNumber)).toEqual([7, 256]);
  });
});

describe('DXFExporter', () => {
  it('produces parseable DXF (R12, no $INSUNITS) stating metres in the leading comment', () => {
    const dxf = exportToDXF(emptyDrawing());
    expect(dxf).toMatch(/^999\n.*metres/);
    expect(dxf).toContain('$ACADVER\n1\nAC1009');
    const doc = parseDxf(dxf);
    expect(doc.entities).toHaveLength(0);
  });

  it('writes each drawing line as a LINE on its category layer', () => {
    const drawing = emptyDrawing();
    drawing.lines = [
      makeLine({ category: 'cut', line: { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } } }),
      makeLine({ category: 'hidden', visibility: 'hidden', line: { start: { x: 0, y: 1 }, end: { x: 1, y: 1 } } }),
    ];
    const doc = parseDxf(exportToDXF(drawing));
    const lines = doc.entities.filter((e): e is DxfLineEntity => e.kind === 'line');
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => l.layer).sort()).toEqual(['IFC-CUT', 'IFC-HIDDEN']);
  });

  it('omits hidden lines when showHiddenLines is false', () => {
    const drawing = emptyDrawing();
    drawing.lines = [makeLine({ category: 'hidden', visibility: 'hidden' })];
    const doc = parseDxf(exportToDXF(drawing, { showHiddenLines: false }));
    expect(doc.entities).toHaveLength(0);
  });

  it('routes visibility-hidden lines onto the dashed IFC-HIDDEN layer regardless of category (PR #1871 review)', () => {
    // Hidden-line removal / construction projection can mark a projection or
    // silhouette edge `visibility: 'hidden'` without changing its category.
    // The canvas and SVG exporters render every such line dashed; the DXF
    // export must not leave them solid on the CONTINUOUS category layer.
    const drawing = emptyDrawing();
    drawing.lines = [
      makeLine({ category: 'projection', visibility: 'hidden', line: { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } } }),
      makeLine({ category: 'silhouette', visibility: 'hidden', line: { start: { x: 0, y: 1 }, end: { x: 1, y: 1 } } }),
      makeLine({ category: 'projection', visibility: 'visible', line: { start: { x: 0, y: 2 }, end: { x: 1, y: 2 } } }),
    ];
    const dxf = exportToDXF(drawing);
    const doc = parseDxf(dxf);
    const lines = doc.entities.filter((e): e is DxfLineEntity => e.kind === 'line');
    expect(lines.map((l) => l.layer).sort()).toEqual(['IFC-HIDDEN', 'IFC-HIDDEN', 'IFC-PROJECTION']);
    // The layer they land on must actually be dashed, and the DASHED LTYPE
    // referenced must be declared in TABLES (R12 readers reject a layer
    // referencing an undeclared linetype).
    expect(dxf).toMatch(/IFC-HIDDEN\n70\n0\n62\n\d+\n6\nDASHED/);
    expect(dxf).toMatch(/0\nLTYPE\n2\nDASHED\n/);
    // The category layer the hidden lines were diverted from stays CONTINUOUS.
    expect(dxf).toMatch(/IFC-PROJECTION\n70\n0\n62\n\d+\n6\nCONTINUOUS/);
  });

  it('still omits visibility-hidden non-hidden-category lines when showHiddenLines is false', () => {
    const drawing = emptyDrawing();
    drawing.lines = [makeLine({ category: 'projection', visibility: 'hidden' })];
    const doc = parseDxf(exportToDXF(drawing, { showHiddenLines: false }));
    expect(doc.entities).toHaveLength(0);
  });

  it('writes the DASHED linetype for the hidden layer', () => {
    const drawing = emptyDrawing();
    drawing.lines = [makeLine({ category: 'hidden', visibility: 'hidden' })];
    const dxf = exportToDXF(drawing);
    expect(dxf).toContain('2\nIFC-HIDDEN\n70\n0\n62\n');
    expect(dxf).toMatch(/IFC-HIDDEN\n70\n0\n62\n\d+\n6\nDASHED/);
  });

  it('represents cut polygons as closed POLYLINE boundaries (hatch-as-boundary, no HATCH entity)', () => {
    const drawing = emptyDrawing();
    drawing.cutPolygons = [makePolygon()];
    const dxf = exportToDXF(drawing);
    expect(dxf).not.toContain('0\nHATCH');
    const doc = parseDxf(dxf);
    const polys = doc.entities.filter((e): e is DxfPolylineEntity => e.kind === 'polyline');
    expect(polys).toHaveLength(1);
    expect(polys[0].closed).toBe(true);
    expect(polys[0].vertices).toHaveLength(4);
  });

  it('omits hatching when showHatching is false', () => {
    const drawing = emptyDrawing();
    drawing.cutPolygons = [makePolygon()];
    const doc = parseDxf(exportToDXF(drawing, { showHatching: false }));
    expect(doc.entities).toHaveLength(0);
  });

  it('embeds a reference underlay (paths + text), matching SVGExporter\'s underlay contract', () => {
    const dxf = exportToDXF(emptyDrawing(), { underlays: [{ underlay: underlay() }] });
    const doc = parseDxf(dxf);
    const texts = doc.entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(texts).toHaveLength(1);
    expect(texts[0].text).toBe('Label');
    const polylines = doc.entities.filter((e): e is DxfPolylineEntity => e.kind === 'polyline');
    expect(polylines).toHaveLength(1); // the ANNO layer's open path
    expect(polylines[0].vertices[0].x).toBeCloseTo(0);
    expect(polylines[0].vertices[1].x).toBeCloseTo(10);
  });

  it('re-emits uniform (aligned) text as Aligned (72=3)', () => {
    const aligned = underlay();
    aligned.layers[0].texts = [
      { position: { x: 1, y: 2 }, text: 'Al', height: 1, dirX: 1, dirY: 0, align: 'left', valign: 'baseline', fitWidth: 4, fitUniform: true },
    ];
    const dxf = exportToDXF(emptyDrawing(), {
      underlays: [{ underlay: aligned, placement: { offsetX: 0, offsetY: 0, rotationDeg: 0, scale: 1 } }],
    });
    expect(dxf).toContain('72\n3\n');
    expect(dxf).not.toContain('72\n5\n');
    // A transform that stretches one axis changes the aspect: re-emit as Fit, not Aligned.
    const stretched = exportToDXF(emptyDrawing(), {
      coordinateTransform: (p) => ({ x: 2 * p.x, y: p.y }),
      underlays: [{ underlay: aligned, placement: { offsetX: 0, offsetY: 0, rotationDeg: 0, scale: 1 } }],
    });
    expect(stretched).toContain('72\n5\n');
    expect(stretched).not.toContain('72\n3\n');
    // Stretching the axis across the baseline scales the glyph height with it.
    const tall = parseDxf(exportToDXF(emptyDrawing(), {
      coordinateTransform: (p) => ({ x: p.x, y: 2 * p.y }),
      underlays: [{ underlay: aligned, placement: { offsetX: 0, offsetY: 0, rotationDeg: 0, scale: 1 } }],
    })).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(tall[0].height).toBeCloseTo(2, 6);
    // Plain text through a stretching transform is widened (group 41) by the stretch.
    const plain = underlay();
    plain.layers[0].texts = [
      { position: { x: 1, y: 2 }, text: 'W', height: 1, dirX: 1, dirY: 0, align: 'left', valign: 'baseline', widthScale: 0.25 },
    ];
    const [wide] = parseDxf(exportToDXF(emptyDrawing(), {
      coordinateTransform: (p) => ({ x: 2 * p.x, y: p.y }),
      underlays: [{ underlay: plain, placement: { offsetX: 0, offsetY: 0, rotationDeg: 0, scale: 1 } }],
    })).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(wide.widthScale).toBeCloseTo(0.5, 6);
    // A uniformly scaling transform scales the glyph height with the geometry.
    const [big] = parseDxf(exportToDXF(emptyDrawing(), {
      coordinateTransform: (p) => ({ x: 2 * p.x, y: 2 * p.y }),
      underlays: [{ underlay: plain, placement: { offsetX: 0, offsetY: 0, rotationDeg: 0, scale: 1 } }],
    })).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(big.height).toBeCloseTo(2, 6);
  });

  it('re-emits aligned/fit text as Fit (72=5) so CAD spans the exact fitWidth', () => {
    const fit = underlay();
    fit.layers[0].texts = [
      { position: { x: 1, y: 2 }, text: 'Fit', height: 1, dirX: 0, dirY: 1, align: 'left', valign: 'baseline', widthScale: 3, fitWidth: 4 },
    ];
    const dxf = exportToDXF(planDrawing(), {
      underlays: [{ underlay: fit, placement: { offsetX: 0, offsetY: 0, rotationDeg: 0, scale: 2 } }],
    });
    expect(dxf).toContain('72\n5\n');
    // The estimated width factor (group 41) is replaced by the second point.
    expect(dxf.slice(dxf.indexOf('\n0\nTEXT\n'))).not.toMatch(/\n41\n/);
    const [text] = parseDxf(dxf).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    // Span 4 scaled by the placement (2) along the baseline.
    expect(text.fitWidth).toBeCloseTo(8, 6);
    // The fitted end point is part of the header extent: the placed anchor (2,4) + 8 along +Y.
    const extMax = dxf.slice(dxf.indexOf('$EXTMAX'), dxf.indexOf('$EXTMAX') + 80).split('\n');
    expect(Number(extMax[4])).toBeCloseTo(12, 6);
  });

  it('stacks multi-line underlay text along the rotated text direction, with placement-scaled height (PR #1871 review)', () => {
    // Under a rotated placement the second line must follow the text's own
    // "down" direction (local -Y mapped through the placement), not shift
    // straight down in output space — mirroring SVGExporter's rotate()
    // wrapper around its tspan stack.
    const multi = underlay();
    multi.layers[0].texts = [
      { position: { x: 0, y: 0 }, text: 'A\nB', height: 2, dirX: 1, dirY: 0, align: 'left', valign: 'baseline' },
    ];
    const dxf = exportToDXF(emptyDrawing(), {
      underlays: [{
        underlay: multi,
        placement: { offsetX: 0, offsetY: 0, rotationDeg: 90, scale: 2 },
      }],
    });
    const texts = parseDxf(dxf).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(texts).toHaveLength(2);
    expect(texts[0].text).toBe('A');
    expect(texts[0].x).toBeCloseTo(0);
    expect(texts[0].y).toBeCloseTo(0);
    // `DxfPlacement.rotationDeg` is documented as "counter-clockwise as seen
    // on a plan view" (drawing/screen space, +Y down) — the same convention
    // `applyDxfPlacement` implements directly and every OTHER consumer
    // (svg-exporter.ts's underlay mapping, dxfUnderlayMath.ts's
    // worldToDrawing) applies by negating Y, calling `applyDxfPlacement`,
    // then negating back for a world-space (+Y up) output. Local
    // second-line anchor (0, -10/3): negate Y -> (0, 10/3), scale by 2 ->
    // (0, 20/3), rotate 90 deg CCW-as-seen-on-plan (applyDxfPlacement:
    // x' = x c + y s, y' = -x s + y c) -> (20/3, 0), negate Y back -> (20/3, 0).
    expect(texts[1].text).toBe('B');
    expect(texts[1].x).toBeCloseTo(20 / 3);
    expect(texts[1].y).toBeCloseTo(0);
    // Glyph height follows the placement scale, like the SVG exporter.
    expect(texts[0].height).toBeCloseTo(4);
    expect(texts[1].height).toBeCloseTo(4);
  });

  it('anchors a multi-line underlay text block by its vertical attachment, along rotated text', () => {
    // DXF anchors the whole block: bottom grows up from the point (last line
    // on it), middle centres on it, top grows down. Lines stack across the
    // text's own direction (AutoCAD pitch: 5/3 of the height at factor 1), so a 90° label stacks along world X.
    const at = (valign: 'top' | 'middle' | 'bottom', dirX: number, dirY: number) => {
      const multi = underlay();
      multi.layers[0].texts = [
        { position: { x: 10, y: 20 }, text: 'A\nB\nC', height: 1, dirX, dirY, align: 'left', valign },
      ];
      return parseDxf(exportToDXF(planDrawing(), { underlays: [{ underlay: multi }] })).entities
        .filter((e): e is DxfTextEntity => e.kind === 'text');
    };
    const bottom = at('bottom', 1, 0);
    expect(bottom.map((t) => t.text)).toEqual(['A', 'B', 'C']);
    expect(bottom.map((t) => t.y)).toEqual([20 + 10 / 3, 20 + 5 / 3, 20].map((y) => expect.closeTo(y, 5)));
    expect(at('middle', 1, 0).map((t) => t.y)).toEqual([20 + 5 / 3, 20, 20 - 5 / 3].map((y) => expect.closeTo(y, 5)));
    expect(at('top', 1, 0).map((t) => t.y)).toEqual([20, 20 - 5 / 3, 20 - 10 / 3].map((y) => expect.closeTo(y, 5)));
    // Rotated 90° (reading up): "down" across the baseline is world +X.
    const rotated = at('bottom', 0, 1);
    expect(rotated.map((t) => t.x)).toEqual([10 - 10 / 3, 10 - 5 / 3, 10].map((x) => expect.closeTo(x, 5)));
    expect(rotated.map((t) => t.y)).toEqual([20, 20, 20].map((y) => expect.closeTo(y, 5)));
  });

  it('applies underlay placement offset/rotation in the same sense as every other DxfPlacement consumer (world Y-up, not mirrored)', () => {
    // `DxfPlacement` is documented as drawing space (+Y down): "Offset in
    // metres (drawing space)" / "counter-clockwise as seen on a plan view".
    // `svg-exporter.ts` and `dxfUnderlayMath.ts`'s `worldToDrawing` both
    // negate Y before calling `applyDxfPlacement` (world +Y-up -> drawing
    // +Y-down) so the SAME placement value produces the SAME visual result
    // in the 2D canvas, the 3D overlay, and SVG export. The DXF exporter
    // must match: it stays in world space (+Y up, no final flip — see the
    // module docs), so it needs the negate/placement/negate-back round trip.
    const offsetOnly = underlay();
    offsetOnly.layers[0].texts = [];
    offsetOnly.layers[0].paths = [{ points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], closed: false }];
    const offsetDxf = exportToDXF(planDrawing(), {
      underlays: [{
        underlay: offsetOnly,
        placement: { offsetX: 0, offsetY: 10, rotationDeg: 0, scale: 1 },
      }],
    });
    const offsetLine = parseDxf(offsetDxf).entities.find(
      (e): e is DxfPolylineEntity => e.kind === 'polyline',
    )!;
    // A drawing-space offsetY of +10 shifts the underlay SOUTH (world -Y),
    // matching worldToDrawing's `y: -(world.y - shiftY)` sign convention —
    // not north (+Y), which is what applying the placement to the raw
    // world point without the Y round trip would produce.
    expect(offsetLine.vertices[0].y).toBeCloseTo(-10);
    expect(offsetLine.vertices[1].y).toBeCloseTo(-10);

    const rotateOnly = underlay();
    rotateOnly.layers[0].texts = [];
    // A single east-pointing (+X) segment.
    rotateOnly.layers[0].paths = [{ points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], closed: false }];
    const rotateDxf = exportToDXF(planDrawing(), {
      underlays: [{
        underlay: rotateOnly,
        placement: { offsetX: 0, offsetY: 0, rotationDeg: 90, scale: 1 },
      }],
    });
    const rotatedLine = parseDxf(rotateDxf).entities.find(
      (e): e is DxfPolylineEntity => e.kind === 'polyline',
    )!;
    // A 90-degree "counter-clockwise as seen on a plan view" rotation turns
    // an east-pointing (+X) segment to point north (+Y) — not south (-Y),
    // which a mirrored (clockwise) rotation would produce.
    expect(rotatedLine.vertices[1].x).toBeCloseTo(0, 5);
    expect(rotatedLine.vertices[1].y).toBeCloseTo(1);
  });

  it('keeps a reference underlay on the geometry it was traced from, for every plane (#12563)', () => {
    // The underlay is in world plan coordinates (+Y north), the frame
    // `exportToSVG` reads it in, so drawing point (x, -y) is world (x, y).
    // A wall at drawing y -10 traced in the underlay at y +10 must land on
    // the same DXF points whatever sheet flips the plane gets.
    const traced = underlay();
    traced.layers[0].texts = [];
    traced.layers[0].paths = [{ points: [{ x: 1, y: 10 }, { x: 4, y: 10 }], closed: false }];
    const planes: SectionPlaneConfig[] = [
      { axis: 'y', position: 0, flipped: false },
      { axis: 'x', position: 0, flipped: false },
      { axis: 'z', position: 0, flipped: true },
      { axis: 'x', position: 0, flipped: false, customPlane: { normal: { x: 1, y: 0, z: 0 }, distance: 0, origin: { x: 0, y: 0, z: 0 }, tangent: { x: 0, y: 0, z: -1 }, bitangent: { x: 0, y: 1, z: 0 } } },
    ];
    for (const plane of planes) {
      const drawing = emptyDrawing();
      drawing.config = { ...drawing.config, plane };
      drawing.lines = [makeLine({ line: { start: { x: 1, y: -10 }, end: { x: 4, y: -10 } } })];
      const doc = parseDxf(exportToDXF(drawing, { underlays: [{ underlay: traced }] }));
      const wall = doc.entities.find((e): e is DxfLineEntity => e.kind === 'line')!;
      const path = doc.entities.find((e): e is DxfPolylineEntity => e.kind === 'polyline')!;
      expect(path.vertices.map((v) => [v.x, v.y]), plane.axis).toEqual([
        [expect.closeTo(wall.x1, 9), expect.closeTo(wall.y1, 9)],
        [expect.closeTo(wall.x2, 9), expect.closeTo(wall.y2, 9)],
      ]);
    }
    // On a plan both are north-up: the north wall is written at DXF y +10.
    const plan = parseDxf(exportToDXF(Object.assign(planDrawing(), {
      lines: [makeLine({ line: { start: { x: 1, y: -10 }, end: { x: 4, y: -10 } } })],
    }), { underlays: [{ underlay: traced }] }));
    expect(plan.entities.find((e): e is DxfPolylineEntity => e.kind === 'polyline')!.vertices[0].y).toBeCloseTo(10);
  });

  it('honours underlay per-layer visibility overrides', () => {
    const dxf = exportToDXF(emptyDrawing(), {
      underlays: [{ underlay: underlay(), layerVisibility: { ANNO: false } }],
    });
    expect(dxf).not.toContain('Label');
  });

  it('applies coordinateTransform to both drawing and underlay geometry (georeference hook)', () => {
    const drawing = planDrawing();
    drawing.lines = [makeLine({ line: { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } } })];
    const shift = { x: 1000, y: -500 };
    const dxf = exportToDXF(drawing, {
      underlays: [{ underlay: underlay() }],
      coordinateTransform: (p) => ({ x: p.x + shift.x, y: p.y + shift.y }),
    });
    const doc = parseDxf(dxf);
    const line = doc.entities.find((e): e is DxfLineEntity => e.kind === 'line')!;
    expect(line.x1).toBeCloseTo(1000);
    expect(line.y1).toBeCloseTo(-500);
    const text = doc.entities.find((e): e is DxfTextEntity => e.kind === 'text')!;
    expect(text.x).toBeCloseTo(5 + 1000);
    expect(text.y).toBeCloseTo(5 - 500);
  });

  it('writes polyline layers on their own layer through coordinateTransform (#6871 scan outline)', () => {
    const ring = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }];
    const dxf = exportToDXF(emptyDrawing(), {
      coordinateTransform: (p) => ({ x: p.x + 100, y: p.y + 50 }),
      polylineLayers: [{ name: 'SCAN-OUTLINE', color: '#0f766e', polylines: [ring, [{ x: 1, y: 1 }, { x: 2, y: 1 }]] }],
    });
    const doc = parseDxf(dxf);
    const polys = doc.entities.filter((e): e is DxfPolylineEntity => e.kind === 'polyline');
    expect(polys).toHaveLength(2);
    expect(polys.every((p) => p.layer === 'SCAN-OUTLINE' && p.closed)).toBe(true);
    expect(polys[0].vertices.map((v) => [v.x, v.y])).toEqual([[100, 50], [104, 50], [104, 53]]);
    expect(dxf).toContain('2\nSCAN-OUTLINE\n');
  });
});

describe('DXFExporter textLayers', () => {
  it('writes TEXT on its own layer, through coordinateTransform, with the angle measured after it', () => {
    // A y-mirroring transform, as the plan export's toWorld applies.
    const dxf = exportToDXF(emptyDrawing(), {
      coordinateTransform: (p) => ({ x: p.x + 100, y: -p.y }),
      textLayers: [{
        name: 'DIMENSIONS-TEXT',
        color: '#000000',
        texts: [
          { position: { x: 1, y: 2 }, text: '4262', height: 0.25, direction: { x: 1, y: 1 }, hAlign: 'center', vAlign: 'middle' },
          { position: { x: 0, y: 0 }, text: 'flat', height: 0.125 },
        ],
      }],
    });
    const texts = parseDxf(dxf).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(texts).toHaveLength(2);
    expect(texts.every((t) => t.layer === 'DIMENSIONS-TEXT')).toBe(true);
    expect([texts[0].x, texts[0].y, texts[0].height, texts[0].text]).toEqual([101, -2, 0.25, '4262']);
    expect([texts[0].hAlign, texts[0].vAlign]).toEqual(['center', 'middle']);
    // (1, 1) in drawing space is (1, -1) after the mirror: -45°.
    expect(texts[0].rotationDeg).toBeCloseTo(-45, 9);
    expect([texts[1].rotationDeg, texts[1].hAlign, texts[1].vAlign]).toEqual([0, 'left', 'baseline']);
  });

  it('keepUpright turns text that would read upside down or top to bottom in the output frame', () => {
    const angle = (direction: { x: number; y: number }, keepUpright: boolean) => {
      const dxf = exportToDXF(emptyDrawing(), {
        textLayers: [{ name: 'T', color: '#000000', texts: [{ position: { x: 0, y: 0 }, text: 'x', height: 1, direction, keepUpright }] }],
      });
      return parseDxf(dxf).entities.filter((e): e is DxfTextEntity => e.kind === 'text')[0].rotationDeg;
    };
    expect(angle({ x: -1, y: 0 }, false)).toBeCloseTo(180, 9);
    expect(angle({ x: -1, y: 0 }, true)).toBeCloseTo(0, 9);
    expect(angle({ x: 0, y: -1 }, true)).toBeCloseTo(90, 9);
    expect(angle({ x: 0, y: 1 }, true)).toBeCloseTo(90, 9);
    expect(angle({ x: 1, y: -1 }, true)).toBeCloseTo(-45, 9);
  });
});

it('rejects invalid shared dimension graphics with the preflight predicate (#10020)', () => {
  const point = { x: 0, y: 0 };
  const valid = { lines: [[{ x: 0, y: 0 }, { x: 5, y: 0 }]] as [typeof point, typeof point][],
    ticks: [], text: { at: { x: 2.5, y: 0.2 }, angle: 0, heightM: 0.3, value: 'valid' } };
  const rejected = [
    { ...valid, lines: [[point, point]] as [typeof point, typeof point][] },
    ...[0, -1, NaN, Infinity].map(heightM => ({ ...valid, text: { ...valid.text, heightM } })),
    { ...valid, text: { ...valid.text, at: { x: NaN, y: 0 } } },
  ];
  expect(isDxfDimensionExportable(valid)).toBe(true);
  for (const dim of rejected) expect(isDxfDimensionExportable(dim)).toBe(false);
  const entities = parseDxf(exportToDXF(emptyDrawing(), { dimensions: [...rejected, valid] })).entities;
  expect(entities.filter(e => e.kind === 'text')).toHaveLength(1);
  expect(entities.filter(e => e.kind === 'line')).toHaveLength(1);
});

describe('DXF pen colours (#12698)', () => {
  // R12 has no lineweight, so each ISO 128 weight class is a pen colour (a CTB maps it back).
  it('writes the same ACI for each pen across drawing layers and IFC types', () => {
    const lines: [DrawingLine, number][] = [
      [makeLine({ category: 'cut', ifcType: 'IfcWall' }), 0.7],
      [makeLine({ category: 'cut', ifcType: 'IfcSlab' }), 0.5],
      [makeLine({ category: 'cut', ifcType: 'IfcDoor' }), 0.35],
      [makeLine({ category: 'silhouette', ifcType: 'IfcBuildingElementProxy' }), 0.35],
      [makeLine({ category: 'projection', ifcType: 'IfcBuildingElementProxy' }), 0.25],
      [makeLine({ category: 'crease', ifcType: 'IfcBuildingElementProxy' }), 0.18],
      [makeLine({ category: 'projection', ifcType: 'IfcBuildingElementProxy', visibility: 'hidden' }), 0.18],
      [makeLine({ category: 'projection', ifcType: 'IfcFurniture' }), 0.13],
      [makeLine({ category: 'annotation', ifcType: 'IfcAnnotation' }), 0.13],
      [makeLine({ category: 'projection', ifcType: 'IfcSpace' }), 0.13], // 0.09 mm rounds to the nearest pen.
      [makeLine({ category: 'boundary' }), 1],
    ];
    const drawing = {
      ...emptyDrawing(),
      lines: lines.map(([line], y) => ({
        ...line, entityId: y + 1, line: { start: { x: 0, y }, end: { x: 5, y } },
      })),
    };
    // The current built-in styles use six pens. Exercise the 1 mm pen with a
    // customized boundary width through the same export path.
    const originalWeight = LINE_STYLES.boundary.weight;
    let dxf: string;
    try {
      LINE_STYLES.boundary.weight = 1;
      dxf = exportToDXF(drawing, { plotPenColors: true });
    } finally {
      LINE_STYLES.boundary.weight = originalWeight;
    }
    const doc = parseDxf(dxf);
    const written = doc.entities.filter((e): e is DxfLineEntity => e.kind === 'line');
    expect(written).toHaveLength(lines.length);
    const penOf = new Map<number, number>();
    for (const entity of written) {
      const weight = lines[Math.round(entity.y1)][1];
      const aci = entity.colorNumber === 256 ? doc.layers.get(entity.layer)?.colorNumber : entity.colorNumber;
      if (aci === undefined) throw new Error(`Missing DXF layer ${entity.layer}`);
      expect(penOf.get(weight) ?? aci, `weight ${weight}`).toBe(aci);
      penOf.set(weight, aci);
    }
    expect(new Set(penOf.values()).size, 'one ACI per weight class').toBe(penOf.size);
    // The pen table in docs/guide/drawing-2d.md, which a CTB is built from.
    expect(Object.fromEntries(penOf)).toEqual({ 0.7: 6, 0.5: 4, 0.35: 3, 0.25: 7, 0.18: 1, 0.13: 8, 1: 5 });
  });
  it('uses the hatch pen for each cut boundary', () => {
    const drawing = {
      ...emptyDrawing(),
      cutPolygons: [makePolygon({ ifcType: 'IfcWall' }), makePolygon({ ifcType: 'IfcSlab' })],
    };
    const doc = parseDxf(exportToDXF(drawing, { plotPenColors: true }));
    expect(doc.layers.get('IFC-FILL')?.colorNumber).toBe(8);
    expect(doc.entities.filter(e => e.kind === 'polyline').map(e => e.colorNumber)).toEqual([1, 256]);
  });

});

describe('DXFExporter coincident geometry (#12666)', () => {
  const square = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }];
  const edgeLines = (pts: { x: number; y: number }[]): DrawingLine[] =>
    pts.map((p, i) => makeLine({ line: { start: p, end: pts[(i + 1) % pts.length] } }));
  const lineCount = (dxf: string) => parseDxf(dxf).entities.filter(e => e.kind === 'line').length;
  const polyCount = (dxf: string) => parseDxf(dxf).entities.filter(e => e.kind === 'polyline').length;

  it('does not repeat an explicitly closed cut polygon ring whose every edge is already an IFC-CUT line', () => {
    const drawing = emptyDrawing();
    drawing.cutPolygons = [makePolygon({ polygon: { outer: [...square, square[0]], holes: [] } })];
    // Cut lines run the other way round for two edges: coincidence is undirected.
    drawing.lines = edgeLines(square).map((l, i) => i % 2 ? { ...l, line: { start: l.line.end, end: l.line.start } } : l);
    const dxf = exportToDXF(drawing);
    expect(lineCount(dxf)).toBe(4);
    expect(polyCount(dxf)).toBe(0);
  });

  it('still warns about a covered ring it leaves out when a vertex is non-finite', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const drawing = emptyDrawing();
      drawing.cutPolygons = [makePolygon({ polygon: { outer: [{ x: NaN, y: 0 }, ...square.slice(1)], holes: [] } })];
      drawing.lines = edgeLines(square);
      const dxf = exportToDXF(drawing);
      expect(polyCount(dxf)).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps a ring that is only partly covered by IFC-CUT lines', () => {
    const drawing = emptyDrawing();
    drawing.cutPolygons = [makePolygon({ polygon: { outer: [...square, square[0]], holes: [] } })];
    drawing.lines = edgeLines(square).slice(0, 3);
    const dxf = exportToDXF(drawing);
    expect(lineCount(dxf)).toBe(3);
    expect(polyCount(dxf)).toBe(1);
  });

  it('keeps a ring that collapses to one point at the written precision', () => {
    const drawing = emptyDrawing();
    const outer = [{ x: 0, y: 0 }, { x: 1e-8, y: 0 }, { x: 0, y: 1e-8 }];
    drawing.cutPolygons = [makePolygon({ polygon: { outer, holes: [] } })];
    expect(polyCount(exportToDXF(drawing))).toBe(1);
  });

  it('judges each ring on its own: a covered outer drops, an uncovered hole stays', () => {
    const hole = [{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 3 }, { x: 1, y: 3 }];
    const drawing = emptyDrawing();
    drawing.cutPolygons = [makePolygon({ polygon: { outer: square, holes: [hole] } })];
    drawing.lines = edgeLines(square);
    const polys = parseDxf(exportToDXF(drawing)).entities.filter((e): e is DxfPolylineEntity => e.kind === 'polyline');
    expect(polys).toHaveLength(1);
    expect(polys[0].vertices[0]).toMatchObject({ x: 1, y: 1 });
  });

  it('does not treat a hidden line over a cut edge as the cut line', () => {
    const drawing = emptyDrawing();
    drawing.cutPolygons = [makePolygon({ polygon: { outer: square, holes: [] } })];
    drawing.lines = edgeLines(square).map(l => ({ ...l, visibility: 'hidden' as const }));
    expect(polyCount(exportToDXF(drawing))).toBe(1);
  });

  it('writes identical LINEs of one layer once, whichever way round they run', () => {
    const drawing = emptyDrawing();
    drawing.lines = [
      makeLine(),
      makeLine({ entityId: 9 }),
      makeLine({ line: { start: { x: 5, y: 0 }, end: { x: 0, y: 0 } } }),
    ];
    expect(lineCount(exportToDXF(drawing))).toBe(1);
  });

  it('keeps coincident LINEs that sit on different layers', () => {
    const drawing = emptyDrawing();
    drawing.lines = [
      makeLine(),
      makeLine({ category: 'projection' }),
      makeLine({ category: 'projection', visibility: 'hidden' }),
    ];
    expect(lineCount(exportToDXF(drawing))).toBe(3);
  });
});
