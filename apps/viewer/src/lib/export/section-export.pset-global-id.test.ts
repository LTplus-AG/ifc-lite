/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import { MergedExporter, type MergeModelInput } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand } from '@ifc-lite/parser';
import { parseStep } from '@/test/agent-tools-fixture';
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

test('a cropped merge of a file and its edited copy keeps the edit (#12616)', async () => {
  const original: MergeModelInput = { id: 'a', name: 'A', dataStore: await parseStep(new TextEncoder().encode(MODEL)) };
  const editedStore = await parseStep(new TextEncoder().encode(MODEL));
  const view = new MutablePropertyView(null, 'b');
  view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(editedStore, id));
  view.setProperty(8, 'Pset_Own', 'A', 'changed', PropertyValueType.Label);
  const edited: MergeModelInput = { id: 'b', name: 'B', dataStore: editedStore, mutationView: view };
  const prepared = await sectionMergeInputs([original, edited], none, 'IFC4', () => ({ planes: [] }));
  const merged = new TextDecoder().decode((await new MergedExporter(prepared.inputs).exportAsync({ schema: 'IFC4' })).content);
  const value = /^#(\d+)=IFCPROPERTYSINGLEVALUE\('A',\$,IFCLABEL\('changed'\)/m.exec(merged)?.[1];
  assert.ok(value, merged);
  assert.ok(merged.split('\n').some(line => line.includes("'Pset_Own'") && new RegExp(`[(,]#${value}[,)]`).test(line)), merged);
});
