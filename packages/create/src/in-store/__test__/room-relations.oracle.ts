/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A small model with one storey, and readers for the spatial relations of its saved file (#14636, #14892). */

import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import type { RoomCandidate } from '../room-candidates.js';
import type { LayoutFace, Pt } from '../room-layout-core.js';

export const BUILDING = 13, STOREY = 42;
export const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-23T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1CCCCCCCCCCCCCCCCCCCC1',$,'P',$,$,$,$,(#5),#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#7,$);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,$,$);
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);
#10=IFCLOCALPLACEMENT($,#7);
#11=IFCSITE('1CCCCCCCCCCCCCCCCCCC11',$,'Site',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);
#12=IFCLOCALPLACEMENT(#10,#7);
#13=IFCBUILDING('1CCCCCCCCCCCCCCCCCCC13',$,'Building',$,$,#12,$,$,.ELEMENT.,$,$,$);
#14=IFCLOCALPLACEMENT(#12,#7);
#42=IFCBUILDINGSTOREY('1CCCCCCCCCCCCCCCCCCC42',$,'Storey',$,$,#14,$,$,.ELEMENT.,0.);
#43=IFCRELAGGREGATES('1CCCCCCCCCCCCCCCCCCC43',$,$,$,#1,(#11));
#44=IFCRELAGGREGATES('1CCCCCCCCCCCCCCCCCCC44',$,$,$,#11,(#13));
#45=IFCRELAGGREGATES('1CCCCCCCCCCCCCCCCCCC45',$,$,$,#13,(#42));
#50=IFCPERSON($,'Tester',$,$,$,$,$,$);
#51=IFCORGANIZATION($,'Tests',$,$,$);
#52=IFCPERSONANDORGANIZATION(#50,#51,$);
#53=IFCAPPLICATION(#51,'1','Tests','tests');
#54=IFCOWNERHISTORY(#52,#53,$,.ADDED.,$,$,$,1700000000);
ENDSEC;
END-ISO-10303-21;
`;

export type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
export const modelIn = (schema: Schema) => MODEL.replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema === 'IFC4X3' ? 'IFC4X3_ADD2' : schema}'))`);

export async function open(text = MODEL) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  const save = (schema: Schema = 'IFC4') => new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);
  return { store, view, editor: new StoreEditor(store, view), save };
}
export type Session = Awaited<ReturnType<typeof open>>;

const ids = (list: string) => list.split(',').map(ref => Number(ref.trim().slice(1)));
/** The `RelatingObject` of every IfcRelAggregates, or relation of another `type`, in the file that lists `id` as a part, once per listing. */
export const wholesOf = (text: string, id: number, type: 'IFCRELAGGREGATES' | 'IFCRELNESTS' = 'IFCRELAGGREGATES') => [...text.matchAll(new RegExp(`^#\\d+=${type}\\('[^']*',[^,]*,[^,]*,[^,]*,#(\\d+),\\(([^)]*)\\)\\);`, 'gm'))]
  .flatMap(([, whole, parts]) => ids(parts).filter(part => part === id).map(() => Number(whole)));
/** The `RelatingStructure` of every IfcRelContainedInSpatialStructure in the file that lists `id`. */
export const containersOf = (text: string, id: number) => [...text.matchAll(/^#\d+=IFCRELCONTAINEDINSPATIALSTRUCTURE\('[^']*',[^,]*,[^,]*,[^,]*,\(([^)]*)\),#(\d+)\);/gm)]
  .filter(([, elements]) => ids(elements).includes(id)).map(([, , container]) => Number(container));

export const face = (id: number, x0: number, x1: number): LayoutFace => {
  const ring: Pt[] = [[x0, 20], [x1, 20], [x1, 23], [x0, 23]];
  return { face: id, centre: ring, inner: ring, outer: ring };
};
export const candidate = (id: number, x0: number, x1: number, expressId: number): RoomCandidate => ({
  ...face(id, x0, x1), grossArea: 3 * (x1 - x0), netArea: 3 * (x1 - x0), interior: [(x0 + x1) / 2, 21.5], taken: true, room: { expressId, boundary: 'inner' },
});
/** Every reference in the file that points to a record it does not have. */
export const missingRefs = (text: string) => {
  const records = new Set([...text.matchAll(/^#(\d+)=/gm)].map(([, id]) => id));
  return [...text.replace(/'(?:[^']|'')*'/g, '').matchAll(/#(\d+)/g)].map(([, id]) => id).filter(id => !records.has(id));
};
