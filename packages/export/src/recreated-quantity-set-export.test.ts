/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The export writes a quantity set that was created again in a view without a reader, with the earlier edits of the file's members (#14735). */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, replayQuantityMutation, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { IfcParser, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const { Length } = QuantityType;
const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0WallGlobalId000000001',$,'Wall',$,$,$,$,$,$);
#41=IFCELEMENTQUANTITY('0QuantSetGlobalId00041',$,'Q',$,$,(#43,#44));
#42=IFCRELDEFINESBYPROPERTIES('0QuantRelGlobalId00042',$,$,$,(#1),#41);
#43=IFCQUANTITYLENGTH('Length',$,$,3.,$);
#44=IFCQUANTITYLENGTH('Height',$,$,2.,$);
ENDSEC;
END-ISO-10303-21;
`;

const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });

async function saved(view: MutablePropertyView): Promise<Record<string, number>> {
  const store = await parse(new TextEncoder().encode(FILE));
  const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  const sets = extractQuantitiesOnDemand(await parse(content), 1).filter(({ name }) => name === 'Q');
  return Object.fromEntries(sets.flatMap(({ quantities }) => quantities.map(({ name, value }) => [name, value])));
}

/** Edits a member of the file's set, then creates the set again without it. */
function editAndCreateAgain(view: MutablePropertyView) {
  view.setQuantity(1, 'Q', 'Length', 9, Length);
  return view.createQuantitySet(1, 'Q', [{ name: 'Width', value: 5, quantityType: Length }]);
}

describe('saving a quantity set that was created again without a reader (#14735)', () => {
  it('keeps the earlier edit of a member that the file has', async () => {
    const view = new MutablePropertyView(null, 'm');
    editAndCreateAgain(view);
    expect(await saved(view)).toEqual({ Length: 9, Height: 2, Width: 5 });
  });

  it('writes the set when the journal has only an undone edit of it', async () => {
    const created = editAndCreateAgain(new MutablePropertyView(null, 'other'));
    const view = new MutablePropertyView(null, 'm');
    replayQuantityMutation(view, view.setQuantity(1, 'Q', 'Length', 4, Length), 'undo', true);
    // The state of another session, which brings no record of its own.
    view.restoreSetOverlay(created.setOverlay!.after);
    expect(view.getMutations().every(({ undone }) => undone)).toBe(true);
    expect(await saved(view)).toEqual({ Length: 9, Height: 2, Width: 5 });
  });

  it('keeps an unrecorded edit of a restored session whose journal has only an undone edit', async () => {
    const store = await parse(new TextEncoder().encode(FILE));
    const connected = new MutablePropertyView(null, 'm');
    connected.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
    replayQuantityMutation(connected, connected.setQuantity(1, 'Q', 'Length', 4, Length), 'undo', true);
    connected.setQuantity(1, 'Q', 'Length', 5, Length, undefined, true);
    const view = new MutablePropertyView(null, 'm'), hash = { sourceContentHash: 'a'.repeat(64) };
    restoreOverlay(view, snapshotOverlay(connected, hash), hash);
    expect(view.hasQuantityBase()).toBe(false);
    expect(view.getMutations().map(({ undone }) => undone)).toEqual([true]);
    expect(await saved(view)).toEqual({ Length: 5, Height: 2 });
  });
});
