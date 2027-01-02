/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { GeometryProcessor, type GeometryDiagnostics } from '@ifc-lite/geometry';
import { isExpressId, filterWorstHosts, diagnoseGeometryCommand } from './diagnose-geometry.js';
import { formatGeometryReport } from '../geometry-report.js';
import { logger } from '../logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Committed viewer demo sample (not the network-fetched tests/models/ fixture
// set) — small, fast to parse, always present, so this suite never needs
// `pnpm fixtures`.
const SAMPLE_IFC = join(__dirname, '../../../../apps/viewer/public/samples/hello-wall.ifc');

describe('isExpressId', () => {
  it('is true for a bare numeric string', () => {
    expect(isExpressId('42')).toBe(true);
    expect(isExpressId('0')).toBe(true);
  });

  it('is false for an IFC GlobalId (base64-like, never purely numeric)', () => {
    expect(isExpressId('2O2Fr$t4X7Zf8NOew3FKau')).toBe(false);
    expect(isExpressId('0YvCT2_$X3_xJG3rzD8L_8')).toBe(false);
  });

  it('is false for a mixed or empty string', () => {
    expect(isExpressId('42a')).toBe(false);
    expect(isExpressId('')).toBe(false);
  });
});

describe('filterWorstHosts', () => {
  const hosts = [
    { productId: 1, ifcType: 'IfcWall', openings: 1, csgFailures: 3 },
    { productId: 2, ifcType: 'IfcSlab', openings: 2, csgFailures: 1 },
    { productId: 3, ifcType: 'IfcWall', openings: 1, csgFailures: 2 },
  ];

  it('filters by productId', () => {
    expect(filterWorstHosts(hosts, { productId: 2 })).toEqual([hosts[1]]);
  });

  it('filters by ifcType', () => {
    expect(filterWorstHosts(hosts, { ifcType: 'IfcWall' })).toEqual([hosts[0], hosts[2]]);
  });

  it('filters by both productId and ifcType (AND semantics)', () => {
    expect(filterWorstHosts(hosts, { productId: 3, ifcType: 'IfcWall' })).toEqual([hosts[2]]);
    expect(filterWorstHosts(hosts, { productId: 3, ifcType: 'IfcSlab' })).toEqual([]);
  });

  it('returns everything when no filter is given', () => {
    expect(filterWorstHosts(hosts, {})).toEqual(hosts);
  });

  it('returns an empty array when nothing matches', () => {
    expect(filterWorstHosts(hosts, { productId: 999 })).toEqual([]);
  });
});

describe('formatGeometryReport', () => {
  it('#16102 does not call a solid drawn shorter a work budget refusal', () => {
    const entry = { limit: 5000, reached: 5020, sourceId: 22, productId: 25, productType: 'IfcBeam', GlobalId: 'test' };
    const report = formatGeometryReport({
      schemaVersion: 7, totalCsgFailures: 0, productsWithFailures: 0, hostsWithOpenings: 0, silentNoOps: 0,
      classification: { total: 0, rectangular: 0, diagonal: 0, nonRectangular: 0 },
      failuresByReason: [], worstHosts: [],
      rectFast: { fired: 0, openingsCut: 0, deferHostNotBox: 0, deferNotThrough: 0, deferOffFace: 0, deferNearEdge: 0, deferNoOpenings: 0 },
      totalBudgetRefusals: 5,
      budgetRefusals: [
        { ...entry, budget: 'length in mm of a sectioned solid on its line' },
        { ...entry, budget: 'walk Items members' },
      ],
    } as unknown as GeometryDiagnostics).split('\n');
    const rest = 'product=#25 IfcBeam GlobalId=test source=#22';
    expect(report).toContain(`Drawn shorter than in the file: length in mm of a sectioned solid on its line drawn=5000 authored=5020 ${rest}`);
    expect(report).toContain(`Work budget refusal: walk Items members limit=5000 reached=5020 ${rest}`);
    expect(report).toContain('And 3 more not listed (work budget refusals or solids drawn shorter than in the file)');
  });
});

