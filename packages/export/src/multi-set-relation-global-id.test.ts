/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14648: a relation that a split adds never takes a GlobalId another rooted
 * record of the file has, of whatever class, and no name changes otherwise.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, deterministicGlobalId, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { stepString } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const RELATION = '1EEEEEEEEEEEEEEEEEEE40', SEED = `rel-split|${RELATION}|1|22`;
const DERIVED = deterministicGlobalId(SEED), NEXT = deterministicGlobalId(`${SEED}|1`), THIRD = deterministicGlobalId(`${SEED}|2`);

const source = (extra = '', pset = '1DDDDDDDDDDDDDDDDDDD22'): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-23T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',$,'One',$,$,$,$,$,$);
#2=IFCWALL('1AAAAAAAAAAAAAAAAAAAA2',$,'Two',$,$,$,$,$,$);
#4=IFCPROJECT('1CCCCCCCCCCCCCCCCCCCCC',$,'P',$,$,$,$,$,#5);
#5=IFCUNITASSIGNMENT((#6));
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);
#12=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD12',$,'Pset_A',$,(#10));
#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);
#22=IFCPROPERTYSET('${pset}',$,'Pset_B',$,(#20));
#40=IFCRELDEFINESBYPROPERTIES('${RELATION}',$,$,$,(#1,#2),IFCPROPERTYSETDEFINITIONSET((#12,#22)));
${extra}ENDSEC;
END-ISO-10303-21;
`;

/** Edit wall 1, save, and give back the GlobalId of the relation written for the set it keeps. */
async function nameOfTheSplit(text: string, change?: (editor: StoreEditor) => void): Promise<string> {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  change?.(new StoreEditor(store, view));
  view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
  const saved = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  const written = [...saved.matchAll(/^#\d+=IFC(?!PROPERTYSINGLEVALUE)\w+\('([\w$]{22})',/gm)].map(match => match[1]);
  expect(new Set(written).size, 'GlobalIds are unique').toBe(written.length);
  return /IFCRELDEFINESBYPROPERTIES\('([\w$]{22})',\$,\$,\$,\(#1\),#22\)/.exec(saved)![1];
}

describe('#14648 the GlobalId of a relation a split adds', () => {
  it('is derived from the relation, the elements and the sets', async () => {
    expect(await nameOfTheSplit(source())).toBe(DERIVED);
  });

  it.each([
    ['a property set', source('', DERIVED)],
    ['an element', source().replace('1AAAAAAAAAAAAAAAAAAAA2', DERIVED)],
    ['another kind of relation', source(`#41=IFCRELAGGREGATES('${DERIVED}',$,$,$,#4,(#1));\n`)],
    ['a property relation', source(`#41=IFCRELDEFINESBYPROPERTIES('${DERIVED}',$,$,$,(#2),#22);\n`)],
  ])('passes over the one of %s', async (_, text) => {
    expect(await nameOfTheSplit(text)).toBe(NEXT);
  });

  it('passes over the next one too', async () => {
    expect(await nameOfTheSplit(source('', DERIVED).replace('1AAAAAAAAAAAAAAAAAAAA2', NEXT))).toBe(THIRD);
  });

  it('passes over the one of a record created in the session', async () => {
    expect(await nameOfTheSplit(source(), editor => editor.addEntity('IfcGroup', [DERIVED, null, null, null, null]))).toBe(NEXT);
    expect(await nameOfTheSplit(source(), editor => editor.addEntity('IfcGroup', [stepString(DERIVED), null, null, null, null]))).toBe(NEXT);
  });

  it.each<[string, (editor: StoreEditor) => void]>([
    ['by position', editor => editor.setPositionalAttribute(2, 0, DERIVED)],
    ['by position as literal text', editor => editor.setPositionalAttribute(2, 0, stepString(DERIVED))],
    ['by name', editor => editor.getMutationView().setAttribute(2, 'GlobalId', DERIVED)],
    ['on a record created in the session', editor => {
      const group = editor.addEntity('IfcGroup', ['1FFFFFFFFFFFFFFFFFFF50', null, null, null, null]);
      editor.setPositionalAttribute(group.expressId, 0, DERIVED);
    }],
  ])('passes over a GlobalId edited in the session %s', async (_, edit) => {
    expect(await nameOfTheSplit(source(), edit)).toBe(NEXT);
  });

  it('keeps the name when only a Name reads like it, or its record is deleted', async () => {
    expect(await nameOfTheSplit(source(`#41=IFCPROPERTYSINGLEVALUE('${DERIVED}',$,IFCLABEL('x'),$);\n`))).toBe(DERIVED);
    expect(await nameOfTheSplit(source(`#41=IFCGROUP('${DERIVED}',$,$,$,$);\n`), editor => editor.removeEntity(41))).toBe(DERIVED);
  });
});
