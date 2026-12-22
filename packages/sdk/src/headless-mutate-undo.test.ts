/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `createHeadlessMutateAdapter` keeps non-undoable CLI/flow/bulk writes free of
 * compound proxy/record retention by default, and supports explicit
 * `{ recordPropertyUndo: true }` opt-in for interactive hosts with compound undo.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { EntityNode } from '@ifc-lite/query';
import { createHeadlessMutateAdapter } from './headless-mutate.js';
import { MutateNamespace } from './namespaces/mutate.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('sdk-undo.ifc','2026-12-20T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,#30);
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10= IFCWALL('0000000000000000000010',$,'Wall A',$,$,$,$,$,$);
#20= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('R90'),$);
#21= IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(0.24),$);
#22= IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('W-01'),$);
#25= IFCPROPERTYSINGLEVALUE('ClearHeight',$,IFCLENGTHMEASURE(2.75),#31);
#23= IFCPROPERTYSET('0000000000000000000023',$,'Pset_WallCommon',$,(#20,#21,#22,#25));
#24= IFCRELDEFINESBYPROPERTIES('0000000000000000000024',$,$,$,(#10),#23);
ENDSEC;
END-ISO-10303-21;
`;

const parse = (source: string) => {
  const bytes = new TextEncoder().encode(source);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { disableWorkerScan: true },
  );
};

async function createSession(recordPropertyUndo?: boolean) {
  const store = await parse(SOURCE);
  const view = new MutablePropertyView(store.properties, 'm');
  view.setOnDemandExtractor((id, current = view, occ = id) => extractPropertiesOnDemand(store, id, current, occ));
  const adapter = recordPropertyUndo === undefined
    ? createHeadlessMutateAdapter(() => view, ref => ref.modelId === 'm' && ref.expressId === 10 ? null : 'invalid ref')
    : createHeadlessMutateAdapter(() => view, ref => ref.modelId === 'm' && ref.expressId === 10 ? null : 'invalid ref', { recordPropertyUndo });
  const sdk = new MutateNamespace({ mutate: adapter });
  const undo = (n = 1) => undoRecordedMutationOperations(view, n, () => {
    throw new Error('Expected setProperty to record a compound undo inverse');
  });
  const exportAndReopen = async () => {
    const exported = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const text = new TextDecoder().decode(exported.content);
    const reopened = await parse(text);
    const prop = (name: string) => new EntityNode(reopened, 10).properties()
      .find(set => set.name === 'Pset_WallCommon')?.properties
      .find(p => p.name === name);
    return { text, prop };
  };
  return { view, sdk, ref: { modelId: 'm', expressId: 10 }, undo, exportAndReopen };
}

describe('createHeadlessMutateAdapter property undo opt-in', () => {
  it('defaults to non-retaining direct writes for CLI/flow/bulk callers', async () => {
    const { view, sdk, ref } = await createSession();
    sdk.setProperty(ref, 'Pset_WallCommon', 'FireRating', 90);
    let rawDispatched = 0;
    expect(undoRecordedMutationOperations(view, 1, () => { rawDispatched += 1; })).toBe(1);
    expect(rawDispatched).toBe(1);
  });

  it('losslessly restores IFCLABEL(R90), IFCTHERMALTRANSMITTANCEMEASURE(0.24), and IFC unit reference (#31) when opted in', async () => {
    const { view, sdk, ref, undo, exportAndReopen } = await createSession(true);
    sdk.setProperty(ref, 'Pset_WallCommon', 'Reference', 'W-02');
    sdk.setProperty(ref, 'Pset_WallCommon', 'FireRating', 90);
    sdk.setProperty(ref, 'Pset_WallCommon', 'ThermalTransmittance', 1);
    sdk.setProperty(ref, 'Pset_WallCommon', 'ClearHeight', 3);

    expect(undo(3)).toBe(3);
    expect(view.getPropertyMutation(10, 'Pset_WallCommon', 'FireRating')).toBeUndefined();
    expect(view.getPropertyMutation(10, 'Pset_WallCommon', 'ThermalTransmittance')).toBeUndefined();
    expect(view.getPropertyMutation(10, 'Pset_WallCommon', 'ClearHeight')).toBeUndefined();

    const { text, prop } = await exportAndReopen();
    expect(text).toContain("#20= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('R90'),$);");
    expect(text).toContain("#21= IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(0.24),$);");
    expect(text).toContain("#25= IFCPROPERTYSINGLEVALUE('ClearHeight',$,IFCLENGTHMEASURE(2.75),#31);");
    expect(prop('FireRating')).toMatchObject({ value: 'R90', type: PropertyValueType.String, dataType: 'IFCLABEL' });
    expect(prop('ThermalTransmittance')).toMatchObject({ value: 0.24, type: PropertyValueType.Real, dataType: 'IFCTHERMALTRANSMITTANCEMEASURE' });
    expect(prop('ClearHeight')).toMatchObject({ value: 2.75, type: PropertyValueType.Real, dataType: 'IFCLENGTHMEASURE', unit: 'm' });
    expect(prop('Reference')).toMatchObject({ value: 'W-02' });
  });

  it('restores explicit dataType edits, repeated updates, same-type updates, and keeps history intact on refused writes', async () => {
    const { view, sdk, ref, undo, exportAndReopen } = await createSession(true);
    sdk.setProperty(ref, 'Pset_WallCommon', 'Reference', 'W-02');
    sdk.setProperty(ref, 'Pset_WallCommon', 'ThermalTransmittance', 0.35, 'IfcThermalTransmittanceMeasure');
    sdk.setProperty(ref, 'Pset_WallCommon', 'ThermalTransmittance', 1);

    expect(() => sdk.setProperty(ref, 'Pset_WallCommon', 'ThermalTransmittance', -1, 'IfcPositiveLengthMeasure')).toThrow();
    expect(view.getMutations()).toHaveLength(3);

    expect(undo(1)).toBe(1);
    let out = await exportAndReopen();
    expect(out.prop('ThermalTransmittance')).toMatchObject({
      value: 0.35, type: PropertyValueType.Real, dataType: 'IFCTHERMALTRANSMITTANCEMEASURE',
    });

    expect(undo(1)).toBe(1);
    out = await exportAndReopen();
    expect(out.text).toContain("#21= IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(0.24),$);");

    expect(undo(1)).toBe(1);
    expect(view.hasChanges()).toBe(false);

    sdk.setProperty(ref, 'Pset_WallCommon', 'FireRating', 'R90');
    expect(undo(1)).toBe(1);
    expect(view.hasChanges()).toBe(false);
  });
});
