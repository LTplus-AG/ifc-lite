/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect } from 'vitest';
import { StepExporter } from '@ifc-lite/export';
import { iterateEffectiveEntityIds, MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';

export async function open(bytes: Uint8Array) {
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  const editor = new StoreEditor(store, view);
  // Pinned header time: tests compare two saves byte for byte, and the wall clock can tick between them.
  const save = () => new StepExporter(store, view)
    .export({ schema: store.schemaVersion, applyMutations: true, timeStamp: '2026-01-01T00:00:00' }).content;
  return { store, view, editor, save };
}

// Brick and Tile share the entire styled representation. The curve style
// alongside the surface style must survive, including inside a 2X3 assignment.
export function fixture(schema: 'IFC2X3' | 'IFC4' | 'IFC4X3', extra = '') {
  const old = schema === 'IFC2X3';
  const suffix = old ? '' : ',$,$';
  return open(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCMATERIAL('Brick'${suffix});
#21=IFCMATERIAL('Tile'${suffix});
#22=IFCMATERIALDEFINITIONREPRESENTATION('Keep',$,(#24),#20);
#23=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#24),#21);
#24=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#25));
#25=IFCSTYLEDITEM($,(${old ? '#26' : '#27,#28'}),'Mixed');
${old ? '#26=IFCPRESENTATIONSTYLEASSIGNMENT((#27,#28));' : ''}
#27=IFCSURFACESTYLE($,.BOTH.,(#29));
#28=IFCCURVESTYLE($,$,$,#30${old ? '' : ',$'});
#29=IFCSURFACESTYLESHADING(#30${old ? '' : ',0.'});
#30=IFCCOLOURRGB($,1.,0.,0.);
${extra}
ENDSEC;
END-ISO-10303-21;`));
}

// Walk only what is reachable from this material after a fresh STEP parse.
export function appearance(store: IfcDataStore, materialId: number) {
  const attrs = (id: number) => {
    const record = store.getEntity(id);
    expect(record, `dangling reference to #${id}`).not.toBeNull();
    return record!.attributes;
  };
  const defs = [...iterateEffectiveEntityIds(store, null, ['IfcMaterialDefinitionRepresentation'])]
    .filter(({ expressId }) => attrs(expressId)[3] === materialId);
  expect(defs).toHaveLength(1);
  const definition = attrs(defs[0].expressId);
  const links = (id: number, slot: number) => attrs(id)[slot] as number[];
  const repIds = links(defs[0].expressId, 2);
  const itemIds = repIds.flatMap(rep => links(rep, 3));
  const styles = itemIds.flatMap(item => links(item, 1)).flatMap(style => {
      if (store.schemaVersion !== 'IFC2X3') return [style];
      expect(store.getEntity(style)?.type).toBe('IFCPRESENTATIONSTYLEASSIGNMENT');
      return links(style, 0);
    });
  const surfaces = [...new Set(styles.filter(id => store.getEntity(id)?.type === 'IFCSURFACESTYLE'))];
  expect(surfaces).toHaveLength(1);
  const shading = store.getEntity(links(surfaces[0], 2)[0])!;
  const rgb = attrs(Number(shading.attributes[0])).slice(1);
  return { definition, styles, shading, rgb, reps: repIds.map(attrs), items: itemIds.map(attrs), surface: attrs(surfaces[0]) };
}

export function glassFixture(schema: 'IFC2X3' | 'IFC4' | 'IFC4X3') {
  const old = schema === 'IFC2X3';
  return fixture(schema, `
#40=IFCMATERIAL('Glass'${old ? '' : ',$,$'});
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#${old ? 44 : 45}),$);
${old ? '#44=IFCPRESENTATIONSTYLEASSIGNMENT((#45));' : ''}
#45=IFCSURFACESTYLE('Glazing',.POSITIVE.,(#46));
#46=IFCSURFACESTYLERENDERING(#30,0.7,IFCNORMALISEDRATIOMEASURE(0.8),$,$,$,#30,IFCSPECULAREXPONENT(5.),.GLASS.);`);
}
