/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The export of IFCX files is schema-conformant per IfcOpenShell (`ifcopenshell.validate`, EXPRESS rules included), in
 * both target schemas. This package's own parser takes files a strict reader refuses, so the read-back tests cannot
 * say that. Needs a Python with `ifcopenshell`, by `IFCOPENSHELL_PYTHON` or `python3`, and skips loudly without one.
 * `.github/workflows/export-schema-conformance.yml` runs it.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { IfcxFile } from '@ifc-lite/ifcx';
import { bend, block, BLOCK_MESH, cut, evaluatorOf, joined, walls } from './__test__/evaluated-models.oracle.js';
import { house, moved, rows, TETRAHEDRON } from './__test__/ifcx-models.oracle.js';
import { exportParametricIfcx } from './export-parametric-ifcx.js';

const SCRIPT = resolve(__dirname, '../../../../tools/ifcopenshell_reference/validate_export.py');
const PYTHON = process.env.IFCOPENSHELL_PYTHON || 'python3';
const canRun = spawnSync(PYTHON, ['-c', 'import ifcopenshell, ifcopenshell.validate'], { stdio: 'ignore' }).status === 0;
if (!canRun) console.warn(`[ifcx-export conformance] SKIPPED: ifcopenshell not importable via "${PYTHON}"`);

const catalog = JSON.parse(readFileSync(resolve(__dirname, '../../../../tests/vectors/ifcx-param/catalog-products.ifcx'), 'utf8')) as IfcxFile;

// Solids on a map and in a mirrored element, and a body with a boolean.
const mirrored = [moved(0, 0, 0), rows([-1, 0, 0], [0, 1, 0], [0, 0, 1], [9, 0, 0])];
const evaluated = [walls(BLOCK_MESH), walls(BLOCK_MESH, mirrored), walls(joined(BLOCK_MESH, TETRAHEDRON))];

describe.skipIf(!canRun)('exportParametricIfcx output is schema-conformant per IfcOpenShell', () => {
  it.each(['IFC4', 'IFC4X3'] as const)('%s', async schema => {
    const folder = mkdtempSync(join(tmpdir(), 'ifc-lite-ifcx-export-'));
    try {
      const paths = await Promise.all([catalog, house(), ...evaluated].map(async (file, i) => {
        const evaluator = i < 2 ? undefined : i === 4 ? evaluatorOf(block, cut) : evaluatorOf(block, bend);
        const { content, issues } = await exportParametricIfcx([file], { schema, evaluator });
        const type = [undefined, undefined, 'SweptSolid', 'SweptSolid', 'Tessellation'][i];
        if (type) expect(content).toContain(`'Body','${type}'`);
        expect(issues.filter(({ effect }) => effect === 'dropped')).toEqual(
          i === 1 ? [{ path: 'room', code: 'unsupportedClass', effect: 'dropped', message: expect.any(String) }] : []);
        const path = join(folder, `${i}.ifc`);
        writeFileSync(path, content);
        return path;
      }));
      const run = spawnSync(PYTHON, [SCRIPT, ...paths], { encoding: 'utf8' });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      expect(run.stdout).toContain('validated 5 file(s), 0 issues');
    } finally {
      rmSync(folder, { recursive: true });
    }
    // Building the EXPRESS rules takes most of this, and several times as long on a busy machine.
  }, 180_000);
});
