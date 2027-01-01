/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A number in an attribute, such as the height of a door, gets a row when it changed by 4 decimals, and never for noise. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { DiffEntry } from '@ifc-lite/diff';
import { IfcParser } from '@ifc-lite/parser';
import type { FederatedModel } from '../../store/types.js';
import type { CompareRef } from './buildFingerprints.js';
import { describeChange } from './describeChange.js';

async function rows(before: string, after: string): Promise<string[]> {
  const model = async (height: string) => {
    const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Project1aaaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCDOOR('0Door1aaaaaaaaaaaaaaaa',$,'D',$,$,$,$,$,${height},$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
    return { ifcDataStore: store, geometryResult: null } as FederatedModel;
  };
  const side = (modelId: string) => ({ key: 'k', ifcType: 'IfcDoor', dataHash: modelId, ref: { modelId, localId: 4, globalId: 4 } });
  const entry: DiffEntry<CompareRef> = { key: 'k', state: 'modified', changeKinds: ['data'], base: side('A'), head: side('B') };
  const detail = describeChange(entry, new Map([['A', await model(before)], ['B', await model(after)]]));
  return detail!.data.map((row) => `${row.name}: ${row.before} -> ${row.after}`);
}

it('gives no row for a difference below 4 decimals', async () => {
  assert.deepEqual(await rows('-0.00001', '0.'), []);
  assert.deepEqual(await rows('0.00001', '0.'), []);
  assert.deepEqual(await rows('0.', '-1.E-17'), []);
  assert.deepEqual(await rows('2.1', '2.1000001'), []);
});

it('gives a row for a change, and never shows -0', async () => {
  assert.deepEqual(await rows('2.1', '2.2'), ['OverallHeight: 2.1 -> 2.2']);
  assert.deepEqual(await rows('0.0001', '0.0002'), ['OverallHeight: 0.0001 -> 0.0002']);
  assert.deepEqual(await rows('-1.E-17', '2.1'), ['OverallHeight: 0 -> 2.1']);
});
