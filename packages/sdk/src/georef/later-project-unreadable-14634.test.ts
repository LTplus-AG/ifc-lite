/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: `bim.georef` changes no record of a later project whose length unit cannot be read, and writes no new one
 * there. The reader does not place the model by such a record, so an edit would succeed and mean nothing.
 */

import { describe, expect, it } from 'vitest';
import { extractGeoreferencingOnDemand, parseModel } from '@ifc-lite/parser';
import { file, LATER, project } from '../../../parser/test/support/georef-projects.js';
import { openModel } from '../headless.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const ifc2x3 = (text: string) => text.replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))");
const WHOLE = {
  ProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'METRE' },
  MapConversion: { Eastings: 2600010, Northings: 1200020, OrthogonalHeight: 430, Scale: 1 },
};
const UNKNOWN_UNIT = /belongs to an IfcProject whose length unit cannot be read/;

type Model = Awaited<ReturnType<typeof openModel>>;

/** Run `act` on `text` opened as a session. */
async function session<T>(text: string, act: (model: Model, exported: () => string) => T | Promise<T>): Promise<T> {
  const model = await openModel(bytes(text), { disableWorkerScan: true });
  try {
    return await act(model, () => {
      const out = model.bim.export.ifc();
      return typeof out === 'string' ? out : new TextDecoder().decode(out);
    });
  } finally {
    model.close();
  }
}

const reread = async (text: string) => extractGeoreferencingOnDemand((await parseModel(bytes(text), { disableWorkerScan: true })).store);

describe('bim.georef and a later project with an unreadable length unit (#14634)', () => {
  it.each([
    ['an IfcMapConversion', file(project(0, 'm'), project(1, 'unreadable', 'conversion')), new RegExp(`IfcMapConversion #${LATER + 32} belongs`)],
    ['the IFC2X3 property sets', ifc2x3(file(project(0, 'm'), project(1, 'unreadable', 'epset'))), /ePSet_MapConversion on #\d+ belongs/],
  ])('update refuses %s, and writes nothing', async (_what, text, named) => {
    for (const edit of [WHOLE, { MapConversion: { Eastings: 2600010 } }, { ProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'METRE' } }]) {
      await session(text, (model, exported) => {
        const before = exported();
        expect(() => model.bim.georef.update(edit)).toThrow(named);
        expect(() => model.bim.georef.update(edit)).toThrow(UNKNOWN_UNIT);
        expect(exported().split('DATA;')[1]).toBe(before.split('DATA;')[1]);
      });
    }
  });

  it('update still edits a later project in a unit that can be read, or that declares none', async () => {
    for (const unit of ['m', 'mm', 'none'] as const) {
      const written = await session(file(project(0, 'm'), project(1, unit, 'conversion')), (model, exported) => {
        model.bim.georef.update({ MapConversion: { Eastings: 2600010 } });
        return exported();
      });
      expect((await reread(written))?.mapConversion?.eastings, unit).toBe(2600010);
    }
    // One project: as before, whatever its unit.
    const alone = await session(file(project(0, 'unreadable', 'conversion')), (model, exported) => {
      model.bim.georef.update({ MapConversion: { Eastings: 2600010 } });
      return exported();
    });
    expect((await reread(alone))?.mapConversion?.eastings).toBe(2600010);
  });

  it('set with replace puts a new one on the first project, and update then edits that one', async () => {
    for (const text of [file(project(0, 'm'), project(1, 'unreadable', 'conversion')), file(project(0, 'm'), project(1, 'unreadable', 'epset'))]) {
      const written = await session(text, (model, exported) => {
        const { notes } = model.bim.georef.set({ ...WHOLE, replace: true });
        expect(notes.join('\n')).toMatch(/(IfcMapConversion #\d+|ePSet_MapConversion on #\d+) belonged to an IfcProject whose length unit cannot be read/);
        model.bim.georef.update({ MapConversion: { Eastings: 2600020 } });
        return exported();
      });
      expect(written).toMatch(/=IFCMAPCONVERSION\(#10,/);
      const info = await reread(written);
      expect(info?.mapConversion?.eastings).toBe(2600020);
      expect(info && 'projectLengthUnitScale' in info).toBe(false);
    }
  });

  it('set passes over the context and the site of such a project', async () => {
    // The first project has a 2D context only: the 3D one of the second project would be preferred.
    const plan = project(0, 'm').replace("'Model',3,", "'Plan',2,");
    const written = await session(file(plan, project(1, 'unreadable')), (model, exported) => {
      model.bim.georef.set(WHOLE);
      return exported();
    });
    expect(written).toMatch(/=IFCMAPCONVERSION\(#10,/);
    expect((await reread(written))?.mapConversion?.eastings).toBe(2600010);
    // A readable unit: the 3D context, where it is the unit of the first project, in which the values are.
    for (const [unit, context] of [['m', LATER + 10], ['mm', 10]] as const) {
      const preferred = await session(file(plan, project(1, unit)), (model, exported) => {
        model.bim.georef.set(WHOLE);
        return exported();
      });
      expect(preferred, unit).toMatch(new RegExp(`=IFCMAPCONVERSION\\(#${context},`));
    }
    // IFC2X3: its site is the only one.
    const noSite = project(0, 'm').split('\n').filter((line) => !/^#(20|21)=/.test(line)).join('\n');
    await session(ifc2x3(file(noSite, project(1, 'unreadable'))), (model) => {
      expect(() => model.bim.georef.set(WHOLE)).toThrow(/length unit of a later IfcProject cannot be read/);
    });
  });

  it('setSite asks the project the session moved the site to', async () => {
    await session(file(project(0, 'm'), project(1, 'unreadable', 'site')), (model, exported) => {
      const at = (expressId: number) => ({ modelId: 'model', expressId });
      model.bim.store.setPositionalAttribute(at(21), 4, `#${LATER + 1}`);
      model.bim.store.setPositionalAttribute(at(LATER + 21), 4, '#1');
      expect(() => model.bim.georef.setSite({ siteId: 20, RefElevation: 410 })).toThrow(UNKNOWN_UNIT);
      model.bim.georef.setSite({ siteId: LATER + 20, RefElevation: 410 });
      expect(exported()).toMatch(new RegExp(`^#${LATER + 20}=.*410\\.`, 'm'));
    });
  });

  it('setSite refuses the elevation of its site, and writes the latitude and longitude', async () => {
    await session(file(project(0, 'm'), project(1, 'unreadable', 'site')), (model, exported) => {
      const siteId = LATER + 20;
      const before = exported();
      expect(() => model.bim.georef.setSite({ siteId, RefLatitude: 47.25, RefLongitude: 8.5, RefElevation: 410 })).toThrow(UNKNOWN_UNIT);
      expect(exported().split('DATA;')[1]).toBe(before.split('DATA;')[1]);
      model.bim.georef.setSite({ siteId, RefLatitude: 47.25, RefLongitude: 8.5 });
      expect(exported()).toMatch(/\(47,15,0/);
      model.bim.georef.setSite({ siteId: 20, RefElevation: 410 });
      expect(exported()).toMatch(/^#20=.*410\./m);
    });
  });
});
