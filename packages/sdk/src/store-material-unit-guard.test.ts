/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A material layer set sizes the slab it is given to, in metres of the first
 * project (#14634). On an element of a project in another length unit the
 * assignment is refused before the relationship is written.
 */

import { describe, expect, it } from 'vitest';
import { readRelatedLists } from '@ifc-lite/create';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { createModellingStoreBackendWithoutStoreys } from './store-modelling-backend-without-storeys.js';

const METRE = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)';
const MILLIMETRE = 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)';

/** Of the second project: a slab without a type, a slab type, and the slab it types. */
const SLAB = 40, TYPE = 60, TYPED = 50;

/** A 4 x 4 x 0.2 slab at the origin of the storey, with ids from `at` on. */
function slab(at: number, perMetre: number): string {
  const real = (metres: number) => (metres * perMetre).toFixed(3);
  return `#${at}=IFCSLAB('0Layer00000000000000${at}',$,'S',$,$,#${at + 1},#${at + 2},$,.FLOOR.);
#${at + 1}=IFCLOCALPLACEMENT(#31,#5);
#${at + 2}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${at + 3}));
#${at + 3}=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#${at + 4}));
#${at + 4}=IFCEXTRUDEDAREASOLID(#${at + 5},#5,#14,${real(0.2)});
#${at + 5}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#13,${real(4)},${real(4)});`;
}

/** A file whose first project is in metres and whose second one, with the slabs, is in `unit`. */
async function session(unit: string, perMetre: number) {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Layer0000000000000001',$,'P',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=${METRE};
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCPROJECT('0Layer0000000000000006',$,'Q',$,$,$,$,(#10),#7);
#7=IFCUNITASSIGNMENT((#8));
#8=${unit};
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#11=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#12=IFCCARTESIANPOINT((0.,0.));
#13=IFCAXIS2PLACEMENT2D(#12,$);
#14=IFCDIRECTION((0.,0.,1.));
#20=IFCBUILDING('0Layer0000000000000020',$,'B',$,$,#21,$,$,.ELEMENT.,$,$,$);
#21=IFCLOCALPLACEMENT($,#5);
#22=IFCRELAGGREGATES('0Layer0000000000000022',$,$,$,#6,(#20));
#30=IFCBUILDINGSTOREY('0Layer0000000000000030',$,'L',$,$,#31,$,$,.ELEMENT.,0.);
#31=IFCLOCALPLACEMENT(#21,#5);
#32=IFCRELAGGREGATES('0Layer0000000000000032',$,$,$,#20,(#30));
#33=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Layer0000000000000033',$,$,$,(#40,#50),#30);
${slab(SLAB, perMetre)}
${slab(TYPED, perMetre)}
#60=IFCSLABTYPE('0Layer0000000000000060',$,'T',$,$,$,$,$,$,.FLOOR.);
#61=IFCRELDEFINESBYTYPE('0Layer0000000000000061',$,$,$,(#50),#60);
ENDSEC;
END-ISO-10303-21;
`);
  const store = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const sdk = createModellingStoreBackendWithoutStoreys(() => ({ modelId: 'm', store, editor, mutationView: view, ownerHistoryId: null }));
  const layerSet = sdk.addMaterialLayerSet('m', { MaterialLayers: [{ LayerThickness: 0.3 }] }).expressId;
  const usage = sdk.addMaterialLayerSetUsage('m', { ForLayerSet: layerSet, LayerSetDirection: 'AXIS3', OffsetFromReferenceLine: 0 }).expressId;
  return {
    sdk, layerSet, usage,
    snapshot: () => structuredClone({ entities: [...view.getNewEntities()], mutations: view.getMutations(), changes: view.getEffectiveChanges() }),
    materialOf: (id: number) => readRelatedLists(store, 'IfcRelAssociatesMaterial', view).find(rel => rel.relatedIds.includes(id))?.relatingId,
    /** The extrusion depth of the slab in the exported file. */
    depth(id: number): number {
      const text = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
      return Number(new RegExp(`^#${id + 4}\\s*=\\s*IFCEXTRUDEDAREASOLID\\(.*,\\s*([0-9.E+-]+)\\);`, 'm').exec(text)?.[1]);
    },
  };
}

describe('a material on an element of a second project (#14634)', () => {
  it.each([['a slab', SLAB], ['a type', TYPE]])('refuses a layer set and its usage on %s in another length unit, and writes nothing', async (_name, id) => {
    const m = await session(MILLIMETRE, 1000);
    const before = m.snapshot();
    for (const material of [m.layerSet, m.usage]) {
      expect(() => m.sdk.assignMaterial('m', material, [id])).toThrow(/length unit/);
      expect(m.snapshot()).toEqual(before);
    }
  });

  it('sizes a slab, and the slabs of a type, in the same length unit', async () => {
    const m = await session(METRE, 1);
    m.sdk.assignMaterial('m', m.layerSet, [SLAB]);
    m.sdk.assignMaterial('m', m.layerSet, [TYPE]);
    expect(m.depth(SLAB)).toBeCloseTo(0.3, 9);
    expect(m.depth(TYPED)).toBeCloseTo(0.3, 9);
  });

  it('assigns a plain material in any length unit, and resizes nothing', async () => {
    const m = await session(MILLIMETRE, 1000);
    const material = m.sdk.addMaterial('m', { Name: 'Concrete' }).expressId;
    m.sdk.assignMaterial('m', material, [SLAB, TYPE]);
    expect([m.materialOf(SLAB), m.materialOf(TYPE)]).toEqual([material, material]);
    expect(m.depth(SLAB)).toBe(200);
  });
});
