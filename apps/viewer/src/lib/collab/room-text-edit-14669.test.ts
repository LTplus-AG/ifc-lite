/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14669: a name another person in the room typed is text here too, even when it looks like a STEP token. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { effectiveTreeEntityName } from '@/components/viewer/hierarchy/effectiveTypeEntities.js';
import { effectiveChartEntities } from '@/lib/charts/datasets/effective-elements.js';
import { applyRemoteAttribute } from './mutation-bridge.js';

const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('wall.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj000000000000000000',$,'P',$,$,$,$,$,$);",
  "#12=IFCWALL('0wall000000000000000000',$,'Wall',$,$,$,$,$,.NOTDEFINED.);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

async function room() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(STEP).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'room');
  const receive = (name: string, value: unknown) => assert.equal(applyRemoteAttribute(view, store, 12, `bsi::ifc::prop::${name}`, value), null);
  const wall = () => {
    const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    return new TextDecoder().decode(content).split('\n').find((line) => line.startsWith('#12=')) ?? '';
  };
  return { store, view, receive, wall };
}

describe('text edits received in a shared room (#14669)', () => {
  for (const text of ['#12', '.A.', '*', '$', 'Wall 12']) {
    it(`saves and shows the name ${text}`, async () => {
      const { store, view, receive, wall } = await room();
      receive('Name', text);
      receive('Tag', text);
      assert.equal(wall(), `#12=IFCWALL('0wall000000000000000000',$,'${text}',$,$,$,$,'${text}',.NOTDEFINED.);`);
      assert.equal(effectiveTreeEntityName(store, view, 12), text, 'tree');
      assert.equal(effectiveChartEntities(store, view).getName(12), text, 'charts');
    });
  }

  it('still writes an enumeration as one, and a cleared name as empty', async () => {
    const { receive, wall } = await room();
    receive('PredefinedType', '.SOLIDWALL.');
    receive('Name', null);
    assert.equal(wall(), "#12=IFCWALL('0wall000000000000000000',$,$,$,$,$,$,$,.SOLIDWALL.);");
  });
});
