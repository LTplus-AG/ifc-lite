/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import {
  FIXTURE_MODEL, FIXTURE_REL_CONTAINED_2, FIXTURE_STOREY_1, FIXTURE_STOREY_2,
  FIXTURE_WALL_B, FIXTURE_WALL_C, guid,
} from '../anonymized-export/anonymized-export-fixture.test-support.js';
import { buildTreeData } from './spatialTreeBuilder.js';
import { buildUnifiedStoreys } from './unifiedStoreys.js';

it('shares containment reads across rooms but not edits or models (#15259)', async () => {
  const rooms = Array.from({ length: 64 }, (_, i) => 100 + i);
  const records = rooms.map(id => `#${id}=IFCSPACE('${guid(id)}',$,'Room ${id}',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);`);
  records.push(`#89=IFCRELAGGREGATES('${guid(89)}',$,$,$,#${FIXTURE_STOREY_1},(#${rooms.join(',#')}));`);
  const source = FIXTURE_MODEL.replace('DATA;', `DATA;\n${records.join('\n')}`);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'edited');
  const editedIds = view.getEditedEntityIds.bind(view);
  let reads = 0;
  view.getEditedEntityIds = () => { reads++; return editedIds(); };
  const edited = { ...fixtureModel('edited'), ifcDataStore: store };
  const other = { ...fixtureModel('other', { idOffset: 1000 }), ifcDataStore: store };
  const overlay = (id: string) => id === 'edited' ? view : null;

  for (const room of [rooms[0], rooms[1]]) {
    view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', `#${room}`);
    reads = 0;
    const rows = buildTreeData(fixtureModels(edited).models, null, { has: () => true }, false, [],
      undefined, undefined, undefined, undefined, overlay);
    const walls = rows.filter(row => row.type === 'element' && row.expressIds.includes(FIXTURE_WALL_B));
    assert.equal(walls.length, 1);
    const roomIndex = rows.findIndex(row => row.type === 'IfcSpace' && row.expressIds[0] === room);
    assert.ok(roomIndex >= 0);
    assert.equal(rows[roomIndex + 1], walls[0], 'Wall B moves with the edited containment');
    assert.ok(reads < 20, `single-model tree read the edit list ${reads} times`);

    reads = 0;
    const unified = buildUnifiedStoreys(fixtureModels(edited, other).models, undefined, undefined, undefined, undefined, overlay);
    const second = unified.flatMap(row => row.storeys).filter(row => row.storeyId === FIXTURE_STOREY_2);
    assert.deepEqual(second.map(row => [row.modelId, row.elements]), [
      ['edited', []], ['other', [FIXTURE_WALL_B, FIXTURE_WALL_C]],
    ]);
    assert.ok(reads < 20, `unified storeys read the edit list ${reads} times`);
  }
});
