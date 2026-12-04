/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { generateIfcGuid } from '@ifc-lite/encoding';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { reassignElementsToStoreyInStore } from './storey-reassignment.js';

// A moved product leaves a shared containment relationship; the remainder keeps
// the file's relationship and the movers get a split-off copy. The copy must
// carry the file's OwnerHistory as an entity reference, not as the bare integer
// the parsed attribute list holds.
it('keeps the OwnerHistory reference on the containment relationship split by a storey move', async () => {
  const source = (await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'utf8'))
    .replace("#1223=IFCRELCONTAINEDINSPATIALSTRUCTURE('1wCUCVqEn6F9NR5qKQOzAp',$,$,$,(#1262,#1222,#1407),#42);", "#1223=IFCRELCONTAINEDINSPATIALSTRUCTURE('1wCUCVqEn6F9NR5qKQOzAp',#9001,$,$,(#1262,#1222,#1407,#9100),#42);")
    .replace('ENDSEC;\nEND-ISO', "#9001=IFCOWNERHISTORY(#9002,#9003,$,.NOCHANGE.,$,$,$,0);\n#9002=IFCPERSONANDORGANIZATION(#9004,#9005,$);\n#9003=IFCAPPLICATION(#9005,'1','a','a');\n#9004=IFCPERSON($,'p',$,$,$,$,$,$);\n#9005=IFCORGANIZATION($,'o',$,$,$);\n#9100=IFCWALL('2JUHrTM_j3UxZiBnyBfByy',$,'Second',$,$,#9101,$,$,$);\n#9101=IFCLOCALPLACEMENT(#65,#9102);\n#9102=IFCAXIS2PLACEMENT3D(#9103,$,$);\n#9103=IFCCARTESIANPOINT((0.,3.,0.));\nENDSEC;\nEND-ISO");
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
  const point = editor.addEntity('IfcCartesianPoint', [[0, 0, 3]]).expressId;
  const axis = editor.addEntity('IfcAxis2Placement3D', [`#${point}`, null, null]).expressId;
  const placement = editor.addEntity('IfcLocalPlacement', [null, `#${axis}`]).expressId;
  const destination = editor.addEntity('IfcBuildingStorey', [generateIfcGuid(), null, 'Upper', null, null, `#${placement}`, null, '.ELEMENT.', 3]).expressId;
  editor.addEntity('IfcRelAggregates', [generateIfcGuid(), null, null, null, '#36', [`#${destination}`]]);
  reassignElementsToStoreyInStore(store, editor, [9100], 42, destination);
  const text = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  const split = text.split('\n').find(line => line.includes('IFCRELCONTAINEDINSPATIALSTRUCTURE') && line.includes(`#${destination});`));
  expect(split).toBeDefined();
  expect(split).toMatch(/IFCRELCONTAINEDINSPATIALSTRUCTURE\('[^']+',#9001,/);
});
