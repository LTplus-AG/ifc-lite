/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { tableFromIPC } from 'apache-arrow';
import { readParquet } from 'parquet-wasm';
import { parseStepValue } from '@ifc-lite/data';
import { IfcxWriter, type IfcxFile } from '@ifc-lite/ifcx';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { getAttributeNamesForSchema, IfcParser } from '@ifc-lite/parser';
import { ParquetExporter } from './parquet-exporter.js';
import { StepExporter } from './step-exporter.js';
import { splitTopLevelStepArguments } from './step-argument-parser.js';

const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0000000000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('0000000000000000000020',$,'Old','Door''s label, ''#12''','Other',$,$,$,$);
#21=IFCWALL('0000000000000000000021',$,'Control',$,'Other',$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;

describe('source Description survives export (#14993)', () => {
  for (const edit of ['none', 'named', 'positional']) {
    it(`compares both outputs with saved STEP, Name edit: ${edit}`, async () => {
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
      const view = new MutablePropertyView(null, 'source');
      const editor = new StoreEditor(store, view);
      const slots = getAttributeNamesForSchema('IFCWALL', store.schemaVersion);
      if (edit === 'named') editor.setAttribute(20, 'Name', 'Updated');
      if (edit === 'positional') editor.setPositionalAttribute(20, slots.indexOf('Name'), 'Updated');

      const applyMutations = edit !== 'none';
      const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations });
      const line = new TextDecoder().decode(step.content).match(/^#20=IFCWALL\((.*)\);/m);
      expect(line).toBeTruthy();
      const args = splitTopLevelStepArguments(line![1])!;
      const description = parseStepValue(args[slots.indexOf('Description')]);
      expect(description).toBe("Door's label, '#12'");
      expect(parseStepValue(args[slots.indexOf('Name')])).toBe(applyMutations ? 'Updated' : 'Old');

      const writer = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view });
      const file: IfcxFile = JSON.parse(writer.export({ applyMutations, includeProperties: false }).content);
      const parquet = await new ParquetExporter(store, undefined, applyMutations ? view : undefined).exportTable('entities');
      const rows = tableFromIPC(readParquet(parquet).intoIPCStream()).toArray();
      for (const id of [20, 21]) {
        const node = file.data.find(item => item.path === store.entities.getGlobalId(id));
        expect(node).toBeDefined();
        expect.soft(node!.attributes?.['bsi::ifc::prop::Description']).toBe(id === 20 ? description : undefined);
        const row = rows.find(item => Number(item.ExpressId) === id);
        expect.soft(row?.Description).toBe(id === 20 ? description : '');
      }
    });
  }
});
