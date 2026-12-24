/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A value that cannot be written stops the export only if it is still there
 * once all edits of the record are applied (#15053). The Rust half is
 * `rust/export/tests/issue_15053_replaced_values.rs`.
 */

import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { describe, expect, it } from 'vitest';
import { effectiveCreatedRecord } from './effective-source-record.js';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);
ENDSEC;
END-ISO-10303-21;
`;
const HUGE = 1e21;
const DATE = 4;
const RISERS = 8;

type View = MutablePropertyView;
const history = (view: View, date: number | null): number =>
  view.createEntity('IfcOwnerHistory', [null, null, null, null, date, null, null, 1]).expressId;
const flight = (view: View): number =>
  view.createEntity('IfcStairFlight', ['0OSuGGYUFyIf0LtE29OSuF', null, 'Flight', null, null, null, null, null, HUGE, null, null, null, null]).expressId;
const clear = (slot: number) => (view: View, id: number): void => { view.setPositionalAttribute(id, slot, null); };

/** What sets the value, how a later edit replaces it, and the record then written. */
const CASES: Array<[string, (view: View) => number, (view: View, id: number) => void, string]> = [
  ['the payload of a created record, cleared by place', (view) => history(view, HUGE), clear(DATE), 'IFCOWNERHISTORY($,$,$,$,$,$,$,1)'],
  ['the payload of a created record, set by name', (view) => history(view, HUGE),
    (view, id) => { view.setAttribute(id, 'LastModifiedDate', '5'); }, 'IFCOWNERHISTORY($,$,$,$,5,$,$,1)'],
  ['an edit by name of a created record, cleared by place', (view) => {
    const id = history(view, 3);
    view.setAttribute(id, 'LastModifiedDate', '1e21');
    return id;
  }, clear(DATE), 'IFCOWNERHISTORY($,$,$,$,$,$,$,1)'],
  ['an edit by name of a record of the file, cleared by place', (view) => {
    view.setAttribute(2, 'LastModifiedDate', '1e21');
    return 2;
  }, clear(DATE), 'IFCOWNERHISTORY($,$,$,$,$,$,$,1)'],
  ['the payload of a retyped record, cleared by place', (view) => {
    const id = flight(view);
    view.setEntityType(id, 'IfcStairFlight', 'WINDER');
    return id;
  }, clear(RISERS), "IFCSTAIRFLIGHT('0OSuGGYUFyIf0LtE29OSuF',$,'Flight',$,$,$,$,$,$,$,$,$,.WINDER.)"],
];

async function session() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(FILE).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'model');
  view.setExpressIdWatermark(2);
  return { store, view };
}

describe('a number no whole-number attribute can hold (#15053)', () => {
  describe.each(['alone', 'in a merge'] as const)('exported %s', (how) => {
    const exported = async ({ store, view }: Awaited<ReturnType<typeof session>>): Promise<string> => {
      const { content } = how === 'alone'
        ? new StepExporter(store, view).export({ schema: 'IFC4' })
        : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
      return new TextDecoder().decode(content);
    };

    it.each(CASES)('does not stop the export as %s', async (_, set, replace, written) => {
      const model = await session();
      const id = set(model.view);
      replace(model.view, id);
      expect(await exported(model)).toContain(`#${id}=${written};`);
    });

    it.each(CASES)('is refused if nothing replaces it: %s', async (_, set) => {
      const model = await session();
      set(model.view);
      await expect(exported(model)).rejects.toThrow(/STEP INTEGER.*below 1e21/);
    });

    it('stays refused when another attribute is edited, or the edit of its own is refused', async () => {
      const model = await session();
      const id = history(model.view, HUGE);
      model.view.setPositionalAttribute(id, 7, 2);
      model.view.setAttribute(id, 'NoSuchName', '5');
      await expect(exported(model)).rejects.toThrow(/STEP INTEGER.*below 1e21/);
    });
  });

  it('reads a created record as the export writes it', async () => {
    const { view } = await session();
    const id = history(view, HUGE);
    expect(() => effectiveCreatedRecord(view, id, 'IFC4')).toThrow(/below 1e21/);
    clear(DATE)(view, id);
    expect(effectiveCreatedRecord(view, id, 'IFC4')?.text).toBe(`#${id}=IFCOWNERHISTORY($,$,$,$,$,$,$,1);`);
  });
});
