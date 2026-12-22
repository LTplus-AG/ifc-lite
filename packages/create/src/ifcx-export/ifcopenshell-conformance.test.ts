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
import { model, moved, node, PROJECT, rows } from './__test__/ifcx-models.oracle.js';
import { exportParametricIfcx } from './export-parametric-ifcx.js';

const SCRIPT = resolve(__dirname, '../../../../tools/ifcopenshell_reference/validate_export.py');
const PYTHON = process.env.IFCOPENSHELL_PYTHON || 'python3';
const canRun = spawnSync(PYTHON, ['-c', 'import ifcopenshell, ifcopenshell.validate'], { stdio: 'ignore' }).status === 0;
if (!canRun) console.warn(`[ifcx-export conformance] SKIPPED: ifcopenshell not importable via "${PYTHON}"`);

const catalog = JSON.parse(readFileSync(resolve(__dirname, '../../../../tests/vectors/ifcx-param/catalog-products.ifcx'), 'utf8')) as IfcxFile;

/** What the catalogue example lacks: missing levels, a mirrored host, own geometry, a space that is left out and mandatory enumerations. */
const other = model([
  node(PROJECT, 'IfcProject', { children: { Loose: 'loose', House: 'house' } }),
  node('loose', 'IfcFurniture', { mesh: true }),
  node('house', 'IfcBuilding', { children: { Ground: 'ground' } }),
  node('ground', 'IfcBuildingStorey', { transform: moved(0, 0, 0.5), children: { Room: 'room', Wall: 'wall' } }),
  node('room', 'IfcSpace', { children: { Chair: 'chair' } }),
  node('chair', 'IfcFurniture', { inherits: { furnitureType: 'chairType' }, mesh: true }),
  node('wall', 'IfcWall', { transform: rows([-1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 2, 0]), mesh: true, children: { Door: 'door', Window: 'window' } }),
  node('door', 'IfcDoor', { inherits: { doorType: 'doorTypeNode' }, mesh: true, attributes: { 'ifcxparam::ifc': { occurrence: { OverallHeight: 2, OverallWidth: 1 } } } }),
  node('window', 'IfcWindow', { inherits: { windowType: 'windowTypeNode' }, mesh: true }),
  node('chairType', 'IfcFurniture'), node('doorTypeNode', 'IfcDoor'), node('windowTypeNode', 'IfcWindow'),
]);

describe.skipIf(!canRun)('exportParametricIfcx output is schema-conformant per IfcOpenShell', () => {
  it.each(['IFC4', 'IFC4X3'] as const)('%s', schema => {
    const folder = mkdtempSync(join(tmpdir(), 'ifc-lite-ifcx-export-'));
    try {
      const paths = [catalog, other].map((file, i) => {
        const { content, issues } = exportParametricIfcx([file], { schema });
        expect(issues.filter(({ effect }) => effect === 'dropped')).toEqual(
          i ? [{ path: 'room', code: 'unsupportedClass', effect: 'dropped', message: expect.any(String) }] : []);
        const path = join(folder, `${i}.ifc`);
        writeFileSync(path, content);
        return path;
      });
      const run = spawnSync(PYTHON, [SCRIPT, ...paths], { encoding: 'utf8' });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      expect(run.stdout).toContain('validated 2 file(s), 0 issues');
    } finally {
      rmSync(folder, { recursive: true });
    }
    // Building the EXPRESS rules takes most of this, and several times as long on a busy machine.
  }, 180_000);
});
