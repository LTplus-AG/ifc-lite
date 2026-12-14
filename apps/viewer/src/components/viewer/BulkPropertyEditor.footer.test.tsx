/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `BulkEditorFooter` gating as mounted inside the real `BulkPropertyEditor`
 * dialog: Review and Apply wait for a named target property, Apply goes clean
 * after a successful run, and a session denial disables Apply and labels it
 * with the visible reason.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { render, cleanup, click, advance } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { BulkPropertyEditor } from './BulkPropertyEditor.js';

const MODEL_ID = 'model-a';

function seed(collabRole: 'viewer' | null): MutablePropertyView {
  const view = new MutablePropertyView(null, MODEL_ID);
  useViewerStore.setState({
    ...fixtureModels(fixtureModel(MODEL_ID, {
      entities: [
        { expressId: 1, type: 'IfcWall', name: 'Wall A' },
        { expressId: 2, type: 'IfcWall', name: 'Wall B' },
      ],
    })),
    mutationViews: new Map([[MODEL_ID, view]]),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    dirtyModels: new Set(),
    mutationVersion: 0,
    collabRole,
    editEnabled: true,
  });
  return view;
}

const footerButton = (text: string) =>
  [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined;

async function choose(current: string, option: string): Promise<void> {
  const trigger = [...document.body.querySelectorAll('button[role="combobox"]')].find((b) => b.textContent === current);
  assert.ok(trigger, `a Select showing "${current}" must render`);
  click(trigger!);
  await advance(0);
  const item = [...document.body.querySelectorAll('[role="option"]')].find((o) => o.textContent === option);
  assert.ok(item, `option "${option}" must render`);
  click(item!);
  await advance(0);
}

async function openDialog(container: HTMLElement): Promise<void> {
  click([...container.querySelectorAll('button')].find((b) => b.textContent === 'Open')!);
  await advance(250);
}

describe('BulkPropertyEditor — footer gating', () => {
  afterEach(() => { cleanup(); });

  it('Review and Apply wait for a target property, and Apply goes clean after a successful run', async () => {
    const view = seed(null);
    const container = render(<BulkPropertyEditor trigger={<button>Open</button>} />);
    await openDialog(container);

    assert.equal(footerButton('Preview')?.disabled, false, 'Preview only needs ready targets');
    assert.equal(footerButton('Review as changes')?.disabled, true, 'Review waits for a property name');
    assert.equal(footerButton('Apply to')?.disabled, true, 'Apply waits for a property name');

    await choose('Set Property', 'Set Attribute');
    await choose('Select attribute', 'Name');
    const input = [...document.body.querySelectorAll('input')].find((i) => i.placeholder === 'Value') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, 'X');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    await advance(250);

    assert.equal(footerButton('Review as changes')?.disabled, false, 'Review is available once the attribute is named');
    assert.equal(footerButton('Apply to')?.disabled, false, 'Apply is available once the attribute is named');
    assert.match(footerButton('Apply to')?.textContent ?? '', /Apply to 2/);

    click(footerButton('Apply to')!);
    await advance(100);

    assert.equal(view.getAttributeMutationsForEntity(1).find((a) => a.name === 'Name')?.value, 'X');
    assert.equal(footerButton('Apply to')?.disabled, true, 'the completed draft is clean, so Apply is disabled');
    assert.equal(footerButton('Review as changes')?.disabled, false, 'Review stays available after the run');
  });

  it('a collab viewer sees the denial reason, and Apply is disabled and described by it', async () => {
    seed('viewer');
    const container = render(<BulkPropertyEditor trigger={<button>Open</button>} />);
    await openDialog(container);
    await choose('Set Property', 'Set Attribute');
    await choose('Select attribute', 'Name');
    await advance(250);

    const apply = footerButton('Apply to');
    assert.equal(apply?.disabled, true, 'Apply is disabled for a denied session');
    const describedBy = apply?.getAttribute('aria-describedby');
    assert.ok(describedBy, 'Apply is described by the denial notice');
    const notice = document.getElementById(describedBy!);
    assert.equal(notice?.tagName, 'OUTPUT', 'the description is the visible footer notice');
    assert.equal(notice?.textContent, 'Editing requires editor access in this shared session');
    assert.equal(footerButton('Review as changes')?.disabled, false, 'Review only proposes changes, so it stays available');
  });
});
