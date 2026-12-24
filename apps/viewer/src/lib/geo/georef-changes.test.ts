/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14719: what counts as a change of the georeferencing. The export dialog's own tests are in ExportDialog.ifcx-georef.test.tsx. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OTHER, parseStep } from '@/test/agent-tools-fixture';
import { changesAxis, writesGeoreferencing } from './georef-changes';

type Pair = [abscissa?: number, ordinate?: number];
const axis = ([xAxisAbscissa, xAxisOrdinate]: Pair) => ({ xAxisAbscissa, xAxisOrdinate });

describe('changes of the axis direction (#14719)', () => {
  const cases: Array<[name: string, file: Pair | null, edited: Pair, changed: boolean]> = [
    ['ordinate 0 completes 180 degrees', [-1], [undefined, 0], true],
    ['abscissa 0 completes 90 degrees', [undefined, 1], [0], true],
    ['ordinate 0 completes no rotation', [1], [undefined, 0], false],
    ['ordinate 0 beside 0.5 is no rotation either', [0.5], [undefined, 0], false],
    ['ordinate 0 beside -0.5 completes 180 degrees', [-0.5], [undefined, 0], true],
    ['a value typed back beside a missing one', [-1], [-1], false],
    ['another value beside a missing one', [-1], [-2], true],
    ['the default direction typed in', [], [1, 0], false],
    ['the same direction with another abscissa, which the panel shows', [], [2, 0], true],
    ['a rotation where the file has none', [], [Math.cos(1), Math.sin(1)], true],
    ['the rounding of 90 degrees typed back', [0, 1], [Math.cos(Math.PI / 2), 1], false],
    ['the rounding of 180 degrees typed back', [-1, 0], [-1, Math.sin(Math.PI)], false],
    ['180 degrees typed back as -180', [-1, 0], [-1, Math.sin(-Math.PI)], false],
    ['tiny values that turn the model by 180 degrees', [1e-9, 0], [-1e-9, 0], true],
    ['one tiny value that turns the model by 90 degrees', [1e-9, 0], [0, 1e-9], true],
    ['a tiny direction replaced by none', [1e-9, 0], [0, 0], true],
    ['no direction replaced by a tiny one', [0, 0], [1e-9, 0], true],
    ['no direction typed back', [0, 0], [0, 0], false],
    ['tiny values typed back', [1e-9, 0], [1e-9, 0], false],
    ['any direction where the file has no conversion', null, [1, 0], true],
    ['no edit', [1, 0], [], false],
  ];
  for (const [name, file, edited, changed] of cases) {
    it(`${name}: ${changed ? 'a change' : 'no change'}`, () => {
      assert.equal(changesAxis(file ? axis(file) : undefined, axis(edited)), changed);
    });
  }
});

it('a typed-back value of a record the session deleted counts for a STEP export, which writes a new record (#14719)', async () => {
  const file = await parseStep(new TextEncoder().encode(OTHER.replace('#40=', "#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#40=")));
  const edits = { projectedCRS: { name: 'EPSG:2056' } };
  assert.equal(writesGeoreferencing(file, edits, { isDeleted: () => false }), false);
  assert.equal(writesGeoreferencing(file, edits, { isDeleted: id => id === 35 }), true);
});

it('a CRS edit is compared with the CRS the conversion targets, as the STEP export writes it (#14602)', async () => {
  const file = await parseStep(new TextEncoder().encode(OTHER.replace('#40=', `#34=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,$);
#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);
#36=IFCMAPCONVERSION(#20,#35,2600000.,1200000.,400.,1.,0.,0.001);
#40=`)));
  const live = { isDeleted: () => false };
  assert.equal(writesGeoreferencing(file, { projectedCRS: { name: 'EPSG:2056' } }, live), false, 'the name it has');
  assert.equal(writesGeoreferencing(file, { projectedCRS: { name: 'EPSG:21781' } }, live), true, 'the name of the other one');
});
