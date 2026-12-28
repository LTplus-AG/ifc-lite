/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { EntityTableBuilder, stepString } from '@ifc-lite/data';
import { IfcParser, getAttributeNamesForSchema } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { ifc5EntityRows } from './ifc5-effective-rows.js';
import { StepExporter } from './step-exporter.js';

it('maps a file IfcApproval by its IFC2X3 slots and preserves apostrophes (#14993)', async () => {
  const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('approval.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCCALENDARDATE(24,12,2026);
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCAPPROVAL('Original',#1,'Approved',$,$,'Before','ID-1');
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  const editor = new StoreEditor(store, view);
  const names = getAttributeNamesForSchema('IfcApproval', store.schemaVersion);
  editor.setPositionalAttribute(20, names.indexOf('Description'), stepString('$'));
  editor.setPositionalAttribute(20, names.indexOf('Name'), "'A'");
  const step = new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true });
  expect(new TextDecoder().decode(step.content)).toContain("#20=IFCAPPROVAL('$',#1,'Approved',$,$,'''A''','ID-1');");

  // Approvals need not be in a product-only table. Supply a source row for
  // the actual STEP record to exercise the exporter’s file-row branch.
  const table = new EntityTableBuilder(1, store.strings);
  table.add(20, 'IFCAPPROVAL', '', 'Before', 'Original', '');
  const data = { ...store, entities: table.build() };
  expect(ifc5EntityRows(data, view, true)[0]).toMatchObject({ name: "'A'", description: '$' });
  expect(ifc5EntityRows(data, view, false)[0]).toMatchObject({ name: 'Before', description: 'Original' });
});
