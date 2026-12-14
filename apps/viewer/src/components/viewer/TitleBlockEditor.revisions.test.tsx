/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { useState } from 'react';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from '@/i18n/registry.js';
import { cleanup, click, render, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { createDefaultSheet } from '@/store/slices/sheetSlice';
import { restoreSheet } from '@/store/slices/sheetSlice.validation';
import { TitleBlockEditor } from './TitleBlockEditor.js';

afterEach(() => {
  cleanup();
  useViewerStore.setState({ activeSheet: null, sheetEnabled: false });
});

function findButtons(text: string): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')].filter(
    (b) => b.textContent?.trim() === text,
  );
}

function getInput(ariaLabel: string): HTMLInputElement | null {
  return document.body.querySelector<HTMLInputElement>(`input[aria-label="${ariaLabel}"]`);
}

function ToggleHost() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" data-testid="toggle-dialog" onClick={() => setOpen((prev) => !prev)}>
        Toggle
      </button>
      <TitleBlockEditor open={open} onOpenChange={setOpen} />
    </>
  );
}

describe('TitleBlockEditor — revisions and custom fields', () => {
  it('adds and removes revision entries through the revision history section', () => {
    const sheet = restoreSheet(createDefaultSheet());
    assert.ok(sheet);
    useViewerStore.setState({ activeSheet: { ...sheet, revisions: [] }, sheetEnabled: true });

    render(<TitleBlockEditor open onOpenChange={() => {}} />);
    assert.ok(document.body.textContent?.includes(resolve('sheetsPdf.titleBlock.noRevisions')));

    const addRevisionLabel = resolve('sheetsPdf.titleBlock.addRevisionButton');
    const openBtn = findButtons(addRevisionLabel)[0];
    assert.ok(openBtn, 'renders open Add Revision button');
    click(openBtn);

    const revInput = getInput(resolve('sheetsPdf.titleBlock.revisionNumberLabel'));
    const descInput = getInput(resolve('sheetsPdf.titleBlock.descriptionLabel'));
    const authorInput = getInput(resolve('sheetsPdf.titleBlock.authorLabel'));
    assert.ok(revInput && descInput && authorInput, 'renders revision form inputs');

    const submitButtons = findButtons(addRevisionLabel);
    const submitBtn = submitButtons[submitButtons.length - 1];
    assert.ok(submitBtn && submitBtn.disabled, 'submit Add Revision button starts disabled');

    type(revInput, 'A');
    type(descInput, 'Issued for review');
    type(authorInput, 'LT');
    assert.equal(submitBtn.disabled, false);
    click(submitBtn);

    const revisions = useViewerStore.getState().activeSheet?.revisions ?? [];
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0]?.revision, 'A');
    assert.equal(revisions[0]?.description, 'Issued for review');
    assert.equal(revisions[0]?.author, 'LT');
    assert.ok(document.body.textContent?.includes('Issued for review'));
    assert.ok(document.body.textContent?.includes(resolve('sheetsPdf.titleBlock.byAuthor', { author: 'LT' })));
    assert.equal(getInput(resolve('sheetsPdf.titleBlock.revisionNumberLabel')), null, 'form hides after adding revision');

    const removeBtn = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('sheetsPdf.titleBlock.removeRevisionLabel', { revision: 'A' })}"]`,
    );
    assert.ok(removeBtn, 'renders remove revision button');
    click(removeBtn);

    assert.equal(useViewerStore.getState().activeSheet?.revisions.length, 0);
    assert.ok(document.body.textContent?.includes(resolve('sheetsPdf.titleBlock.noRevisions')));
  });

  it('adds, edits, and removes a custom title block field', () => {
    const sheet = restoreSheet(createDefaultSheet());
    assert.ok(sheet);
    useViewerStore.setState({ activeSheet: sheet, sheetEnabled: true });

    render(<TitleBlockEditor open onOpenChange={() => {}} />);

    const addFieldBtn = findButtons(resolve('sheetsPdf.titleBlock.addFieldButton'))[0];
    assert.ok(addFieldBtn, 'renders Add Field button');
    click(addFieldBtn);

    const labelInput = getInput(resolve('sheetsPdf.titleBlock.fieldLabelPlaceholder'));
    assert.ok(labelInput, 'renders custom field label input');
    type(labelInput, 'Discipline');

    const confirmAddBtn = findButtons(resolve('common.add'))[0];
    assert.ok(confirmAddBtn && !confirmAddBtn.disabled);
    click(confirmAddBtn);

    const disciplineInput = getInput('Discipline');
    assert.ok(disciplineInput, 'renders new custom field input');
    type(disciplineInput, 'Structural');

    const storedField = useViewerStore.getState().activeSheet?.titleBlock.fields.find((f) => f.label === 'Discipline');
    assert.equal(storedField?.value, 'Structural');

    const removeFieldBtn = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('sheetsPdf.titleBlock.removeFieldLabel', { label: 'Discipline' })}"]`,
    );
    assert.ok(removeFieldBtn, 'renders remove custom field button');
    click(removeFieldBtn);

    assert.equal(getInput('Discipline'), null);
  });

  it('preserves an in-progress revision draft across dialog hide and reopen', () => {
    const sheet = restoreSheet(createDefaultSheet());
    assert.ok(sheet);
    useViewerStore.setState({ activeSheet: { ...sheet, revisions: [] }, sheetEnabled: true });

    const ui = render(<ToggleHost />);
    const toggleBtn = ui.querySelector<HTMLButtonElement>('[data-testid="toggle-dialog"]');
    assert.ok(toggleBtn, 'renders dialog toggle control');

    const openBtn = findButtons(resolve('sheetsPdf.titleBlock.addRevisionButton'))[0];
    assert.ok(openBtn, 'renders open Add Revision button');
    click(openBtn);

    const revInput = getInput(resolve('sheetsPdf.titleBlock.revisionNumberLabel'));
    const descInput = getInput(resolve('sheetsPdf.titleBlock.descriptionLabel'));
    assert.ok(revInput && descInput, 'renders revision form inputs');
    type(revInput, 'B');
    type(descInput, 'WIP draft');

    click(toggleBtn);
    assert.equal(getInput(resolve('sheetsPdf.titleBlock.revisionNumberLabel')), null, 'dialog content unmounts when hidden');

    click(toggleBtn);
    assert.equal(getInput(resolve('sheetsPdf.titleBlock.revisionNumberLabel'))?.value, 'B');
    assert.equal(getInput(resolve('sheetsPdf.titleBlock.descriptionLabel'))?.value, 'WIP draft');
  });
});
