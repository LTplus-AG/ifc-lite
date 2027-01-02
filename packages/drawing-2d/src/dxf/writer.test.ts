/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DXF writer tests (issue #1861): header/tables/entities structure, layer
 * sanitization, and a round trip of every entity kind through this
 * package's own `parseDxf` (the counterpart parser from #1782).
 *
 * The writer targets DXF R12 (AC1009) deliberately (see `writer.ts` module
 * docs): entity handles (group 5) and subclass markers (group 100) are
 * mandatory from R13 on, and a real R2000+ file needs a BLOCK_RECORD table
 * plus a BLOCKS/OBJECTS skeleton this writer doesn't produce. Declaring a
 * later `$ACADVER` while omitting all of that would make the file invalid
 * for strict readers (AutoCAD, ODA/Teigha-based tools) even though this
 * package's own lenient parser would still read it — hence the explicit
 * "no group 100 / no group 5" guard test below.
 */

import { describe, expect, it, vi } from 'vitest';
import { DxfWriter, sanitizeDxfLayerName } from './writer.js';
import { cssToAci, aciToCss } from './aci-colors.js';
import { parseDxf } from './parser.js';
import { encodeDxfCp1252 } from './encoding.js';
import type { DxfLineEntity, DxfPolylineEntity, DxfTextEntity } from './types.js';

describe('DxfWriter BYLAYER colour (#12667)', () => {
  it('resolves a shared hidden-line colour once and preserves override handling (#15259)', async () => {
    const colors = await import('./aci-colors.js');
    const lookup = vi.spyOn(colors, 'cssToAci');
    try {
      const w = new DxfWriter();
      const layer = w.layer('IFC-HIDDEN', '#666666', 'DASHED');
      for (let i = 0; i < 128; i++) {
        w.addLine({ x: i, y: 0 }, { x: i, y: 1 }, layer, '#666666');
      }
      expect(lookup).toHaveBeenCalledTimes(1);

      // Same ACI under a different spelling, a real override and an unregistered layer.
      w.addLine({ x: 0, y: 2 }, { x: 1, y: 2 }, layer, '#666');
      w.addLine({ x: 0, y: 3 }, { x: 1, y: 3 }, layer, '#00ff00');
      w.addLine({ x: 0, y: 4 }, { x: 1, y: 4 }, 'MISSING', '#ff0000');
      const long = '#ff0000'.padStart(65);
      const other = w.layer('LONG', long);
      lookup.mockClear();
      w.addLine({ x: 0, y: 5 }, { x: 1, y: 5 }, other, long);
      expect(lookup).toHaveBeenCalledWith(long);

      const entities = parseDxf(w.toString()).entities;
      expect(entities).toHaveLength(132);
      expect(entities.slice(0, 128).every(e => e.colorNumber === 256)).toBe(true);
      expect(entities.slice(128).map(e => e.colorNumber)).toEqual([256, 3, 1, 256]);
    } finally {
      lookup.mockRestore();
    }
  });

  it('omits group 62 when the colour maps to the layer ACI, writes it otherwise', () => {
    const w = new DxfWriter();
    const layer = w.layer('L', '#ff0000');
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, layer, '#ff0000');
    w.addLine({ x: 0, y: 1 }, { x: 1, y: 1 }, layer, '#00ff00');
    w.addPolyline([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], layer, true, '#ff0000');
    w.addText({ x: 0, y: 0 }, 't', 1, layer, { colorOverride: '#ff0000' });
    const doc = parseDxf(w.toString());
    expect(doc.entities.map(e => e.colorNumber)).toEqual([256, cssToAci('#00ff00'), 256, 256]);
    expect(doc.layers.get('L')?.colorNumber).toBe(cssToAci('#ff0000'));
  });
});

