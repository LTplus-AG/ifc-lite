/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compare reads 20 °C as 293.15 K, not as 20 K. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { buildEntityFingerprints } from './buildFingerprints.js';

async function wallHash(value: string, unit: 'KELVIN' | 'DEGREE_CELSIUS') {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Project1aaaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.${unit}.);
#4=IFCWALL('0Wall1aaaaaaaaaaaaaaaa',$,'W',$,$,$,$,$,$);
#5=IFCPROPERTYSINGLEVALUE('Design',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(${value}),$);
#6=IFCPROPERTYSET('0Pset1aaaaaaaaaaaaaaaa',$,'Temps',$,(#5));
#7=IFCRELDEFINESBYPROPERTIES('0RelPs1aaaaaaaaaaaaaaa',$,$,$,(#4),#6);
ENDSEC;
END-ISO-10303-21;
`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const built = await buildEntityFingerprints({ modelId: 'A', store, meshes: [{ expressId: 4, geometryHash: 7n } as MeshData], idOffset: 0 });
  return built.find((f) => f.ref.localId === 4)?.dataHash;
}

it('compares a temperature in °C with one in kelvin by its value in kelvin', async () => {
  const celsius = await wallHash('20.', 'DEGREE_CELSIUS');
  assert.ok(celsius);
  assert.equal(await wallHash('293.15', 'KELVIN'), celsius);
  assert.notEqual(await wallHash('20.', 'KELVIN'), celsius);
});
