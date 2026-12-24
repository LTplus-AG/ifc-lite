/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14926: base quantities of a drawn or resized wall were written in square and
 * cubic metres when the project's own unit could not be read. The numbers then
 * passed for the file's unit, whatever that is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { IfcCreator } from '../ifc-creator.js';
import { parse } from './__test__/storey-fixtures.oracle.js';
import { deriveAuthoredBaseQuantities } from './base-quantities.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { scaleWallQuantities, WALL_QTO } from './storey/wall-height-quantities.js';
import { addWallToStore } from './wall.js';

afterEach(() => { vi.restoreAllMocks(); });

const AREA = /IFCSIUNIT\(\*,\.AREAUNIT\.,\$,\.SQUARE_METRE\.\)/;
const METRE = /IFCSIUNIT\(\*,\.LENGTHUNIT\.,\$,\.METRE\.\)/g;
const STICK = "IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'stick')";
const PATCH = "IFCCONTEXTDEPENDENTUNIT($,.AREAUNIT.,'patch')";
const values = (view: MutablePropertyView, store: IfcDataStore, id: number) => Object.fromEntries(
  view.getQuantitiesForEntity(id, view.hasQuantityBase() ? undefined : (own) => extractQuantitiesOnDemand(store, own)).find((set) => set.name === WALL_QTO)?.quantities.map((q) => [q.name, q.value]) ?? []);

/** A blank project in metres, as `rewrite` leaves its units. */
async function blank(rewrite: (text: string) => string, extra = '') {
  const creator = new IfcCreator({ Name: 'Units' });
  const storeyId = creator.addIfcBuildingStorey({ Name: 'GF', Elevation: 0 });
  const before = creator.toIfc().content;
  const text = rewrite(before);
  expect(text, 'the fixture really changes a unit').not.toBe(before);
  const store = await parse(extra ? text.replace(/ENDSEC;\s*END-ISO/, `${extra}\nENDSEC;\nEND-ISO`) : text);
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  return { store, view, storeyId };
}

describe('the base quantities of a wall drawn in a model with an unreadable unit (#14926)', () => {
  it('leave the areas out, say so once, and keep the lengths and volumes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, view, storeyId } = await blank((text) => text.replace(AREA, PATCH));
    view.setQuantityExtractor((id, asking, occurrence) => deriveAuthoredBaseQuantities(store, asking, occurrence));
    const editor = new StoreEditor(store, view);
    const wall = () => addWallToStore(editor, resolveSpatialAnchor(store, storeyId, view), { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3 }).wallId;
    const drawn = values(view, store, wall());
    expect(drawn).toMatchObject({ Length: 5, Width: 0.2, Height: 3, GrossVolume: 3, NetVolume: 3 });
    expect(Object.keys(drawn).filter((name) => name.endsWith('Area'))).toEqual([]);
    values(view, store, wall());
    expect(warn.mock.calls.filter(([message]) => String(message).includes('unit of this model cannot be read'))).toHaveLength(1);
  });
});

describe('the quantities of a wall whose height changes in such a model (#14926)', () => {
  const WALL = `#900000=IFCWALL('3WaLLAAAAAAAAAAAAAAAAA',$,'W',$,$,$,$,$,$);
#900001=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#900002=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#900003=IFCQUANTITYAREA('GrossSideArea',$,$,12.,$);
#900004=IFCQUANTITYAREA('NetSideArea',$,OWN,10.,$);
#900005=IFCELEMENTQUANTITY('3QtoWaLLAAAAAAAAAAAAAA',$,'${WALL_QTO}',$,$,(#900002,#900003,#900004));
#900006=IFCRELDEFINESBYPROPERTIES('3QtoReLLAAAAAAAAAAAAAA',$,$,$,(#900000),#900005);`;
  const resized = async (own: string, withBase = true) => {
    const { store, view } = await blank((text) => text.replace(AREA, PATCH), WALL.replace('OWN', own));
    if (withBase) view.setQuantityExtractor((id) => extractQuantitiesOnDemand(store, id));
    scaleWallQuantities(store, view, 900000, 2);
    return values(view, store, 900000);
  };

  it('keep the openings between a gross and a net area in the same unknown unit', async () => {
    // 12 gross and 10 net leave 2 for openings, in whichever unit.
    expect(await resized('$')).toEqual({ Height: 6, GrossSideArea: 24, NetSideArea: 22 });
  });

  it('lose a net area that cannot be worked out, rather than keep a wrong one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await resized('#900001')).toEqual({ Height: 6, GrossSideArea: 24 });
    expect(warn.mock.calls.flat().join()).toContain('NetSideArea of wall #900000 is taken out');
  });

  it('lose a net area without a gross one when the size of the wall is not known either', async () => {
    // The plain factor would double the openings too.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, view } = await blank((text) => text.replace(METRE, STICK), WALL.replace('OWN', '#900001').replace('#900003,', ''));
    view.setQuantityExtractor((id) => extractQuantitiesOnDemand(store, id));
    scaleWallQuantities(store, view, 900000, 2);
    expect(values(view, store, 900000)).toEqual({ Height: 6 });
    expect(warn.mock.calls.flat().join()).toContain('NetSideArea of wall #900000 is taken out');
  });

  it('refuse the change where the view cannot take that net area out', async () => {
    await expect(resized('#900001', false)).rejects.toThrow('NetSideArea of wall #900000 cannot follow its new height');
  });
});
