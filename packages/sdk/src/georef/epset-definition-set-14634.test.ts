/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The convention sets named together in an IfcPropertySetDefinitionSet hang off the object of their relationship, like
 * sets named alone: `bim.georef` gives the same answers, and no refusal calls them unattached (#14634).
 */

import { describe, expect, it } from 'vitest';
import { file, project } from '../../../parser/test/support/georef-projects.js';
import { openModel } from '../headless.js';

const WALL = "#60=IFCWALL('0wall0000000000000000',$,'W',$,$,$,$,$,$);";
/** The sets of `project(0, 'm', 'epset')` on object `host`, each in its own relationship or both in one. */
function sets(host: number, together: boolean, schema: string): string {
  const text = file(project(0, 'm', 'epset'), WALL).replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema}'))`).replaceAll(/,\(#1\),#(40|45)\);/g, `,(#${host}),#$1);`);
  return together ? text.replace(/\n#48=.*/, '').replace(`,(#${host}),#40);`, `,(#${host}),IFCPROPERTYSETDEFINITIONSET((#40,#45)));`) : text;
}

type Bim = Awaited<ReturnType<typeof openModel>>['bim'];
/** What `run` answers on the file: its refusal, or the georeference afterwards. */
async function answer(text: string, run: (bim: Bim) => unknown): Promise<unknown> {
  const model = await openModel(new TextEncoder().encode(text), { disableWorkerScan: true });
  try {
    run(model.bim);
    const { source, MapConversion } = model.bim.georef.get();
    return { source, eastings: MapConversion?.Eastings };
  } catch (error) {
    return (error as Error).message;
  } finally {
    model.close();
  }
}

const INPUT = { ProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'METRE' }, MapConversion: { Eastings: 2600010, Northings: 1200020, OrthogonalHeight: 430 } };

describe('bim.georef and convention sets in an IfcPropertySetDefinitionSet', () => {
  it.each([1, 20, 60])('answers as for sets named alone, on #%i', async (host) => {
    for (const schema of ['IFC4', 'IFC2X3']) {
      for (const run of [
        (bim: Bim) => bim.georef.set(INPUT),
        (bim: Bim) => bim.georef.set({ ...INPUT, replace: true }),
        (bim: Bim) => bim.georef.update({ ProjectedCRS: { MapUnit: 'METRE' }, MapConversion: { Eastings: 2600010 } }),
        (bim: Bim) => bim.georef.remove(),
      ]) {
        expect(await answer(sets(host, true, schema), run), `${schema} ${run}`).toEqual(await answer(sets(host, false, schema), run));
      }
    }
  });

  it('names the object the sets hang off', async () => {
    expect(await answer(sets(60, true, 'IFC4'), (bim) => bim.georef.set(INPUT))).toMatch(/\((ePSet_\w+ on #60(, )?){2}\)/);
  });
});