describe('DxfWriter structure', () => {
  it('writes HEADER with $ACADVER=AC1009 (R12) and no $INSUNITS', () => {
    const w = new DxfWriter();
    const layer = w.layer('A', '#000000');
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 1 }, layer);
    const dxf = w.toString();
    expect(dxf).toContain('$ACADVER\n1\nAC1009');
    expect(dxf).not.toContain('$INSUNITS');
  });

  it('states the unit in a leading 999 comment (R12 has no $INSUNITS)', () => {
    const w = new DxfWriter();
    const dxf = w.toString();
    expect(dxf.startsWith('999\n')).toBe(true);
    expect(dxf).toContain('metres');
  });

  it('declares $DWGCODEPAGE ANSI_1252 — the encoding encodeDxfCp1252 must actually produce', () => {
    const w = new DxfWriter();
    const dxf = w.toString();
    expect(dxf).toContain('$DWGCODEPAGE\n3\nANSI_1252');
  });

  it('accepts a custom header comment (e.g. naming the IfcProjectedCRS)', () => {
    const w = new DxfWriter({ headerComment: 'ifc-lite export - units: metres, CRS: EPSG:32632' });
    const dxf = w.toString();
    expect(dxf.split('\n')[1]).toBe('ifc-lite export - units: metres, CRS: EPSG:32632');
  });

  it('never emits group 100 (subclass marker), group 5 (handle), or LTYPE group 74 — R13+-only constructs', () => {
    const w = new DxfWriter();
    const layer = w.layer('walls', '#ff0000');
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 1 }, layer);
    w.addPolyline([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], layer, true);
    w.addText({ x: 0, y: 0 }, 'hello', 0.2, layer);
    const dxf = w.toString();
    const codes = dxf.split('\n').filter((_, i) => i % 2 === 0);
    expect(codes).not.toContain('100');
    expect(codes).not.toContain('5');
    expect(codes).not.toContain('74');
  });

  it('emits the R12 POLYLINE dummy point (10/20/30 = 0) ahead of the VERTEX chain', () => {
    const w = new DxfWriter();
    const layer = w.layer('slab', '#333333');
    w.addPolyline([{ x: 2, y: 3 }, { x: 4, y: 5 }], layer, false);
    expect(w.toString()).toContain('0\nPOLYLINE\n8\n' + layer + '\n66\n1\n10\n0.0\n20\n0.0\n30\n0.0\n70\n0');
  });

  it('declares the STANDARD text style in a STYLE table (TEXT references it implicitly)', () => {
    const dxf = new DxfWriter().toString();
    expect(dxf).toContain('TABLE\n2\nSTYLE');
    expect(dxf).toContain('0\nSTYLE\n2\nSTANDARD');
  });

  it('computes $EXTMIN/$EXTMAX from written geometry', () => {
    const w = new DxfWriter();
    const layer = w.layer('A', '#000000');
    w.addLine({ x: -5, y: 2 }, { x: 10, y: -3 }, layer);
    const dxf = w.toString();
    expect(dxf).toContain('$EXTMIN\n10\n-5.000000\n20\n-3.000000');
    expect(dxf).toContain('$EXTMAX\n10\n10.000000\n20\n2.000000');
  });

  it('declares CONTINUOUS and DASHED linetypes in the LTYPE table', () => {
    const w = new DxfWriter();
    const dxf = w.toString();
    expect(dxf).toContain('TABLE\n2\nLTYPE');
    expect(dxf).toContain('2\nCONTINUOUS');
    expect(dxf).toContain('2\nDASHED');
  });

  it('registers one LAYER row per distinct layer, colour resolved to ACI', () => {
    const w = new DxfWriter();
    const red = w.layer('Cut Lines', '#ff0000');
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, red);
    const dxf = w.toString();
    expect(dxf).toContain('TABLE\n2\nLAYER');
    expect(dxf).toContain('2\nCut_Lines\n70\n0\n62\n1\n6\nCONTINUOUS'); // ACI 1 = red
  });

  it('sanitizes layer names to the R12 symbol charset and 31-character limit', () => {
    expect(sanitizeDxfLayerName('A/B:C')).toBe('A_B_C');
    expect(sanitizeDxfLayerName('Cut Lines')).toBe('Cut_Lines');
    expect(sanitizeDxfLayerName('')).toBe('LAYER');
    // R12 allows only A-Z a-z 0-9 $ - _ : unicode and punctuation collapse to _.
    expect(sanitizeDxfLayerName('Wände (EG)')).toBe('W_nde_EG');
    expect(sanitizeDxfLayerName('a$b-c_d')).toBe('a$b-c_d');
    // 31-character R12 symbol-name limit (255 is R2000+).
    expect(sanitizeDxfLayerName('X'.repeat(40))).toBe('X'.repeat(31));
  });

  it('disambiguates distinct source names that collide after sanitizing (no silent layer merge)', () => {
    const w = new DxfWriter();
    const a = w.layer('Wände', '#ff0000');
    const b = w.layer('Wønde', '#00ff00');
    const aAgain = w.layer('Wände', '#0000ff');
    expect(a).toBe('W_nde');
    expect(b).toBe('W_nde_2');
    expect(aAgain).toBe(a); // same source name keeps its assigned layer
    const dxf = w.toString();
    expect(dxf).toContain('2\nW_nde\n70\n0\n62\n1\n'); // first registration wins the colour
    expect(dxf).toContain('2\nW_nde_2\n70\n0\n62\n3\n');
  });
});

