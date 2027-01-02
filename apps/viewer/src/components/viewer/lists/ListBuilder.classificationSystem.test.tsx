/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14403: a model whose walls carry references from two classification
 * systems. The Lists builder offers one column per system and a system picker
 * on a classification filter; both default to every system, so lists saved
 * before the picker existed read exactly as they did. Runs the real parser,
 * the real viewer list adapter and the real Lists engine.
 */

import '@/test/setup-dom.js';

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { IfcTypeEnum } from '@ifc-lite/data';
import { Rule, type ListConditionRule } from '@ifc-lite/rules';
import { executeList, listConditionMatcher, type ListDefinition } from '@ifc-lite/lists';
import { render, cleanup, click, press } from '@/test/render.js';
import { createListDataProvider } from '@/lib/lists/adapter';
import { ListBuilder } from './ListBuilder.js';

const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,$);
#10=IFCWALL('0Wall000000000000000010',$,'Wall A',$,$,$,$,$,$);
#20=IFCWALL('0Wall000000000000000020',$,'Wall B',$,$,$,$,$,$);
#30=IFCWALL('0Wall000000000000000030',$,'Wall C',$,$,$,$,$,$);
#70=IFCCLASSIFICATION('NBS',$,$,'Uniclass 2015',$,$,$);
#71=IFCCLASSIFICATIONREFERENCE($,'Ss_25_10','Wall systems',#70,$,$);
#72=IFCRELASSOCIATESCLASSIFICATION('0Cls0000000000000000072',$,$,$,(#10),#71);
#80=IFCCLASSIFICATION('CRB',$,$,'eBKP-H',$,$,$);
#81=IFCCLASSIFICATIONREFERENCE($,'C2.1','Aussenwand',#80,$,$);
#82=IFCRELASSOCIATESCLASSIFICATION('0Cls0000000000000000082',$,$,$,(#10),#81);
#83=IFCCLASSIFICATIONREFERENCE($,'C2.2','Innenwand',#80,$,$);
#84=IFCRELASSOCIATESCLASSIFICATION('0Cls0000000000000000084',$,$,$,(#20),#83);
ENDSEC;
END-ISO-10303-21;
`;

async function parse(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(IFC);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function exactButton(root: ParentNode, text: string): HTMLButtonElement {
  const btn = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  assert.ok(btn, `Expected a button reading "${text}"`);
  return btn;
}

/** A scope chip reads its class-group label then the element count: "Walls" (scope-types.ts) + "3". */
function scopeChip(root: ParentNode, label: string, count: number): HTMLButtonElement {
  const text = `${label}${count}`;
  const btn = Array.from(root.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find((b) => b.textContent?.trim() === text);
  assert.ok(btn, `Expected the scope chip "${text}"`);
  return btn;
}

function chooseOption(picker: HTMLElement, label: string): void {
  press(picker, 'ArrowDown');
  const options = [...document.body.querySelectorAll('[role="option"]')];
  assert.deepEqual(options.map(option => option.textContent?.trim()), ['All systems', 'eBKP-H', 'Uniclass 2015']);
  const option = options.find(item => item.textContent?.trim() === label);
  assert.ok(option);
  press(option, 'Enter');
}

const cellsByName = (definition: ListDefinition, provider: ReturnType<typeof createListDataProvider>) =>
  Object.fromEntries(executeList(definition, provider).rows.map((row) => [row.values[0], row.values.slice(1)]));

afterEach(cleanup);

describe('Lists classification system (#14403)', () => {
  it('adds one column per system next to the every-system column, and the saved list splits the cells', async () => {
    const store = await parse();
    const provider = createListDataProvider(store, 'Two systems.ifc');
    let saved: ListDefinition | null = null;
    const ui = render(<ListBuilder providers={[provider]} stores={[store]} initial={null}
      onSave={(def) => { saved = def; }} onCancel={() => {}} onExecute={() => {}} />);

    click(scopeChip(ui, 'Walls', 3));
    click(exactButton(ui, 'Name'));
    click(exactButton(ui, 'Classification'));
    click(exactButton(ui, 'Classification: Uniclass 2015'));
    click(exactButton(ui, 'Classification: eBKP-H'));
    click(exactButton(ui, 'Save'));

    assert.ok(saved);
    const definition = saved as ListDefinition;
    assert.deepEqual(definition.entityTypes, [IfcTypeEnum.IfcWall]);
    assert.deepEqual(definition.columns.slice(1).map((col) => col.psetName), [undefined, 'Uniclass 2015', 'eBKP-H']);
    assert.deepEqual(cellsByName({ ...definition, groups: [] }, provider), {
      'Wall A': ['Ss_25_10, C2.1', 'Ss_25_10', 'C2.1'],
      'Wall B': ['C2.2', null, 'C2.2'],
      'Wall C': [null, null, null],
    });
  });

  it('limits a classification filter to the chosen system and keeps "All systems" for an existing rule', async () => {
    const store = await parse();
    const provider = createListDataProvider(store, 'Two systems.ifc');
    const existing = Rule.listCondition({ source: 'classification', propertyName: 'Classification', operator: 'exists', value: '' });
    const initial: ListDefinition = {
      id: 'l', name: 'Classified walls', createdAt: 1, updatedAt: 1, entityTypes: [IfcTypeEnum.IfcWall],
      groups: [{ combinator: 'AND', rules: [existing] }],
      columns: [{ id: 'attr-name', source: 'attribute', propertyName: 'Name', label: 'Name' }],
    };
    const saves: ListDefinition[] = [];
    const ui = render(<ListBuilder providers={[provider]} stores={[store]} initial={initial}
      onSave={(def) => { saves.push(def); }} onCancel={() => {}} onExecute={() => {}} />);

    const picker = ui.querySelector<HTMLElement>('[role="combobox"][aria-label="Classification system"]');
    assert.ok(picker, 'a classification rule shows the system picker');
    assert.equal(picker.textContent?.trim(), 'All systems');

    // Saved untouched: the rule stays the every-system rule it was.
    click(exactButton(ui, 'Save'));
    const untouched = saves[0].groups[0].rules[0] as ListConditionRule;
    assert.equal('psetName' in untouched, false);
    const matches = listConditionMatcher(provider);
    assert.deepEqual([10, 20, 30].filter((id) => matches(id, untouched)), [10, 20]);

    chooseOption(picker, 'Uniclass 2015');
    click(exactButton(ui, 'Save'));
    const limited = saves[1].groups[0].rules[0] as ListConditionRule;
    assert.equal(limited.psetName, 'Uniclass 2015');
    assert.deepEqual([10, 20, 30].filter((id) => matches(id, limited)), [10]);

    chooseOption(picker, 'All systems');
    click(exactButton(ui, 'Save'));
    assert.equal('psetName' in saves[2].groups[0].rules[0], false, 'back to All systems drops the system');
  });
});
