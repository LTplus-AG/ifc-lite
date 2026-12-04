/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12656, the quantity-set twin of #12616: editing one quantity of an
 * `IfcElementQuantity` from the file regenerates the set, and the copy keeps
 * the GlobalId of the set it wholly replaces, and of the relation when no
 * element is left on it. A set still written for another element keeps its own,
 * and no GlobalId appears twice. A merge bake keeps none.
 */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { IfcParser, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';

const WALL = 8;

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('f.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);
#9=IFCWALL('0OSuGGYUFyIf0LtE29OSuI',$,'Wall B',$,$,$,$,$,$);
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#31=IFCQUANTITYAREA('Area',$,$,12.,$);
#32=IFCELEMENTQUANTITY('1ownQsetGlobalId000001',$,'Qto_Own',$,$,(#30,#31));
#33=IFCRELDEFINESBYPROPERTIES('1ownQrelGlobalId000001',$,$,$,(#8),#32);
#40=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#41=IFCELEMENTQUANTITY('2sharedQsetGlobalId001',$,'Qto_Shared',$,$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('2sharedQrelGlobalId001',$,$,$,(#8,#9),#41);
ENDSEC;
END-ISO-10303-21;`;

const parse = (source: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(
  new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });

function editedView(store: IfcDataStore, edit: (view: MutablePropertyView) => void): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor((id: number) => extractQuantitiesOnDemand(store, id));
  edit(view);
  return view;
}

async function exportEdited(edit: (view: MutablePropertyView) => void): Promise<string> {
  const store = await parse(SOURCE);
  const { content } = new StepExporter(store, editedView(store, edit)).export({ schema: 'IFC4', applyMutations: true });
  return new TextDecoder().decode(content);
}

const recordsOf = (text: string, type: string, name?: string): string[] =>
  text.split('\n').filter((l) => l.includes(`=${type}(`) && (name === undefined || l.includes(`'${name}'`)));
const globalIdOf = (line: string | undefined): string | undefined => /^#\d+=IFC\w+\('([^']*)'/.exec(line ?? '')?.[1];
/** The relation that relates a set to `entity` alone. */
const relationOf = (text: string, setLine: string, entity: number): string | undefined => {
  const setId = /^#(\d+)=/.exec(setLine)![1];
  return recordsOf(text, 'IFCRELDEFINESBYPROPERTIES').find((l) => l.includes(`,(#${entity}),#${setId});`));
};
const expectNoGlobalIdTwice = (text: string): void => {
  const ids = text.split('\n').map((l) => /^#\d+=IFC\w+\('([0-9A-Za-z_$]{22})'/.exec(l)?.[1]).filter((g) => g !== undefined);
  expect(ids.length).toBeGreaterThan(0);
  expect(new Set(ids).size).toBe(ids.length);
};

describe('an edited quantity set keeps its GlobalId (#12656)', () => {
  it('a set and relation of this element alone keep theirs when one quantity is edited', async () => {
    const text = await exportEdited((v) => v.setQuantity(WALL, 'Qto_Own', 'Length', 7, QuantityType.Length));
    const [set] = recordsOf(text, 'IFCELEMENTQUANTITY', 'Qto_Own');
    expect(set.startsWith('#32=')).toBe(false); // the regenerated copy
    expect(text).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,7\./);
    expect(globalIdOf(set)).toBe('1ownQsetGlobalId000001');
    const rel = relationOf(text, set, WALL);
    expect(rel).toBeDefined();
    expect(globalIdOf(rel)).toBe('1ownQrelGlobalId000001');
    expectNoGlobalIdTwice(text);
  });

  it('deleting one quantity keeps them too', async () => {
    const text = await exportEdited((v) => v.deleteQuantity(WALL, 'Qto_Own', 'Area'));
    const [set] = recordsOf(text, 'IFCELEMENTQUANTITY', 'Qto_Own');
    expect(set.startsWith('#32=')).toBe(false);
    expect(globalIdOf(set)).toBe('1ownQsetGlobalId000001');
    expect(globalIdOf(relationOf(text, set, WALL))).toBe('1ownQrelGlobalId000001');
  });

  it('a set still shared with another element stays as it was, and the copy gets new GlobalIds', async () => {
    const text = await exportEdited((v) => v.setQuantity(WALL, 'Qto_Shared', 'Height', 4, QuantityType.Length));
    expect(text).toContain("#41=IFCELEMENTQUANTITY('2sharedQsetGlobalId001'");
    expect(text).toContain("#42=IFCRELDEFINESBYPROPERTIES('2sharedQrelGlobalId001',$,$,$,(#9),#41);");
    const copy = recordsOf(text, 'IFCELEMENTQUANTITY', 'Qto_Shared').find((l) => !l.startsWith('#41='))!;
    expect(globalIdOf(copy)).not.toBe('2sharedQsetGlobalId001');
    const copyRel = relationOf(text, copy, WALL);
    expect(copyRel).toBeDefined();
    expect(globalIdOf(copyRel)).not.toBe('2sharedQrelGlobalId001');
    expectNoGlobalIdTwice(text);
  });

  it('merging the file with an edited copy of it keeps the edit', async () => {
    const original = await parse(SOURCE);
    const edited = await parse(SOURCE);
    const view = editedView(edited, (v) => v.setQuantity(WALL, 'Qto_Own', 'Length', 7, QuantityType.Length));
    const { content } = await new MergedExporter([
      { id: 'a', name: 'A', dataStore: original },
      { id: 'b', name: 'B', dataStore: edited, mutationView: view },
    ]).exportAsync({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);
    const value = /^#(\d+)=IFCQUANTITYLENGTH\('Length',\$,\$,7\./m.exec(text)?.[1];
    expect(value).toBeDefined();
    expect(recordsOf(text, 'IFCELEMENTQUANTITY', 'Qto_Own').some((l) => new RegExp(`[(,]#${value}[,)]`).test(l))).toBe(true);
  });
});
