/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import { MergedExporter, type MergeModelInput } from '@ifc-lite/export';
import { extractPropertiesOnDemand } from '@ifc-lite/parser';
import { configuredView, parseStep } from '@/test/agent-tools-fixture';
import { sectionMergeInputs } from './section-export';

const none = { hidden: new Map<string, Set<number>>(), isolated: new Map<string, Set<number> | null>() };
const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);
#32=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#30));
#33=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#32);
ENDSEC;
END-ISO-10303-21;
`;
const parseModel = () => parseStep(new TextEncoder().encode(MODEL));

test('a cropped merge of a file and its edited copy keeps the edit (#12616)', async () => {
  const original: MergeModelInput = { id: 'a', name: 'A', dataStore: await parseModel() };
  const editedStore = await parseModel();
  const view = configuredView(editedStore, 'b');
  view.setProperty(8, 'Pset_Own', 'A', 'changed', PropertyValueType.Label);
  const edited: MergeModelInput = { id: 'b', name: 'B', dataStore: editedStore, mutationView: view };
  const prepared = await sectionMergeInputs([original, edited], none, 'IFC4', () => ({ planes: [] }));
  const merged = await parseStep((await new MergedExporter(prepared.inputs).exportAsync({ schema: 'IFC4' })).content);
  // The two walls unify by GlobalId; B's edited set must still reach the wall.
  const walls = merged.entityIndex.byType.get('IFCWALL') ?? [];
  assert.equal(walls.length, 1);
  const values = extractPropertiesOnDemand(merged, walls[0])
    .filter(pset => pset.name === 'Pset_Own')
    .flatMap(pset => pset.properties.filter(p => p.name === 'A').map(p => p.value));
  assert.ok(values.includes('changed'), JSON.stringify(values));
});
