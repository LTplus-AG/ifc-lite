/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14827: a quantity written after its set was deleted starts a new set, on an element and on a
 * type object. Every case saves the session, reads the file again and compares it with the view.
 */

import { describe, expect, it } from 'vitest';
import { QuantityType, type QuantitySet } from '@ifc-lite/data';
import { MutablePropertyView, replayQuantityMutation, type Mutation } from '@ifc-lite/mutations';
import { IfcParser, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const { Length, Area } = QuantityType;
const ID = 20;
type Kind = 'element' | 'type object';
/** A set as [name, { quantity: [value, own unit, kind if it is no length] }]. */
type Sets = Array<[string, Record<string, [value: number, unit: string | null, type?: QuantityType]>]>;

const file = (kind: Kind) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#8);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#8=IFCUNITASSIGNMENT((#2,#3));
#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
${kind === 'element' ? `#${ID}=IFCWALL('0WallGlobalId000000020',$,'Wall',$,$,$,$,$,$);
#42=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000042',$,$,$,(#${ID}),#40);
#43=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000043',$,$,$,(#${ID}),#41);`
    : `#${ID}=IFCWALLTYPE('0WallTypeGlobalId00020',$,'Type',$,$,(#40,#41),$,$,$,.STANDARD.);`}
#40=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Q',$,$,(#50,#51));
#41=IFCELEMENTQUANTITY('0QuantitySetGlobalId41',$,'Q:Part',$,$,(#52,#53));
#50=IFCQUANTITYLENGTH('A',$,#30,10.,$);
#51=IFCQUANTITYLENGTH('B',$,$,11.,$);
#52=IFCQUANTITYLENGTH('A',$,#30,20.,$);
#53=IFCQUANTITYLENGTH('B',$,$,21.,$);
ENDSEC;
END-ISO-10303-21;
`;
const IN_FILE = { Q: { A: [10, 'mm'], B: [11, null] }, 'Q:Part': { A: [20, 'mm'], B: [21, null] } } satisfies Record<string, Sets[number][1]>;

describe.each<Kind>(['element', 'type object'])('a quantity written into a deleted set of a %s', kind => {
  const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  const readQuantities = (...args: Parameters<typeof extractQuantitiesOnDemand>) => (kind === 'element' ? extractQuantitiesOnDemand : extractTypeEntityOwnQuantities)(...args);
  const listed = (sets: readonly QuantitySet[]): Sets => sets
    .map((set): Sets[number] => [set.name, Object.fromEntries(set.quantities.map((q): [string, Sets[number][1][string]] => {
      const unit = q.unit ?? q.explicitUnit ?? null;
      return [q.name, q.type === Length ? [q.value, unit] : [q.value, unit, q.type]];
    }))])
    .sort(([a], [b]) => (a < b ? -1 : 1));

  async function open() {
    const store = await parse(new TextEncoder().encode(file(kind))), view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(id => readQuantities(store, id, view));
    return { store, view };
  }
  type Session = Awaited<ReturnType<typeof open>>;
  /** The view and the saved file both have exactly these sets. */
  async function expectSets({ store, view }: Session, expected: Sets) {
    expect(listed(view.getQuantitiesForEntity(ID)), 'in the view').toEqual(expected);
    const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    expect(listed(readQuantities(await parse(content), ID)), 'in the saved file').toEqual(expected);
  }
  const last = (view: MutablePropertyView): Mutation => view.getMutations().at(-1)!;

  it('saves a new set with only the new quantities, without the units of the deleted ones', async () => {
    const session = await open(), { view } = session, part: Sets[number] = ['Q:Part', IN_FILE['Q:Part']];
    await expectSets(session, [['Q', IN_FILE.Q], part]);
    view.deleteQuantitySet(ID, 'Q');
    await expectSets(session, [part]);
    view.setQuantity(ID, 'Q', 'A', 3, Area);
    await expectSets(session, [['Q', { A: [3, null, Area] }], part]);
    view.setQuantity(ID, 'Q', 'B', 4, Length, 'cm');
    view.setQuantity(ID, 'Q', 'New', 5, Area);
    await expectSets(session, [['Q', { A: [3, null, Area], B: [4, 'cm'], New: [5, null, Area] }], part]);
  });

  it.each(['A', 'New'])('undoes and redoes "%s", and the deleted set stays deleted', async name => {
    const session = await open(), { view } = session, part: Sets[number] = ['Q:Part', IN_FILE['Q:Part']];
    view.deleteQuantitySet(ID, 'Q');
    const deletion = last(view);
    view.setQuantity(ID, 'Q', name, 3, Length, 'cm');
    const record = last(view);
    for (let round = 0; round < 2; round++) {
      await expectSets(session, [['Q', { [name]: [3, 'cm'] }], part]);
      replayQuantityMutation(view, record, 'undo', true);
      expect(view.isQuantitySetDeleted(ID, 'Q')).toBe(true);
      await expectSets(session, [part]);
      if (round === 0) replayQuantityMutation(view, record, 'redo', true);
    }
    view.restoreSetOverlay(deletion.setOverlay!.before);
    await expectSets(session, [['Q', IN_FILE.Q], part]);
  });

  it('saves a set that is created again after it was deleted, and an edit of it', async () => {
    const session = await open(), { view } = session, part: Sets[number] = ['Q:Part', IN_FILE['Q:Part']];
    view.deleteQuantitySet(ID, 'Q');
    view.createQuantitySet(ID, 'Q', [{ name: 'A', value: 3, quantityType: Length }]);
    await expectSets(session, [['Q', { A: [3, null] }], part]);
    view.setQuantity(ID, 'Q', 'B', 4, Length);
    await expectSets(session, [['Q', { A: [3, null], B: [4, null] }], part]);
  });

  it.each([['Q', 'Q:Part'], ['Q:Part', 'Q']] as const)('writes "%s" again and leaves the edit of "%s" alone', async (deleted, other) => {
    const session = await open(), { view } = session;
    const rest: Sets[number] = [other, { ...IN_FILE[other], A: [8, 'cm'] }];
    const both = (set: Sets[number]) => [rest, set].sort(([a], [b]) => (a < b ? -1 : 1));
    view.setQuantity(ID, other, 'A', 8, Length, 'cm');
    view.deleteQuantitySet(ID, deleted);
    await expectSets(session, [rest]);
    view.setQuantity(ID, deleted, 'A', 3, Length);
    await expectSets(session, both([deleted, { A: [3, null] }]));
    const again = await open();
    again.view.importMutations(view.exportMutations());
    await expectSets(again, both([deleted, { A: [3, null] }]));
    replayQuantityMutation(view, last(view), 'undo', true);
    await expectSets(session, [rest]);
  });
});

// As a property set does (#13362): the new set takes the place of the one in the file, only its members are new.
it('keeps the GlobalIds and the text of the set of an element that is written again', async () => {
  const text = file('element').replace("$,'Q',$,$,", "$,'Q','Own text','Own method',");
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id, view));
  view.deleteQuantitySet(ID, 'Q');
  view.setQuantity(ID, 'Q', 'New', 3, Length);
  const saved = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  expect(saved.match(/IFCELEMENTQUANTITY\([^;]*'Q',[^;]*;/g)).toEqual([expect.stringMatching(/^IFCELEMENTQUANTITY\('0QuantitySetGlobalId40',\$,'Q','Own text','Own method',\(#\d+\)\);$/)]);
  expect(saved.match(/'0RelQsetGlobalId000042'/g)).toHaveLength(1);
});
