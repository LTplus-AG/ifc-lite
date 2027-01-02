/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: the CLI reads the georeference of a later project in that project's length unit, and the doctor says when
 * it cannot judge one.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { file, LATER, project } from '../../../parser/test/support/georef-projects.js';
import * as loader from '../loader.js';
import { describeReport } from './georef-doctor-format.js';
import { siteCentreFromModel } from './site-context-model.js';

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
/** Its CRS states no MapUnit: the offsets are in the unit of the project. */
const withoutMapUnit = (index: number, unit: 'm' | 'mm') =>
  project(index, unit, 'conversion').replace(`,#${index * LATER + 31});`, ',$);');

describe('the CLI and a later project georeference (#14634)', () => {
  it('site context: an absent MapUnit is the unit of the project the conversion belongs to', async () => {
    const alone = await siteCentreFromModel(await parse(file(withoutMapUnit(0, 'mm'))));
    expect(alone.mapUnitToMetres).toBe(0.001);
    const joined = await siteCentreFromModel(await parse(file(project(0, 'm'), withoutMapUnit(1, 'mm'))));
    expect(joined.mapUnitToMetres).toBe(0.001);
    expect(joined.centre).toEqual(alone.centre);
  });

  it('site context: ends with an error when the units of that project cannot be read', async () => {
    const store = await parse(file(project(0, 'm'), project(1, 'unreadable', 'conversion')));
    await expect(siteCentreFromModel(store)).rejects.toThrow(/units of the IfcProject the georeference belongs to cannot be read/);
  });

  it('georef doctor: says it cannot judge a later project in another unit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'georef-14634-'));
    try {
      const path = join(dir, 'later.ifc');
      await writeFile(path, file(project(0, 'm'), project(1, 'mm', 'conversion')));
      const { bim } = await loader.createHeadlessContext(path);
      const report = await bim.georef.check();
      const text = describeReport(path, report, bim.georef.planFixes(report));
      expect(text).toContain(`Not judged: ${report.notJudged}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
