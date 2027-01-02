/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { expect, it } from 'vitest';
import { MergedExporter } from './merged-exporter.js';
import { filterHiddenRefsFromRelationshipLine } from './reference-line-filter.js';
import { StepExporter } from './step-exporter.js';

// #15065. The layer also covers the surviving wall's representation.
const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('layer.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,#2,$,.NOTDEFINED.);
#2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));
#3=IFCSHAPEREPRESENTATION(#4,'Axis','Curve2D',(#5));
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);
#5=IFCPOLYLINE((#7,#8));
#6=IFCAXIS2PLACEMENT3D(#9,$,$);
#7=IFCCARTESIANPOINT((0.,0.));
#8=IFCCARTESIANPOINT((1.,0.));
#9=IFCCARTESIANPOINT((0.,0.,0.));
#10=IFCPOLYLINE((#8,#7));
#11=IFCCURVESTYLE('Removed',$,$,#12,$);
#12=IFCCOLOURRGB($,1.,0.,0.);
#13=IFCSTYLEDITEM(#10,(#11),$);
#15=IFCPRESENTATIONLAYERWITHSTYLE('Axis',$,(#3,#10),$,.T.,.F.,.F.,(#11));
ENDSEC;
END-ISO-10303-21;`;

it.each(['direct', 'visible', 'merge', 'edited merge'])('keeps empty LayerStyles on %s export', async mode => {
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const mutationView = new MutablePropertyView(dataStore.properties, 'layer');
  const omitted = new Set([10, 11]);
  if (mode === 'direct' || mode === 'edited merge') {
    for (const id of omitted) mutationView.deleteEntity(id);
  }

  const result = mode === 'merge' || mode === 'edited merge'
    ? await new MergedExporter([{ id: 'layer', name: 'Layer', dataStore, mutationView }])
        .exportAsync({
          schema: 'IFC4',
          visibleOnly: true,
          ...(mode === 'merge' && { hiddenEntityIdsByModel: new Map([['layer', omitted]]) }),
        })
    : new StepExporter(dataStore, mutationView).export({
        schema: 'IFC4', ...(mode === 'visible' && { visibleOnly: true, hiddenEntityIds: omitted }),
      });
  const text = new TextDecoder().decode(result.content);
  const representation = text.match(/(#\d+)=IFCSHAPEREPRESENTATION\(/)?.[1];
  expect(representation).toBeDefined();
  expect(text).toContain(`IFCPRESENTATIONLAYERWITHSTYLE('Axis',$,(${representation}),$,.T.,.F.,.F.,());`);
  expect(text).not.toContain("'Removed'");
  expect(text).not.toContain('IFCSTYLEDITEM(');
  const defined = new Set(Array.from(text.matchAll(/(#\d+)=/g), m => m[1]));
  for (const ref of text.match(/#\d+/g) ?? []) expect(defined.has(ref)).toBe(true);
});

it('retains surviving styles but requires at least one assigned item', () => {
  const line = "#15=IFCPRESENTATIONLAYERWITHSTYLE('Axis',$,(#3),$,.T.,.F.,.F.,(#11,#14));";
  const omit = (id: number) => filterHiddenRefsFromRelationshipLine(line, ref => ref === id, 'IFC4');
  expect(omit(11)).toContain(',(#14));');
  expect(omit(3)).toBeNull();
});
