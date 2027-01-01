/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cost in a file with several projects (#14634): an item is priced with the
 * units and the currency of its own project. Both projects hold the same
 * item, 24 m² at 250 per 10 m², which is 600.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '../src/index.js';
import { evaluateCostItem, evaluateCostValue } from '../src/cost-evaluator.js';
import { extractCostOnDemand } from '../src/cost-extractor.js';
import { LATER } from './support/joined-projects.js';

const ITEM = 60, VALUE = 50;
const METRES = ['IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)', 'IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)'];
const MILLIMETRES = ['IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)', 'IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.)'];
const money = (currency: string) => `IFCMONETARYUNIT('${currency}')`;

/** A project with `units`, a cost schedule it declares and the item, whose quantity of `area` has no unit of its own. */
function project(index: number, units: string[], area: string, declared = true): string {
  const id = (n: number) => `#${n + index * LATER}`;
  return [
    `${id(1)}=IFCPROJECT('project${index}',$,'P',$,$,$,$,$,${id(2)});`,
    `${id(2)}=IFCUNITASSIGNMENT((${units.map((_, i) => id(3 + i)).join(',')}));`,
    ...units.map((unit, i) => `${id(3 + i)}=${unit};`),
    `${id(20)}=IFCWALL('wall${index}',$,'W',$,$,$,$,$,$);`,
    `${id(21)}=IFCBUILDING('building${index}',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `${id(22)}=IFCRELAGGREGATES('tree${index}',$,$,$,${id(1)},(${id(21)}));`,
    `${id(23)}=IFCRELCONTAINEDINSPATIALSTRUCTURE('held${index}',$,$,$,(${id(20)}),${id(21)});`,
    `${id(30)}=IFCQUANTITYAREA('Area',$,$,${area},$);`,
    `${id(40)}=IFCMEASUREWITHUNIT(IFCAREAMEASURE(10.),${id(41)});`,
    `${id(41)}=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`,
    `${id(VALUE)}=IFCCOSTVALUE('Rate',$,IFCMONETARYMEASURE(250.),${id(40)},$,$,$,$,$,$);`,
    `${id(ITEM)}=IFCCOSTITEM('item${index}',$,'Item',$,$,'1',.NOTDEFINED.,(${id(VALUE)}),(${id(30)}));`,
    ...(declared ? [
      `${id(70)}=IFCCOSTSCHEDULE('schedule${index}',$,'S',$,$,$,$,$,$,$);`,
      `${id(71)}=IFCRELASSIGNSTOCONTROL('items${index}',$,$,$,(${id(ITEM)}),$,${id(70)});`,
      `${id(72)}=IFCRELDECLARES('declares${index}',$,$,$,${id(1)},(${id(70)}));`,
    ] : [`${id(73)}=IFCRELASSIGNSTOCONTROL('walls${index}',$,$,$,(${id(20)}),$,${id(ITEM)});`]),
  ].join('\n');
}

async function extract(...projects: string[]) {
  const text = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('c','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${projects.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  return extractCostOnDemand(await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true }));
}

const FIRST = project(0, [...METRES, money('CHF')], '24.');
const PRICED = { Amount: '600', QuantityApplied: '24' };

describe('cost of a later project (#14634)', () => {
  it.each([['its schedule', true], ['the product it is for', false]])('is in the units and currency of the project that %s leads to', async (_name, declared) => {
    const cost = await extract(FIRST, project(1, [...MILLIMETRES, money('EUR')], '24000000.', declared));
    expect(evaluateCostItem(cost, ITEM)).toMatchObject({ ...PRICED, Currency: 'CHF' });
    expect(evaluateCostItem(cost, ITEM + LATER)).toMatchObject({ ...PRICED, Currency: 'EUR' });
    expect(evaluateCostValue(cost, VALUE + LATER)).toMatchObject({ Currency: 'EUR' });
  });

  it('takes the units and currency of the first project where its own leaves them out', async () => {
    const cost = await extract(FIRST, project(1, ['IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)'], '24.'));
    expect(evaluateCostItem(cost, ITEM + LATER)).toMatchObject({ ...PRICED, Currency: 'CHF' });
  });

  it('several currencies in a later project leave the first one as it is', async () => {
    const cost = await extract(FIRST, project(1, [...MILLIMETRES, money('EUR'), money('USD')], '24000000.'));
    expect(evaluateCostItem(cost, ITEM)).toEqual(evaluateCostItem(await extract(FIRST), ITEM));
    expect(evaluateCostItem(cost, ITEM + LATER).Currency).toBeUndefined();
  });

  it('a file with one project names no later one', async () => {
    expect(await extract(FIRST)).not.toHaveProperty('LaterProjects');
  });
});
