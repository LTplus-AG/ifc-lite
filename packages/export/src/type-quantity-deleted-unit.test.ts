/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15104: an edit of a type's own quantity set writes a copy of the set. When
 * the session deleted the record of a unit, no quantity of the copy names it.
 */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { StoreEditor } from '@ifc-lite/mutations';
import { SET, TYPE, open, type Session } from './__fixtures__/type-quantity-session.js';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';

function save({ store, view }: Session, schema: Schema = 'IFC4') {
  const { content, stats } = new StepExporter(store, view).export({ schema, applyMutations: true });
  return { text: new TextDecoder().decode(content), warnings: stats.unitWarnings ?? [] };
}

/** The records the only copy of the type's set names, without their ids. */
function membersOf(text: string): string[] {
  const sets = [...text.matchAll(/=IFCELEMENTQUANTITY\(.*,\(([^)]*)\)\);/g)];
  expect(sets).toHaveLength(1);
  return sets[0][1].split(',').map(ref => {
    const line = text.split('\n').find(each => each.startsWith(`${ref}=`));
    expect(line, `${ref} is written`).toBeDefined();
    return line!.slice(ref.length + 1);
  });
}

const deleteRecord = ({ store, view }: Session, id: number) => new StoreEditor(store, view).removeEntity(id);

describe('a copied type quantity set whose unit record was deleted (#15104)', () => {
  it.each<Schema>(['IFC2X3', 'IFC4', 'IFC4X3'])('writes an untouched quantity without the unit, and says so (saved as %s)', async schema => {
    const session = await open();
    session.view.setQuantity(TYPE, SET, 'Plain', 35, QuantityType.Length);
    deleteRecord(session, 30);
    const { text, warnings } = save(session, schema);
    expect(text).not.toMatch(/#30\b/);
    const members = membersOf(text);
    expect(members).toHaveLength(5);
    expect(members[0]).toMatch(/^IFCQUANTITYLENGTH\('Plain',\$,\$,35\./);
    expect(members[1]).toMatch(/^IFCQUANTITYLENGTH\('Stated',\$,\$,30\./);
    // A quantity whose unit is still there keeps it.
    expect(members[2]).toMatch(/^IFCQUANTITYAREA\('Sibling',\$,#31,5\./);
    expect(warnings).toEqual([expect.stringContaining(`could not be written for ${SET}.Stated of `)]);
  });

  it('writes the edited quantity itself without the unit, and says so', async () => {
    const session = await open();
    session.view.setQuantity(TYPE, SET, 'Stated', 35, QuantityType.Length);
    deleteRecord(session, 30);
    const { text, warnings } = save(session);
    expect(text).not.toMatch(/#30\b/);
    expect(membersOf(text)[1]).toBe("IFCQUANTITYLENGTH('Stated',$,$,35.,$);");
    expect(warnings).toEqual([expect.stringContaining(`could not be written for ${SET}.Stated of `)]);
  });

  it('keeps the texts of the quantities, and counts them in one warning', async () => {
    const session = await open({ members: ',#29', extra: ["#29=IFCQUANTITYAREA('Described','as built',#31,9.,'a*b');"] });
    session.view.setQuantity(TYPE, SET, 'Plain', 35, QuantityType.Length);
    deleteRecord(session, 31);
    const { text, warnings } = save(session);
    expect(text).not.toMatch(/#31\b/);
    expect(membersOf(text).slice(1)).toEqual([
      "IFCQUANTITYLENGTH('Stated',$,#30,30.,$);", "IFCQUANTITYAREA('Sibling',$,$,5.,$);", "IFCQUANTITYLENGTH('Odd',$,$,6.,$);",
      "IFCQUANTITYCOUNT('Pieces',$,$,7.,$);", "IFCQUANTITYAREA('Described','as built',$,9.,'a*b');",
    ]);
    expect(warnings).toEqual([expect.stringContaining('could not be written for 3 values: ')]);
  });

  it('names the unit again once the deletion is undone', async () => {
    const session = await open();
    session.view.setQuantity(TYPE, SET, 'Plain', 35, QuantityType.Length);
    deleteRecord(session, 30);
    session.view.restoreFromTombstone(30);
    const { text, warnings } = save(session);
    expect(text).toContain('#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);');
    expect(membersOf(text)[1]).toBe("IFCQUANTITYLENGTH('Stated',$,#30,30.,$);");
    expect(warnings).toEqual([]);
  });
});
