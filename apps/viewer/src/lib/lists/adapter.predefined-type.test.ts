/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { StepExporter } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { createListDataProvider } from './adapter.js';

const guid = '0GUID00000000000000020';
type Edit = (view: MutablePropertyView, id: number) => void;

const cases: ReadonlyArray<{ label: string; edit: Edit; type: string; objectType: string; predefined: string }> = [
  {
    label: 'a class choice replaces an earlier named edit', type: 'IFCSLAB', objectType: '', predefined: 'ROOF',
    edit: (view, id) => { view.setAttribute(id, 'PredefinedType', 'PARAPET'); view.setEntityType(id, 'IfcSlab', 'ROOF', 'IfcWall'); },
  },
  {
    label: 'a carried ROOF is left out of a column', type: 'IFCCOLUMN', objectType: '', predefined: '',
    edit: (view, id) => { view.setAttribute(id, 'PredefinedType', 'ROOF'); view.setEntityType(id, 'IfcColumn', null, 'IfcWall'); },
  },
  {
    label: 'free text is USERDEFINED with its label', type: 'IFCROOF', objectType: 'Mansard', predefined: 'USERDEFINED',
    edit: (view, id) => { view.setEntityType(id, 'IfcRoof', 'Mansard', 'IfcWall'); },
  },
];

for (const made of [false, true]) {
  for (const { label, edit, type, objectType, predefined } of cases) {
    it(`List columns show what STEP saves, ${made ? 'created' : 'file'} wall: ${label} (#15380)`, async () => {
      const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${guid}',$,'Wall',$,$,$,$,$,.SHEAR.);
ENDSEC;
END-ISO-10303-21;`;
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
      const view = createModelMutationView(store, 'm');
      const id = made
        ? view.createEntity('IfcWall', ['0GUID00000000000000030', null, 'Wall', null, null, null, null, null, '.SHEAR.']).expressId : 20;
      edit(view, id);

      const saved = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
      const line = saved.split('\n').find(row => row.startsWith(`#${id}=`));
      const label5 = objectType ? `'${objectType}'` : '$', slot9 = predefined ? `.${predefined}.` : '$';
      assert.equal(line, `#${id}=${type}('${made ? '0GUID00000000000000030' : guid}',$,'Wall',$,${label5},$,$,$,${slot9});`);

      const provider = createListDataProvider(store, '', undefined, view);
      assert.equal(provider.getEntityPredefinedType?.(id), predefined);
      assert.equal(provider.getEntityObjectType(id), objectType);
      assert.equal(provider.getEntityName(id), 'Wall');
    });
  }
}
