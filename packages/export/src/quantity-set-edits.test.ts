/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14672: which of an entity's sets an edit belongs to is worked out once, not for every quantity again. */
import { expect, it, vi } from 'vitest';
import { QuantityType, type QuantitySet } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { editsInSets } from './step-unit-reference.js';

const decoded = vi.hoisted((): number[] => []);
vi.mock('./step-native-set-record.js', async original => {
  const real = await original<typeof import('./step-native-set-record.js')>();
  return { ...real, decodeNativeSetLine: (line: string, id: number) => { decoded.push(id); return real.decodeNativeSetLine(line, id); } };
});

it('reads the name of each quantity once, and gives an edit to the first set that has the member', () => {
  const COUNT = 2000;
  let reads = 0;
  const set = (from: number): QuantitySet => ({ name: 'Qto', quantities: Array.from({ length: COUNT }, (_, i) => ({
    get name() { reads++; return `Q${from + i}`; }, type: QuantityType.Length, value: i,
  })) });
  const sets = [set(0), set(COUNT / 2)];
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => sets);
  const shared = `Q${COUNT / 2}`, onlySecond = `Q${COUNT}`;
  for (const name of [shared, onlySecond]) view.setQuantity(1, 'Qto', name, 5, QuantityType.Length);

  reads = 0;
  const edit = editsInSets(view, 1, sets);
  const found = sets.map(qset => Array.from({ length: 2 * COUNT }, (_, i) => `Q${i}`).filter(name => edit(qset, name)));
  expect(reads).toBe(2 * COUNT);
  expect(found).toEqual([[shared], [onlySecond]]);
});

it('reads each definition of an element once to tell its sets of one name apart', async () => {
  const SETS = 40;
  const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#8);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#8=IFCUNITASSIGNMENT((#2));
#20=IFCBEAM('0BeamGlobalId000000020',$,'Beam',$,$,$,$,$,$);
${Array.from({ length: SETS }, (_, i) => `#${100 + i}=IFCELEMENTQUANTITY('0QuantitySetGlobalI${100 + i}',$,'Qto',$,$,(#${200 + i}));
#${200 + i}=IFCQUANTITYLENGTH('L${i}',$,#3,${i}.,$);
#${300 + i}=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000${300 + i}',$,$,$,(#20),#${100 + i});`).join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  view.setQuantity(20, 'Qto', 'L0', 7, QuantityType.Length);
  decoded.length = 0;
  const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  // Once to find the set by its GlobalId and a few times to write it, but not once for every other set.
  expect(decoded.filter(id => id >= 100 && id < 100 + SETS).length).toBeLessThanOrEqual(5 * SETS);
  expect(new TextDecoder().decode(content).match(/=IFCQUANTITYLENGTH\('L\d+',\$,#3,/g)).toHaveLength(SETS);
});
