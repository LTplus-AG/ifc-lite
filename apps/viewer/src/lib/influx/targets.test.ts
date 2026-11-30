/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { matchInfluxSeries, parseInfluxCsv } from '@ifc-lite/flow-nodes/influx';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { influxMatchKey, influxTargets } from './targets';

const ifc = `ISO-10303-21;
HEADER;FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCSPACE('nameless-space-guid',$,$,$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#2=IFCSPACE('named-space-guid',$,'Kitchen',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
ENDSEC;
END-ISO-10303-21;
`;

test('#11991 a nameless element keeps a display Name but never matches by Name', async () => {
  const parsed = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer as ArrayBuffer);
  const model = { ...fixtureModel('building'), ifcDataStore: parsed, maxExpressId: 2 };
  useViewerStore.setState({ ...fixtureModels(model), mutationViews: new Map() });
  const targets = influxTargets(useViewerStore.getState());
  const nameless = targets.find(target => target.GlobalId === 'nameless-space-guid');
  assert.ok(nameless && targets.length === 2);
  assert.equal(nameless.Name, 'nameless-space-guid', 'display falls back to the GlobalId');
  assert.equal(nameless.attributeName, '');
  const selection = { url: 'https://influx.example.com', org: 'o', bucket: 'b', measurement: 'm', field: 'f', guidTag: 'ifc_guid', unit: '' };
  const csv = ',result,table,_time,_value,_measurement,_field,ifc_guid\n'
    + ',,0,2026-10-24T10:00:00.000000001Z,1,m,f,nameless-space-guid\n'
    + ',,0,2026-10-24T10:00:00.000000001Z,2,m,f,Kitchen\n';
  const latest = parseInfluxCsv(csv, selection, 'unrelated-token').latest;
  const byName = matchInfluxSeries(latest, targets, influxMatchKey('Name'));
  assert.deepEqual(byName.matched.map(item => item.target.GlobalId), ['named-space-guid']);
  assert.equal(byName.unmatched.length, 1);
  const byGuid = matchInfluxSeries(latest, targets, influxMatchKey('GlobalId'));
  assert.deepEqual(byGuid.matched.map(item => item.target.GlobalId), ['nameless-space-guid']);
});
