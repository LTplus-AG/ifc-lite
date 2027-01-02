/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { QuantityType, type QuantitySet } from '@ifc-lite/data';
import { IfcParser, extractTypeEntityOwnQuantities, quantitySetsUnchanged } from './index.js';
import { extractProjectUnits } from './project-units.js';
import { extractQuantitiesOnDemand } from './columnar-parser.js';
import { readCurrentTypeQuantities } from './current-type-quantities.js';
import { scaledQuantityValue } from './measure-unit-scale.js';
import { missingMeasurements } from './quantity-collect.js';
import type { QuantityJournalView } from './quantity-journal-match.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function makeIfc(quantityValue: string): string {
  return `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#30);
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#101=IFCWALL('0WallA0000000000000001A',$,'Wall A',$,$,$,$,$,$);
#120=IFCQUANTITYLENGTH('Length',$,$,${quantityValue},$);
#122=IFCELEMENTQUANTITY('0Qset00000000000000122A',$,'Qto_WallBaseQuantities',$,$,(#120));
#123=IFCRELDEFINESBYPROPERTIES('0Rel00000000000000123A',$,$,$,(#101),#122);
ENDSEC;
END-ISO-10303-21;
`;
}

function makeTypeOwnedIfc(lengthValue: string, unitRef = '$'): string {
  return `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t-type','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#30);
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#32=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCWALLTYPE('0Type000000000000000010',$,'Wall Type',$,$,(#22),$,$,$,.STANDARD.);
#11=IFCWALL('0Wall000000000000000011',$,'Wall 1',$,$,$,$,$,$);
#12=IFCRELDEFINESBYTYPE('0RelT000000000000000012',$,$,$,(#11),#10);
#20=IFCQUANTITYLENGTH('Length',$,${unitRef},${lengthValue},$);
#21=IFCQUANTITYLENGTH('Width',$,$,0.2,$);
#22=IFCELEMENTQUANTITY('0Qset000000000000000022',$,'Qto_WallBaseQuantities',$,$,(#20,#21));
ENDSEC;
END-ISO-10303-21;
`;
}

function makeTypeJournalView(
  typeId: number,
  editedName: string,
  editedValue: number,
): QuantityJournalView {
  return {
    getMutationRevision: () => 1,
    isDeleted: () => false,
    getNewEntities: () => [],
    getNewEntity: () => null,
    getPositionalMutationsForEntity: () => null,
    getAttributeMutationsForEntity: () => [],
    getMutationsForEntity: (id) => (id === typeId
      ? [{ type: 'UPDATE_QUANTITY', entityId: typeId, psetName: 'Qto_WallBaseQuantities', propName: editedName, newValue: editedValue }]
      : []),
    getQuantityMutation: (id, qsetName, qtyName) => (
      id === typeId && qsetName === 'Qto_WallBaseQuantities' && qtyName === editedName ? {} : undefined
    ),
    isQuantitySetDeleted: () => false,
    getQuantitiesForEntity: (id, baseProvider): QuantitySet[] => {
      const sets = baseProvider(id);
      if (id !== typeId) return sets;
      return sets.map((set) => (set.name !== 'Qto_WallBaseQuantities' ? set : {
        ...set,
        quantities: set.quantities.map((q) => (
          q.name === editedName ? { name: q.name, type: q.type, value: editedValue, unit: q.unit } : q
        )),
      }));
    },
  };
}