describe('DxfWriter entity round trip (via this package\'s own parser)', () => {
  it('round-trips a LINE entity', () => {
    const w = new DxfWriter();
    const layer = w.layer('walls', '#000000');
    w.addLine({ x: 1.5, y: -2.25 }, { x: 10, y: 20 }, layer);
    const doc = parseDxf(w.toString());
    // R12 has no $INSUNITS; the parser's default (0/unitless) is expected —
    // the writer always emits metres and states so via the 999 comment.
    expect(doc.insunits).toBe(0);
    expect(doc.entities).toHaveLength(1);
    const line = doc.entities[0] as DxfLineEntity;
    expect(line.kind).toBe('line');
    expect(line.layer).toBe('walls');
    expect(line.x1).toBeCloseTo(1.5);
    expect(line.y1).toBeCloseTo(-2.25);
    expect(line.x2).toBeCloseTo(10);
    expect(line.y2).toBeCloseTo(20);
  });

  it('round-trips a closed polyline (classic POLYLINE/VERTEX/SEQEND, not LWPOLYLINE)', () => {
    const w = new DxfWriter();
    const layer = w.layer('slab', '#333333');
    w.addPolyline(
      [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 5 }],
      layer,
      true,
    );
    const dxf = w.toString();
    expect(dxf).toContain('0\nPOLYLINE\n');
    expect(dxf).toContain('0\nVERTEX\n');
    expect(dxf).toContain('0\nSEQEND\n');
    expect(dxf).not.toContain('LWPOLYLINE');
    const doc = parseDxf(dxf);
    expect(doc.entities).toHaveLength(1);
    const poly = doc.entities[0] as DxfPolylineEntity;
    expect(poly.kind).toBe('polyline');
    expect(poly.closed).toBe(true);
    expect(poly.vertices).toHaveLength(4);
    expect(poly.vertices[2].x).toBeCloseTo(5);
    expect(poly.vertices[2].y).toBeCloseTo(5);
  });

  it('round-trips an open polyline unclosed', () => {
    const w = new DxfWriter();
    const layer = w.layer('path', '#000000');
    w.addPolyline([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 1 }], layer, false);
    const doc = parseDxf(w.toString());
    const poly = doc.entities[0] as DxfPolylineEntity;
    expect(poly.closed).toBe(false);
    expect(poly.vertices).toHaveLength(3);
  });

  it('round-trips a TEXT entity with rotation', () => {
    const w = new DxfWriter();
    const layer = w.layer('anno', '#000000');
    w.addText({ x: 3, y: 4 }, 'Room 101', 0.25, layer, { rotationDeg: 90 });
    const doc = parseDxf(w.toString());
    expect(doc.entities).toHaveLength(1);
    const text = doc.entities[0] as DxfTextEntity;
    expect(text.kind).toBe('text');
    expect(text.text).toBe('Room 101');
    expect(text.height).toBeCloseTo(0.25);
    expect(text.rotationDeg).toBeCloseTo(90);
    expect(text.x).toBeCloseTo(3);
    expect(text.y).toBeCloseTo(4);
  });

  it('per-entity colour override survives the round trip via the LAYER-BYLAYER default', () => {
    // The entity's own ACI (group 62) always wins over the layer's colour in a
    // real CAD reader; this package's parser models that with `colorNumber`.
    const w = new DxfWriter();
    const layer = w.layer('mixed', '#000000');
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, layer, '#ff0000');
    const doc = parseDxf(w.toString());
    const line = doc.entities[0] as DxfLineEntity;
    expect(line.colorNumber).toBe(cssToAci('#ff0000'));
  });

  it('skips degenerate geometry (single-point polyline, empty/whitespace text)', () => {
    const w = new DxfWriter();
    const layer = w.layer('x', '#000000');
    w.addPolyline([{ x: 0, y: 0 }], layer, false);
    w.addText({ x: 0, y: 0 }, '   ', 0.2, layer);
    w.addText({ x: 0, y: 0 }, 'ok', 0, layer); // zero height also dropped
    const doc = parseDxf(w.toString());
    expect(doc.entities).toHaveLength(0);
  });

  it('drops text with a non-finite height instead of emitting it at height 0', () => {
    // `height <= 0` is false for both NaN and Infinity, so without an explicit
    // finite check they reach `fmt`, which maps non-finite to the deterministic
    // '0.0' fallback — producing an invisible zero-height TEXT entity rather
    // than skipping it (CodeRabbit review of PR #1871).
    const w = new DxfWriter();
    const layer = w.layer('x', '#000000');
    w.addText({ x: 0, y: 0 }, 'nan', Number.NaN, layer);
    w.addText({ x: 0, y: 0 }, 'inf', Number.POSITIVE_INFINITY, layer);
    w.addText({ x: 0, y: 0 }, '-inf', Number.NEGATIVE_INFINITY, layer);
    const doc = parseDxf(w.toString());
    expect(doc.entities).toHaveLength(0);
  });
});

