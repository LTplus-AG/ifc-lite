/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The built-in Door and Window Schedule presets (#12568): a model whose doors
 * and windows carry their size only as `OverallWidth` / `OverallHeight` (no
 * `Qto_*BaseQuantities`) still fills the Width and Height columns, and a live
 * edit of the attribute shows in the list.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { executeList, LIST_PRESETS } from '@ifc-lite/lists';
import { createListDataProvider } from './adapter.js';

function fixture(schema: string, doorTail: string, windowTail: string): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('Proj0000000000000000001',$,'P',$,$,$,$,$,$);",
    `#2=IFCDOOR('Door00000000000000001A',$,'D-A',$,$,$,$,'T1',2.1,0.9${doorTail});`,
    `#3=IFCDOOR('Door00000000000000001B',$,'D-B',$,$,$,$,'T2',$,$${doorTail});`,
    `#4=IFCWINDOW('Wind00000000000000001A',$,'W-A',$,$,$,$,'T3',1.1,1.5${windowTail});`,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

const FIXTURES = {
  IFC4: fixture('IFC4', ',.DOOR.,.SWING.,$', ',.WINDOW.,.SINGLE_PANEL.,$'),
  IFC2X3: fixture('IFC2X3', '', ''),
};

async function parse(source: string) {
  const bytes = new TextEncoder().encode(source);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}

function cells(preset: string, provider: ReturnType<typeof createListDataProvider>) {
  const definition = LIST_PRESETS.find((p) => p.name === preset)!;
  const result = executeList(definition, provider);
  const width = result.columns.findIndex((c) => c.label === 'Width');
  const height = result.columns.findIndex((c) => c.label === 'Height');
  return result.rows.map((row) => [row.values[0], row.values[width], row.values[height]]);
}

describe('Door and Window Schedule presets read OverallWidth / OverallHeight (#12568)', () => {
  for (const [schema, source] of Object.entries(FIXTURES)) {
    it(`fills Width and Height without a quantity set (${schema})`, async () => {
      const provider = createListDataProvider(await parse(source));
      assert.deepEqual(cells('Door Schedule', provider), [['D-A', 0.9, 2.1], ['D-B', null, null]]);
      assert.deepEqual(cells('Window Schedule', provider), [['W-A', 1.5, 1.1]]);
    });
  }

  it('shows a live edit of OverallWidth', async () => {
    const store = await parse(FIXTURES.IFC4);
    const view = new MutablePropertyView(store.properties, 'a');
    view.setAttribute(2, 'OverallWidth', '1.2');
    assert.deepEqual(cells('Door Schedule', createListDataProvider(store, '', undefined, view))[0], ['D-A', 1.2, 2.1]);
  });
});