describe('scaledQuantityValue distinguishes missing ($) from explicit 0. (#16209)', () => {
  it('returns "$" for an omitted measurement and 0 for an explicit 0.', async () => {
    const missingStore = await new IfcParser().parseColumnar(new TextEncoder().encode(makeIfc('$')).buffer as ArrayBuffer);
    const zeroStore = await new IfcParser().parseColumnar(new TextEncoder().encode(makeIfc('0.')).buffer as ArrayBuffer);

    const missingQty = extractQuantitiesOnDemand(missingStore, 101)[0].quantities[0];
    const zeroQty = extractQuantitiesOnDemand(zeroStore, 101)[0].quantities[0];

    expect(scaledQuantityValue(missingQty, extractProjectUnits(missingStore.source, missingStore.entityIndex))).toBe('$');
    expect(scaledQuantityValue(zeroQty, extractProjectUnits(zeroStore.source, zeroStore.entityIndex))).toBe(0);
    expect(Object.keys(missingQty)).not.toContain('missingMeasurement');
  });

  it('preserves missing marker across type-owned sibling edits and detects explicit $ -> 0. edits', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(makeTypeOwnedIfc('$')).buffer as ArrayBuffer);
    const units = extractProjectUnits(store.source, store.entityIndex);

    // Editing sibling Width must keep Length marked missing in both WeakSet and symbol.
    const siblingView = makeTypeJournalView(10, 'Width', 0.25);
    const siblingRead = readCurrentTypeQuantities(store, 11, siblingView);
    expect(siblingRead.status).toBe('available');
    const siblingQs = siblingRead.value?.quantities[0].quantities ?? [];
    const lengthAfterSibling = siblingQs.find((q) => q.name === 'Length')!;
    const widthAfterSibling = siblingQs.find((q) => q.name === 'Width')!;
    expect(missingMeasurements.has(lengthAfterSibling)).toBe(true);
    expect(Reflect.get(lengthAfterSibling, MISSING_MEASUREMENT_SYMBOL)).toBe(true);
    expect(scaledQuantityValue(lengthAfterSibling, units)).toBe('$');
    expect(widthAfterSibling.value).toBe(0.25);
    expect(Reflect.get(widthAfterSibling, MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();

    // Explicitly editing Length from $ -> 0. must NOT be treated as unchanged and must clear the missing marker.
    const zeroEditView = makeTypeJournalView(10, 'Length', 0);
    const baseMissing = { name: 'Length', type: QuantityType.Length, value: 0 };
    Object.defineProperty(baseMissing, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
    expect(quantitySetsUnchanged(
      zeroEditView,
      10,
      'Qto_WallBaseQuantities',
      [{ name: 'Qto_WallBaseQuantities', globalId: '0Qset000000000000000022', quantities: [baseMissing] }],
      [{ name: 'Qto_WallBaseQuantities', globalId: '0Qset000000000000000022', quantities: [{ name: 'Length', type: QuantityType.Length, value: 0 }] }],
    )).toBe(false);

    const zeroRead = readCurrentTypeQuantities(store, 11, zeroEditView);
    expect(zeroRead.status).toBe('available');
    const lengthAfterZero = zeroRead.value?.quantities[0].quantities.find((q) => q.name === 'Length')!;
    expect(lengthAfterZero.value).toBe(0);
    expect(missingMeasurements.has(lengthAfterZero)).toBe(false);
    expect(Reflect.get(lengthAfterZero, MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();
    expect(scaledQuantityValue(lengthAfterZero, units)).toBe(0);
  });

  it('preserves missing markers in strict extractTypeEntityOwnQuantities with explicit unit and still rejects invalid values', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(makeTypeOwnedIfc('$', '#32')).buffer as ArrayBuffer);
    const view = makeTypeJournalView(10, 'Width', 0.25);
    const own = extractTypeEntityOwnQuantities(store, 10, view);
    const length = own[0].quantities.find((q) => q.name === 'Length')!;
    expect(length.explicitUnitType).toBe('LENGTHUNIT');
    expect(missingMeasurements.has(length)).toBe(true);
    expect(Reflect.get(length, MISSING_MEASUREMENT_SYMBOL)).toBe(true);

    const invalidStore = await new IfcParser().parseColumnar(new TextEncoder().encode(makeTypeOwnedIfc("'bad'", '#32')).buffer as ArrayBuffer);
    expect(() => extractTypeEntityOwnQuantities(invalidStore, 10, view)).toThrow('Current type quantity measure is unreadable');
    expect(readCurrentTypeQuantities(invalidStore, 11, view).reason).toBe('Native type quantity value is unavailable');
  });
});
