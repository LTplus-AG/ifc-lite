/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A model with a type's own quantities, and what the session and the saved file say of them (#14775). */

import { IfcParser, extractProjectUnits, extractTypeQuantitiesOnDemand, readCurrentTypeQuantities, type quantitySiScale } from '@ifc-lite/parser';
import type { IfcAttributeValue } from '@ifc-lite/data';
import { MutablePropertyView, replayQuantityMutation, type Mutation, type NewEntity } from '@ifc-lite/mutations';
import { StepExporter } from '../step-exporter.js';

export const WALL = 20, TYPE = 21, SET = 'Qto_Type';

/** A metre file whose units from `#30` on are not in the project's unit assignment. */
const file = ({ schema = 'IFC4', assigned = '#2,#3,#4,#5', extra = [] as string[], members = '' } = {}) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${[
    "#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#8);",
    '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
    '#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
    '#5=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);',
    `#8=IFCUNITASSIGNMENT((${assigned}));`,
    `#${WALL}=IFCWALL('0WallGlobalId000000020',$,'Wall',$,$,$,$,$,$);`,
    `#${TYPE}=IFCWALLTYPE('0WallTypeGlobalId00021',$,'Type',$,$,(#23),$,$,$,.STANDARD.);`,
    `#22=IFCRELDEFINESBYTYPE('0RelTypeGlobalId000022',$,$,$,(#${WALL}),#${TYPE});`,
    `#23=IFCELEMENTQUANTITY('0QuantitySetGlobalId23',$,'${SET}',$,$,(#24,#25,#26,#27,#28${members}));`,
    "#24=IFCQUANTITYLENGTH('Plain',$,$,3.,$);",
    "#25=IFCQUANTITYLENGTH('Stated',$,#30,30.,$);",
    "#26=IFCQUANTITYAREA('Sibling',$,#31,5.,$);",
    "#27=IFCQUANTITYLENGTH('Odd',$,#31,6.,$);",
    "#28=IFCQUANTITYCOUNT('Pieces',$,$,7.,$);",
    '#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    '#31=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);',
    '#33=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);',
    '#34=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#2);',
    "#35=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#34);",
    "#37=IFCCONTEXTDEPENDENTUNIT(#33,.LENGTHUNIT.,'course');",
    '#38=IFCDERIVEDUNITELEMENT(#2,2);', "#39=IFCDERIVEDUNIT((#38),.USERDEFINED.,'metre squared');",
    '#60=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048006),#2);', "#61=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'FOOT',#60);",
    ...extra,
  ].join('\n')}
ENDSEC;
END-ISO-10303-21;
`;

const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
export async function open(options?: Parameters<typeof file>[0]) {
  return { store: await parse(new TextEncoder().encode(file(options))), view: new MutablePropertyView(null, 'm') };
}

export type Session = Awaited<ReturnType<typeof open>>;
/** The type's quantities as the session shows them and as the saved file has them. */
export async function both({ store, view }: Session, schema: 'IFC4' | 'IFC2X3' | 'IFC4X3' = 'IFC4') {
  const read = readCurrentTypeQuantities(store, WALL, view);
  const { content, stats } = new StepExporter(store, view).export({ schema, applyMutations: true });
  const saved = await parse(content);
  const members = (sets: { name: string; quantities: { name: string }[] }[] | undefined) => (sets ?? []).flatMap(set => set.quantities.map(q => ({ set: set.name, ...q })));
  return {
    read, warnings: stats.unitWarnings ?? [], units: extractProjectUnits(saved.source, saved.entityIndex),
    card: members(read.value?.quantities) as ReturnType<typeof rows>, file: members(extractTypeQuantitiesOnDemand(saved, WALL)?.quantities) as ReturnType<typeof rows>,
  };
}
const rows = () => [] as Array<{ set: string } & Parameters<typeof quantitySiScale>[0]>;

/** What the edits in `write` recorded, as one step the user can take back. */
export function edits({ view }: Session, write: () => unknown): Mutation[] {
  const before = new Set(view.getMutations().map(({ id }) => id));
  write();
  return view.getMutations().filter(({ id }) => !before.has(id));
}

/** Takes one step back, or makes it again, as the viewer's undo and redo do. */
export function step({ view }: Session, written: readonly Mutation[], direction: 'undo' | 'redo', added = new Map<number, NewEntity>()): Map<number, NewEntity> {
  const undo = direction === 'undo';
  for (const edit of undo ? [...written].reverse() : written) {
    const { entityId } = edit, value = undo ? edit.oldValue : edit.newValue;
    const write = (): unknown => {
      if (edit.setOverlay) return view.restoreSetOverlay(edit.setOverlay[undo ? 'before' : 'after']);
      switch (edit.type) {
        case 'CREATE_QUANTITY': case 'UPDATE_QUANTITY':
          return undo && edit.type === 'CREATE_QUANTITY' ? view.removeQuantityMutation(entityId, edit.psetName!, edit.propName)
            : replayQuantityMutation(view, edit, direction, true);
        case 'UPDATE_POSITIONAL_ATTRIBUTE': {
          const index = Number(edit.attributeName!.slice(1));
          return undo && value == null ? view.removePositionalMutation(entityId, index)
            : view.setPositionalAttribute(entityId, index, value as IfcAttributeValue, true);
        }
        case 'UPDATE_ENTITY_TYPE':
          return value ? view.setEntityType(entityId, String(value), undefined, undefined, true) : view.removeTypeMutation(entityId);
        case 'DELETE_ENTITY': return undo ? view.restoreFromTombstone(entityId) : view.deleteEntity(entityId);
        case 'CREATE_ENTITY':
          if (!undo) return view.restoreNewEntity(added.get(entityId)!);
          added.set(entityId, view.getNewEntity(entityId)!);
          return view.deleteEntity(entityId);
        default: throw new Error(`The test cannot ${direction} ${edit.type}`);
      }
    };
    view.replayRecord(edit, direction, write);
  }
  return added;
}
