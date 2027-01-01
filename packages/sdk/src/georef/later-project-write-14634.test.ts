/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: `bim.georef` writes the georeference of a later project in another length unit to a context or site of that
 * project, and it reads back there. In the same unit, or for a first project, nothing changes.
 */

import { describe, expect, it } from 'vitest';
import { extractGeoreferencingOnDemand, parseModel } from '@ifc-lite/parser';
import { file, LATER, METRES, project } from '../../../parser/test/support/georef-projects.js';
import { openModel } from '../headless.js';

const bytes = (text: string) => new TextEncoder().encode(text);

/** Replace the georeference of `text` through the SDK, export it and read it again. */
async function replace(text: string, scale: number, edit: (model: Awaited<ReturnType<typeof openModel>>) => void = () => {}) {
  const model = await openModel(bytes(text), { disableWorkerScan: true });
  try {
    edit(model);
    model.bim.georef.set({
      replace: true,
      ProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'METRE' },
      MapConversion: { Eastings: 2600010, Northings: 1200020, OrthogonalHeight: 430, Scale: scale },
    });
    const out = model.bim.export.ifc();
    const written = typeof out === 'string' ? out : new TextDecoder().decode(out);
    const { store } = await parseModel(bytes(written), { disableWorkerScan: true });
    const info = extractGeoreferencingOnDemand(store)!;
    const unit = info.projectLengthUnitScale ?? store.lengthUnitScale ?? 1;
    const mapUnit = info.projectedCRS?.mapUnitScale ?? unit;
    return { written, eastings: info.mapConversion!.eastings * mapUnit, size: ((info.mapConversion!.scale ?? 1) * mapUnit) / unit };
  } finally {
    model.close();
  }
}

const ifc2x3 = (text: string) => text.replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))");

describe('bim.georef and the georeference of a later project (#14634)', () => {
  it.each([['m', 'mm', 0.001], ['mm', 'm', 1]] as const)('replaces it on a context of that project, %s then %s', async (first, later, scale) => {
    for (const georef of ['conversion', 'epset', 'site'] as const) {
      const { written, eastings, size } = await replace(file(project(0, first), project(1, later, georef)), scale);
      expect(written, georef).toMatch(new RegExp(`=IFCMAPCONVERSION\\(#${LATER + 10},`));
      expect({ eastings, size }, georef).toEqual({ eastings: 2600010, size: 1 });
    }
  });

  it('writes the IFC2X3 sets to the site of that project', async () => {
    const { written, eastings, size } = await replace(ifc2x3(file(project(0, 'm'), project(1, 'mm', 'epset'))), 0.001);
    expect(written).not.toContain('IFCMAPCONVERSION(');
    expect({ eastings, size }).toEqual({ eastings: 2600010, size: 1 });
  });

  it('keeps the first context for projects in the same unit', async () => {
    const { written, eastings, size } = await replace(file(project(0, 'mm'), project(1, 'mm', 'conversion')), 0.001);
    expect(written).toMatch(/=IFCMAPCONVERSION\(#10,/);
    expect({ eastings, size }).toEqual({ eastings: 2600010, size: 1 });
  });

  const at = (expressId: number) => ({ modelId: 'model', expressId });
  const swap: Parameters<typeof replace>[2] = ({ bim }) => { bim.store.setPositionalAttribute(at(1), 7, [`#${LATER + 10}`]); bim.store.setPositionalAttribute(at(LATER + 1), 7, ['#10']); };

  it.each([['m', 'mm', 0.001], ['mm', 'm', 1]] as const)('takes the context that project has once the session exchanged them, %s then %s', async (first, later, scale) => {
    const { written, eastings, size } = await replace(file(project(0, first), project(1, later, 'epset')), scale, swap);
    expect(written).toMatch(/=IFCMAPCONVERSION\(#10,/);
    expect({ eastings, size }).toEqual({ eastings: 2600010, size: 1 });
  });

  it.each([['m', 'mm', 0.001], ['mm', 'm', 1]] as const)('replaces it when the session deleted the first project, %s then %s', async (first, later, scale) => {
    const files = (['conversion', 'epset'] as const).map((georef) => file(project(0, first), project(1, later, georef)));
    for (const text of [...files, ifc2x3(files[1])]) {
      const { eastings, size } = await replace(text, scale, ({ bim }) => { bim.store.removeEntity(at(1)); });
      expect({ eastings, size }).toEqual({ eastings: 2600010, size: 1 });
    }
  });

  it('says so when the session deleted the project whose unit the values are in', async () => {
    const text = file(project(0, 'm'), project(1, 'mm', 'conversion'));
    await expect(replace(text, 0.001, ({ bim }) => { bim.store.removeEntity(at(LATER + 1)); }))
      .rejects.toThrow(new RegExp(`in the length unit of IfcProject #${LATER + 1}, which this session deleted, .*Nothing was written`));
    // No georeference, and only the context of the project in the other unit is left.
    await expect(replace(file(project(0, 'm'), project(1, 'mm')), 1, ({ bim }) => { for (const id of [1, 10, 11]) bim.store.removeEntity(at(id)); }))
      .rejects.toThrow(/in the length unit of IfcProject #1, which this session deleted, .*Nothing was written/);
  });

  it.each([['m', 'mm', 0.001], ['mm', 'm', 1]] as const)('IFC2X3: refuses a site the session moved to a project in another unit, %s then %s', async (first, later, scale) => {
    const moved = (from: number, to: number): Parameters<typeof replace>[2] => ({ bim }) => bim.store.setPositionalAttribute(at(from), 4, `#${to}`);
    const text = ifc2x3(file(project(0, first), project(1, later, 'epset')));
    await expect(replace(text, scale, moved(LATER + 21, 1))).rejects.toThrow(/has no IfcSite of its own\. Nothing was written/);
    // The only site, moved away from the first project, whose unit the values of a new georeference are in.
    const one = ifc2x3(file(project(0, first), project(1, later).split('\n').filter((line) => !/^#100002[01]=/.test(line)).join('\n')));
    await expect(replace(one, METRES[first], moved(21, LATER + 1))).rejects.toThrow(/has no IfcSite of its own\. Nothing was written/);
    expect(await replace(one, METRES[first])).toMatchObject({ eastings: 2600010, size: 1 });
  });

  it('refuses, and writes nothing, when that project has no context', async () => {
    const text = file(project(0, 'm'), project(1, 'mm', 'epset')).replace(`(#${LATER + 10}),#${LATER + 2}`, `$,#${LATER + 2}`);
    await expect(replace(text, 0.001)).rejects.toThrow(/belongs to an IfcProject in another length unit/);
  });
});
