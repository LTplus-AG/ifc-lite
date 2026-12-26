// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

it('applies a repeated deletion after a previously replayed relationship (#15105)', async () => {
  const source = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    "#1=IFCPROJECT('1A00000000000000000001',$,'Project',$,$,$,$,$,$);",
    "#10=IFCWALL('1A00000000000000000010',$,'Wall',$,$,$,$,$);",
    "#31=IFCPROPERTYSET('1A00000000000000000031',$,'P',$,());",
    "#32=IFCRELDEFINESBYPROPERTIES('1A00000000000000000032',$,$,$,(#10),#31);",
    "#41=IFCPROPERTYSET('1A00000000000000000041',$,'P',$,());",
    "#42=IFCRELDEFINESBYPROPERTIES('1A00000000000000000042',$,$,$,(#60),#41);",
    "#60=IFCWALL('1A00000000000000000060',$,'Other wall',$,$,$,$,$);",
    'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
  const makeView = () => {
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(60);
    view.setOnDemandExtractor((id, current = view, owner = id) => extractPropertiesOnDemand(store, id, current, owner));
    return view;
  };
  const authored = makeView();
  authored.deletePropertySet(10, 'P');
  const relation = authored.createEntity('IfcRelDefinesByProperties', ['1A00000000000000000061', null, null, null, ['#10'], '#41']);
  const journal = authored.exportMutations();
  const received = makeView();
  received.restoreNewEntity(relation);
  received.importMutations(journal);
  received.importMutations(journal);
  const step = new TextDecoder().decode(new StepExporter(store, received).export({ schema: 'IFC4' }).content);
  expect(step).toMatch(/^#41=/m);
  expect(step).toMatch(/^#42=/m);
  expect(step).not.toMatch(/^#61=/m);
});