describe('diagnoseGeometryCommand', () => {
  let stdoutSpy: MockInstance<typeof process.stdout.write>;
  let stderrSpy: MockInstance<typeof process.stderr.write>;

  beforeEach(() => {
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
    logger.configure({ level: 'info' });
  });

  function stdoutText(): string {
    return stdoutSpy.mock.calls.map((c) => String(c[0])).join('');
  }

  it('--json prints a JSON payload (or `null` for a clean model) to stdout', async () => {
    await diagnoseGeometryCommand([SAMPLE_IFC, '--json']);
    const text = stdoutText().trim();
    expect(() => JSON.parse(text)).not.toThrow();
  }, 30_000);

  it('prints the human-readable report (or the no-diagnostics line) without --json', async () => {
    await diagnoseGeometryCommand([SAMPLE_IFC]);
    const text = stdoutText();
    expect(text.length).toBeGreaterThan(0);
    // Never valid JSON — always the prose report or the fixed sentinel line.
    expect(() => JSON.parse(text.trim())).toThrow();
  }, 30_000);

  it('--quiet suppresses the "Wrote diagnostics to..." status line but keeps the file payload intact', async () => {
    const outPath = join(__dirname, '..', '..', '__diag_test_out__.json');
    logger.configure({ level: 'error' });
    try {
      await diagnoseGeometryCommand([SAMPLE_IFC, '--out', outPath, '--quiet']);
      // Narrow: --quiet must swallow the "Wrote diagnostics to…" status line,
      // but WASM init / the parser may legitimately touch stderr, so assert on
      // the specific line rather than total silence (PR #1564 review).
      expect(
        stderrSpy.mock.calls.every((c) => !String(c[0]).includes('Wrote diagnostics to')),
      ).toBe(true);
      const written = await readFile(outPath, 'utf-8');
      expect(() => JSON.parse(written)).not.toThrow();
    } finally {
      await unlink(outPath).catch(() => undefined);
    }
  }, 30_000);

  it('--product with a numeric express ID that matches nothing prints a sensible message, not a crash', async () => {
    await diagnoseGeometryCommand([SAMPLE_IFC, '--product', '999999999']);
    const text = stdoutText();
    expect(text.length).toBeGreaterThan(0);
  }, 30_000);

  it('--type filtering does not crash on a clean model with no worstHosts', async () => {
    await diagnoseGeometryCommand([SAMPLE_IFC, '--type', 'IfcWall']);
    const text = stdoutText();
    expect(text.length).toBeGreaterThan(0);
  }, 30_000);

  it('a filter that matches no worst host still prints the full aggregate report, not just a "no match" line', async () => {
    // A type that is never a CSG-failing host on this clean sample: the filtered
    // worstHosts list is empty, but the file-wide aggregate report must survive
    // (PR #1564 review — do not hide totalCsgFailures / classification context).
    await diagnoseGeometryCommand([SAMPLE_IFC, '--type', 'IfcNonExistentType']);
    const text = stdoutText();
    // The aggregate report header + counts are present regardless of the filter.
    expect(text).toContain('Geometry diagnostics');
    expect(text).toContain('CSG failures:');
    // An absent row does not mean the product has no failures.
    expect(text).toContain('can still have boolean failures');
  }, 30_000);

  it('--product with an unresolvable GlobalId fails closed with a clear error (does not crash silently)', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((): never => {
      throw new Error('process.exit called');
    });
    try {
      await expect(
        diagnoseGeometryCommand([SAMPLE_IFC, '--product', 'not-a-real-guid-value']),
      ).rejects.toThrow('process.exit called');
      expect(stderrSpy.mock.calls.some((c) => String(c[0]).includes('no entity found with GlobalId'))).toBe(true);
    } finally {
      exitSpy.mockRestore();
    }
  }, 30_000);

  it('disposes the GeometryProcessor WASM handle on the success path (#1959 P2 leak)', async () => {
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose');
    try {
      await diagnoseGeometryCommand([SAMPLE_IFC, '--json']);
      expect(disposeSpy).toHaveBeenCalledTimes(1);
    } finally {
      disposeSpy.mockRestore();
    }
  }, 30_000);

  it('disposes the GeometryProcessor WASM handle even when --product resolution fails (throw path)', async () => {
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((): never => {
      throw new Error('process.exit called');
    });
    try {
      await expect(
        diagnoseGeometryCommand([SAMPLE_IFC, '--product', 'not-a-real-guid-value']),
      ).rejects.toThrow('process.exit called');
      expect(disposeSpy).toHaveBeenCalledTimes(1);
    } finally {
      exitSpy.mockRestore();
      disposeSpy.mockRestore();
    }
  }, 30_000);

  describe('a model the geometry pass reports nothing for (diagnostics are null)', () => {
    // No geometry, so `readGeometryDiagnostics` returns null. --product must
    // still be checked: answering `null` / the no-diagnostics line for a
    // GlobalId that names nothing hides a mistyped id.
    const NO_GEOMETRY = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('m','2024',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC2X3'));",
      'ENDSEC;',
      'DATA;',
      "#70= IFCFURNISHINGELEMENT('CHAIR000000000000000X',$,'Chair',$,$,$,$,'tag');",
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');
    let dir: string;
    let model: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'ifc-diag-nogeom-'));
      model = join(dir, 'm.ifc');
      await writeFile(model, NO_GEOMETRY, 'latin1');
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it.each([[['--json']], [[]]])('--product with an unknown GlobalId is refused (%j)', async (extra) => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((): never => {
        throw new Error('process.exit called');
      });
      try {
        await expect(
          diagnoseGeometryCommand([model, '--product', 'NOPE', ...extra]),
        ).rejects.toThrow('process.exit called');
        expect(stderrSpy.mock.calls.some((c) => String(c[0]).includes('no entity found with GlobalId "NOPE"'))).toBe(true);
        expect(stdoutText()).toBe('');
      } finally {
        exitSpy.mockRestore();
      }
    }, 30_000);

    it('--product with a GlobalId that exists still prints the null payload', async () => {
      await diagnoseGeometryCommand([model, '--product', 'CHAIR000000000000000X', '--json']);
      expect(stdoutText().trim()).toBe('null');
    }, 30_000);
  });
});