describe('cssToAci / aciToCss', () => {
  it('maps primary hues to their classic ACI index', () => {
    expect(cssToAci('#ff0000')).toBe(1); // red
    expect(cssToAci('#ffff00')).toBe(2); // yellow
    expect(cssToAci('#00ff00')).toBe(3); // green
    expect(cssToAci('#0000ff')).toBe(5); // blue
  });

  it('round-trips aciToCss -> cssToAci for the classic entries', () => {
    for (const aci of [1, 2, 3, 4, 5, 6]) {
      expect(cssToAci(aciToCss(aci))).toBe(aci);
    }
  });

  it('falls back to black (ACI 7) for unparseable colour strings', () => {
    expect(cssToAci('not-a-color')).toBe(7);
  });

  it('parses well-formed rgb()/rgba() and rejects malformed function strings (PR #1871 review)', () => {
    expect(cssToAci('rgb(255, 0, 0)')).toBe(1);
    expect(cssToAci('rgba(255, 0, 0, 0.5)')).toBe(1);
    // Unclosed, trailing garbage, or wrong arity must NOT half-parse into a
    // non-default colour; they take the ACI-7 fallback.
    expect(cssToAci('rgb(255, 0, 0')).toBe(7);
    expect(cssToAci('rgb(255, 0, 0)junk')).toBe(7);
    expect(cssToAci('rgb(255, 0, 0, 0.5)')).toBe(7); // alpha on rgb()
    expect(cssToAci('rgba(255, 0, 0)')).toBe(7); // missing alpha on rgba()
    expect(cssToAci('bogus rgb(255, 0, 0)')).toBe(7); // leading garbage
  });
});

