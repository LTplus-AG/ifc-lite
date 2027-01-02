/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14995: a file that declares a length unit without declaring an area or
 * volume unit writes and reads omitted areas and volumes in the square and cube
 * of the length unit, never in m² and m³.
 */
import { describe, expect, it } from 'vitest';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { extractProjectUnits, extractPropertiesOnDemand, quantitySiScale, type IfcDataStore } from '@ifc-lite/parser';
import { IfcCreator } from '../ifc-creator.js';
import { parse } from './__test__/storey-fixtures.oracle.js';
import { deriveAuthoredBaseQuantities } from './base-quantities.js';
import { projectMeasureScales } from './project-measure-scales.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { WALL_QTO } from './storey/wall-height-quantities.js';
import { addWallToStore } from './wall.js';

const METRE = /IFCSIUNIT\(\*,\.LENGTHUNIT\.,\$,\.METRE\.\)/;
const AREA_LINE = /^#(\d+)=IFCSIUNIT\(\*,\.AREAUNIT\.,\$,\.SQUARE_METRE\.\);\r?\n/m;
const VOL_LINE = /^#(\d+)=IFCSIUNIT\(\*,\.VOLUMEUNIT\.,\$,\.CUBIC_METRE\.\);\r?\n/m;

/** Remove explicit AREAUNIT and VOLUMEUNIT from a fresh model and rewrite LENGTHUNIT. */
async function withoutAreaAndVolume(lengthUnit: string, extraUnits = ''): Promise<{ store: IfcDataStore; view: MutablePropertyView; storeyId: number }> {
  const creator = new IfcCreator({ Name: 'OmittedAreaVolume' });
  const storeyId = creator.addIfcBuildingStorey({ Name: 'GF', Elevation: 0 });
  let text = creator.toIfc().content;
  const areaId = text.match(AREA_LINE)?.[1];
  const volId = text.match(VOL_LINE)?.[1];
  expect(areaId, 'fixture declares AREAUNIT').toBeTruthy();
  expect(volId, 'fixture declares VOLUMEUNIT').toBeTruthy();
  text = text.replace(AREA_LINE, '').replace(VOL_LINE, '');
  text = text.replace(new RegExp(`,#${areaId}\\b|#${areaId},`, 'g'), '');
  text = text.replace(new RegExp(`,#${volId}\\b|#${volId},`, 'g'), '');
  text = text.replace(METRE, lengthUnit);
  if (extraUnits) text = text.replace(/ENDSEC;\s*END-ISO/, `${extraUnits}\nENDSEC;\nEND-ISO`);
  const store = await parse(text);
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  view.setQuantityExtractor((id, asking, occurrence) => deriveAuthoredBaseQuantities(store, asking, occurrence));
  return { store, view, storeyId };
}

describe('omitted area and volume units follow the length unit on write and read-back (#14995)', () => {
  it('writes a 5 × 3 × 0.2 m wall in mm² and mm³ in a millimetre file without area/volume units and reads back 15 m² and 3 m³', async () => {
    const { store, view, storeyId } = await withoutAreaAndVolume('IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)');
    const units = extractProjectUnits(store.source, store.entityIndex);
    expect(units.unitForMeasure('IfcAreaMeasure')).toEqual({ symbol: 'mm²', siScale: 1e-6 });
    expect(units.unitForMeasure('IfcVolumeMeasure')).toEqual({ symbol: 'mm³', siScale: 1e-9 });
    expect(projectMeasureScales(store).areaUnitScale).toBeCloseTo(1e-6, 12);
    expect(projectMeasureScales(store).volumeUnitScale).toBeCloseTo(1e-9, 15);

    const editor = new StoreEditor(store, view);
    const { wallId } = addWallToStore(editor, resolveSpatialAnchor(store, storeyId, view), {
      Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3,
    });
    const qto = view.getQuantitiesForEntity(wallId).find((s) => s.name === WALL_QTO);
    const byName = new Map(qto?.quantities.map((q) => [q.name, q]) ?? []);
    const area = byName.get('GrossSideArea')!;
    const volume = byName.get('GrossVolume')!;
    expect(area.value).toBeCloseTo(15e6, 2);
    expect(volume.value).toBeCloseTo(3e9, 0);
    expect(area.value * quantitySiScale(area, units)).toBeCloseTo(15, 9);
    expect(volume.value * quantitySiScale(volume, units)).toBeCloseTo(3, 9);
  });

  it('writes a 5 × 3 × 0.2 m wall in ft² and ft³ in a foot file without area/volume units and reads back 15 m² and 3 m³', async () => {
    const footUnit = "IFCCONVERSIONBASEDUNIT(#900010,.LENGTHUNIT.,'FOOT',#900011)";
    const extra = [
      '#900010=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);',
      '#900011=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#900012);',
      '#900012=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    ].join('\n');
    const { store, view, storeyId } = await withoutAreaAndVolume(footUnit, extra);
    const units = extractProjectUnits(store.source, store.entityIndex);
    expect(units.unitForMeasure('IfcAreaMeasure')?.symbol).toBe('ft²');
    expect(units.unitForMeasure('IfcAreaMeasure')?.siScale).toBeCloseTo(0.3048 ** 2, 12);
    expect(units.unitForMeasure('IfcVolumeMeasure')?.symbol).toBe('ft³');
    expect(units.unitForMeasure('IfcVolumeMeasure')?.siScale).toBeCloseTo(0.3048 ** 3, 12);

    const editor = new StoreEditor(store, view);
    const { wallId } = addWallToStore(editor, resolveSpatialAnchor(store, storeyId, view), {
      Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3,
    });
    const qto = view.getQuantitiesForEntity(wallId).find((s) => s.name === WALL_QTO);
    const byName = new Map(qto?.quantities.map((q) => [q.name, q]) ?? []);
    const area = byName.get('GrossSideArea')!;
    const volume = byName.get('GrossVolume')!;
    expect(area.value * quantitySiScale(area, units)).toBeCloseTo(15, 6);
    expect(volume.value * quantitySiScale(volume, units)).toBeCloseTo(3, 6);
  });
});
