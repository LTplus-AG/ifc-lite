/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14995: a file that declares LENGTHUNIT = mm without AREAUNIT or VOLUMEUNIT
 * must be read identically across the properties panel, lists, space tags, and
 * zone volume breakdowns (38,673,056.82 mm² = 38.67 m², never 38,673,057 m²).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { QuantityType } from '@ifc-lite/data';
import { extractProjectUnits, IfcParser } from '@ifc-lite/parser';
import { formatQuantityUnit, resolveQuantityDisplay } from './display.js';
import { sourceUnitSymbolForMeasure } from './list-column-units.js';
import { resolveElementTagLabel } from '@/lib/drawing/element-tags.js';
import { zoneQuantitySources } from '@/lib/assistant/adapters/zone-volume-bases.js';
import { useViewerStore } from '@/store';
import { seedModel } from '@/test/properties-panel-harness.js';
import { cleanup } from '@/test/render.js';

const MM_ONLY_SPACE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('mm-only.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCSPACE('0Spac000000000000000001',$,'101',$,$,$,$,'Living',$,$,$);
#11=IFCQUANTITYAREA('NetFloorArea',$,$,38673056.82,$);
#12=IFCQUANTITYVOLUME('NetVolume',$,$,9570000000.,$);
#13=IFCELEMENTQUANTITY('0Qset000000000000000001',$,'Qto_SpaceBaseQuantities',$,$,(#11,#12));
#14=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000001',$,$,$,(#10),#13);
ENDSEC;
END-ISO-10303-21;`;

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

describe('mm-only file without AREAUNIT/VOLUMEUNIT reads consistently across viewer surfaces (#14995)', () => {
  it('agrees across properties display, list columns, room tags, and zone volume bases', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(MM_ONLY_SPACE).buffer as ArrayBuffer);
    const units = extractProjectUnits(store.source, store.entityIndex);

    // Panel display & list column resolver agree on mm² / mm³.
    assert.equal(formatQuantityUnit(QuantityType.Area, units), 'mm²');
    assert.equal(formatQuantityUnit(QuantityType.Volume, units), 'mm³');
    assert.equal(sourceUnitSymbolForMeasure(units, 'IFCAREAMEASURE'), 'mm²');
    assert.equal(sourceUnitSymbolForMeasure(units, 'IFCVOLUMEMEASURE'), 'mm³');

    // Converting 38,673,056.82 mm² to m² gives 38.67 m², never 38,673,057 m².
    const areaDisplay = resolveQuantityDisplay(38673056.82, QuantityType.Area, units, { AREAUNIT: 'm2' });
    assert.equal(areaDisplay.unit, 'm²');
    assert.ok(areaDisplay.converted !== null && Math.abs(areaDisplay.converted - 38.67305682) < 1e-6);

    const volumeDisplay = resolveQuantityDisplay(9570000000, QuantityType.Volume, units, { VOLUMEUNIT: 'm3' });
    assert.equal(volumeDisplay.unit, 'm³');
    assert.ok(volumeDisplay.converted !== null && Math.abs(volumeDisplay.converted - 9.57) < 1e-6);

    // Space tag renders the native value under mm², not m².
    seedModel('m1', 0, store, 10);
    const label = resolveElementTagLabel({
      id: 'tag-1',
      entityId: 10,
      modelId: 'm1',
      anchor: { x: 0, y: 0 },
      offset: { x: 0, y: 0 },
      template: 'auto',
    });
    assert.ok(label && label.endsWith(' mm²'), `expected mm² tag, got: ${label}`);

    // Zone volume bases use the derived mm³ scale (1e-9), not 1.
    const sources = zoneQuantitySources(useViewerStore.getState());
    const spaceSource = sources({ modelId: 'm1', expressId: 10 });
    assert.equal(spaceSource.scale, 1e-9);
    assert.equal(spaceSource.unitStatus, 'available');
  });
});
