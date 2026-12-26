/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14842: a reference inside a comment in the member list of a set names nothing when the set is written again. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const guid = (id: number): string => `1${'A'.repeat(18)}${String(id).padStart(3, '0')}`;

/** Wall #1 with property set `P` (#11), whose member list is `list`. No set names #12. */
const model = (schema: Schema, list: string): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'W1',$,$,$,$,$${schema === 'IFC2X3' ? '' : ',$'});
#6=IFCPROJECT('${guid(6)}',$,'P',$,$,$,$,$,$);
#9=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#11=IFCPROPERTYSET('${guid(11)}',$,'P',$,${list});
#12=IFCPROPERTYSINGLEVALUE('Ghost',$,IFCLABEL('no'),$);
#21=IFCRELDEFINESBYPROPERTIES('${guid(21)}',$,$,$,(#1),#11);
ENDSEC;
END-ISO-10303-21;
`;

async function open(text: string) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  return { store, view };
}

const properties = ({ view }: Awaited<ReturnType<typeof open>>): string[] => view.getForEntity(1)
  .map(set => `${set.name}{${set.properties.map(p => `${p.name}=${String(p.value)}`).sort().join()}}`);

describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('#14842 a comment in the member list of a set in %s', schema => {
  it.each(['(#10,#9 /* was #12 */)', '(#10 /* (#12) */,#9)', '(/* #12 */ #10,#9)', '(#10,#9) /* (#12) */'])('%s names two properties', async list => {
    const { store, view } = await open(model(schema, list));
    view.setProperty(1, 'P', 'N', 'x', PropertyValueType.Label);
    const saved = new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);
    expect(properties(await open(saved))).toEqual(['P{Keep=kept,N=x}']);
    // The untouched member is still the record of the file, and nobody took the one in the comment.
    const members = [...saved.matchAll(/=IFCPROPERTYSET\([^\n]*\(([^()]*)\)\);/g)].map(match => match[1].split(','));
    expect(members).toHaveLength(1);
    expect(members[0]).toHaveLength(2);
    expect(members[0]).toContain('#9');
    expect(members[0]).not.toContain('#12');
    expect(saved).toContain("#12=IFCPROPERTYSINGLEVALUE('Ghost'");
  });
});