describe('DxfWriter non-finite coordinate handling (PR #1871 review)', () => {
  it('warns once per document, keeps deterministic 0.0 output, and leaves $EXTMIN/$EXTMAX finite', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const w = new DxfWriter();
      const layer = w.layer('A', '#000000');
      w.addLine({ x: NaN, y: 0 }, { x: Infinity, y: NaN }, layer);
      w.addLine({ x: 2, y: 3 }, { x: 4, y: 5 }, layer);
      const dxf = w.toString();
      // One warning for the whole document, not one per bad vertex.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('non-finite');
      // Output stays deterministic and parseable: the bad point is 0.0.
      const doc = parseDxf(dxf);
      const lines = doc.entities.filter((e): e is DxfLineEntity => e.kind === 'line');
      expect(lines).toHaveLength(2);
      expect(lines[0].x1).toBe(0);
      expect(lines[0].y1).toBe(0);
      // Extents come from the finite geometry only (never NaN/Infinity).
      expect(dxf).toContain('$EXTMIN\n10\n2.000000\n20\n3.000000');
      expect(dxf).toContain('$EXTMAX\n10\n4.000000\n20\n5.000000');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('DxfWriter layer names are case-insensitive (#11460)', () => {
  const layerRecords = (dxf: string): string[] => {
    const lines = dxf.split('\n');
    const out: string[] = [];
    for (let i = 0; i < lines.length - 3; i++) {
      if (lines[i] === '0' && lines[i + 1] === 'LAYER') out.push(lines[i + 3]);
    }
    return out;
  };

  it('never writes two LAYER records whose names differ only by case', () => {
    const w = new DxfWriter();
    const a = w.layer('Walls', '#ff0000');
    const b = w.layer('walls', '#00ff00', 'DASHED');
    const c = w.layer('WALLS', '#0000ff');
    for (const layer of [a, b, c]) w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, layer);
    const dxf = w.toString();
    const names = layerRecords(dxf);
    expect(new Set(names.map(n => n.toUpperCase())).size).toBe(names.length);
    const doc = parseDxf(dxf);
    expect(doc.entities.map((entity) => entity.layer)).toEqual(['Walls', 'walls_2', 'WALLS_3']);
    expect(doc.layers.get('Walls')).toMatchObject({ colorNumber: 1, linetype: 'CONTINUOUS' });
    expect(doc.layers.get('walls_2')).toMatchObject({ colorNumber: 3, linetype: 'DASHED' });
    expect(doc.layers.get('WALLS_3')).toMatchObject({ colorNumber: 5, linetype: 'CONTINUOUS' });
  });

  it('does not let a user layer take the reserved Defpoints name or duplicate layer 0', () => {
    const w = new DxfWriter();
    const d = w.layer('defpoints', '#000000');
    const z = w.layer('0', '#000000');
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, d);
    const dxf = w.toString();
    const names = layerRecords(dxf);
    expect(names).toContain('defpoints_2');
    expect(parseDxf(dxf).entities[0].layer).toBe('defpoints_2');
    expect(names.filter(n => n.toUpperCase() === '0')).toHaveLength(1);
    expect(z).toBe('0');
  });
});

describe('DxfWriter coincident lines (#12666)', () => {
  const count = (w: DxfWriter) => parseDxf(w.toString()).entities.filter(e => e.kind === 'line').length;

  it('writes a repeated LINE once, in either direction, but keeps one with another colour or layer', () => {
    const w = new DxfWriter();
    const a = w.layer('A', '#000000');
    const b = w.layer('B', '#000000');
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, a, '#ff0000');
    w.addLine({ x: 1, y: 0 }, { x: 0, y: 0 }, a, '#ff0000');
    expect(count(w)).toBe(1);
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, a, '#0000ff');
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, b, '#ff0000');
    expect(count(w)).toBe(3);
  });
  it('skips a reversed line with a coordinate that serializes as negative zero', () => {
    const w = new DxfWriter();
    const layer = w.layer('L', '#000000');
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, layer);
    w.addLine({ x: 1, y: 0 }, { x: 0, y: -4e-7 }, layer);
    expect(count(w)).toBe(1);
  });

  it('keeps the queued coordinates and dedupe key in agreement after endpoint mutation', () => {
    const w = new DxfWriter();
    const layer = w.layer('L', '#000000');
    const start = { x: 0, y: 0 };
    const end = { x: 1, y: 0 };
    w.addLine(start, end, layer);
    start.y = 2;
    end.y = 2;
    w.addLine(start, end, layer);
    w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, layer);
    const lines = parseDxf(w.toString()).entities.filter((e): e is DxfLineEntity => e.kind === 'line');
    expect(lines.map(({ y1, y2 }) => [y1, y2])).toEqual([[0, 0], [2, 2]]);
  });

  it('warns once for a skipped non-finite duplicate and once for truncated TEXT (#12704)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const w = new DxfWriter();
      const layer = w.layer('L', '#000000');
      w.addLine({ x: 0, y: 0 }, { x: 1, y: 0 }, layer);
      const start = { x: NaN, y: 0 };
      w.addLine(start, { x: 1, y: 0 }, layer);
      w.addLine(start, { x: 1, y: 0 }, layer);
      const text = '%%'.repeat(100);
      w.addText({ x: 0, y: 1 }, text, 1, layer);
      w.addText({ x: 0, y: 2 }, text, 1, layer);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('non-finite coordinate'));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('R12 255-byte limit'));
      expect(count(w)).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('DxfWriter %% control codes (#12704)', () => {
  it('writes text that reads back as typed, %% sequences included', () => {
    const typed = ['Rev %%u2, 50%%c', '100%', '%%%', 'a%%', '45%%d'];
    const w = new DxfWriter();
    const layer = w.layer('T', '#000000');
    typed.forEach((text, i) => w.addText({ x: 0, y: i }, text, 0.25, layer));
    const dxf = w.toString();
    const read = parseDxf(dxf).entities.filter((e): e is DxfTextEntity => e.kind === 'text').map((e) => e.text);
    expect(read).toEqual(typed);
    expect(dxf).toContain('\n1\n100%\n'); // a lone percent is literal already
  });

  it('keeps escaped TEXT within the R12 255-byte string limit, cut between whole codes', () => {
    const typed = ['%%'.repeat(100), 'a%%'.repeat(100), 'ș'.repeat(100), '\\U+'.repeat(100)];
    const w = new DxfWriter();
    const layer = w.layer('T', '#000000');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      typed.forEach((text, i) => w.addText({ x: 0, y: i }, text, 0.25, layer));
      expect(warn).toHaveBeenCalledTimes(1); // once per document
    } finally {
      warn.mockRestore();
    }
    const dxf = w.toString();
    const lines = dxf.split('\n');
    const written = lines.filter((_, i) => i % 2 === 1 && lines[i - 1] === '1' && lines[i - 3] === '40');
    expect(written).toHaveLength(typed.length);
    for (const value of written) expect(encodeDxfCp1252(value).bytes.length).toBeLessThanOrEqual(255);
    const read = parseDxf(dxf).entities.filter((e): e is DxfTextEntity => e.kind === 'text').map((e) => e.text);
    read.forEach((text, i) => {
      expect(typed[i].startsWith(text)).toBe(true); // a clean prefix: no half-written `%%%`
      expect(text.length).toBeGreaterThan(30);
    });
  });

  it('cuts padding before content, so a label padded past the limit keeps its text', () => {
    const w = new DxfWriter();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      w.addText({ x: 0, y: 0 }, ' '.repeat(260) + 'Room 101', 0.25, w.layer('T', '#000000'), { fitTo: { x: 10, y: 0 } });
      expect(warn).not.toHaveBeenCalled(); // only padding was lost
    } finally {
      warn.mockRestore();
    }
    const read = parseDxf(w.toString()).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(read.map((e) => [e.text, e.fitWidth])).toEqual([['Room 101', undefined]]); // not stretched over the padding's span
  });

  it('writes a label cut to the R12 limit unfitted, not stretched over the full label\'s span', () => {
    const w = new DxfWriter();
    const layer = w.layer('T', '#000000');
    w.addText({ x: 0, y: 0 }, 'a'.repeat(300), 0.25, layer, { fitTo: { x: 10, y: 0 } });
    w.addText({ x: 0, y: 1 }, 'a'.repeat(30), 0.25, layer, { fitTo: { x: 10, y: 1 } });
    const [cut, kept] = parseDxf(w.toString()).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(cut.text).toBe('a'.repeat(255));
    expect(cut.fitWidth).toBeUndefined();
    expect(kept.fitWidth).toBeCloseTo(10);
  });
});
