/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral tests for SheetSetupPanel configuration sections and paper-size lookup:
 * - Enabling drawing sheet and changing Paper Size updates activeSheet dimensions and combobox lookup
 * - Changing Title Block layout, invoking Edit Title Block Fields, and toggling Scale Bar / North Arrow
 * - Saving, loading, and deleting Saved Sheet Templates through mounted controls
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { resolve } from '@/i18n/registry.js';
import { cleanup, click, render, type } from '@/test/render';
import { useViewerStore } from '@/store';
import { SheetSetupPanel } from './SheetSetupPanel';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState);
  localStorage.clear();
});

describe('SheetSetupPanel — sections and paper size selection', () => {
  it('enables the sheet and switches paper size with synchronized combobox state', () => {
    useViewerStore.setState({
      activeSheet: null,
      sheetEnabled: false,
      savedSheetTemplates: [],
    });

    const ui = render(<SheetSetupPanel />);

    const enableBtn = [...ui.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === resolve('sheetsPdf.sheetSetup.enableButton'),
    );
    assert.ok(enableBtn, 'renders Enable Sheet button when no sheet exists');
    click(enableBtn);

    assert.equal(useViewerStore.getState().sheetEnabled, true);
    assert.ok(useViewerStore.getState().activeSheet, 'creates activeSheet on enable');
    assert.ok(ui.textContent?.includes('420 × 297 mm'), 'displays default A3 dimensions');

    const paperTrigger = [...ui.querySelectorAll('[role="combobox"]')][0];
    assert.ok(paperTrigger, 'Paper Size combobox renders');
    assert.ok(paperTrigger.textContent?.includes('A3 Landscape'));
    click(paperTrigger);

    const a4Option = [...document.querySelectorAll('[role="option"]')].find((opt) =>
      opt.textContent?.includes('A4 Portrait'),
    );
    assert.ok(a4Option, 'A4 Portrait paper size option renders');
    click(a4Option);

    const updated = useViewerStore.getState().activeSheet;
    assert.equal(updated?.paper.widthMm, 210);
    assert.equal(updated?.paper.heightMm, 297);
    assert.ok(ui.textContent?.includes('210 × 297 mm'), 'dimensions update after selection');
    assert.ok(
      [...ui.querySelectorAll('[role="combobox"]')][0]?.textContent?.includes('A4 Portrait'),
      'combobox value reflects newly selected A4 Portrait paper size',
    );
  });

  it('updates title block layout, scale bar / north arrow switches, and saved templates', () => {
    useViewerStore.setState({
      activeSheet: null,
      sheetEnabled: false,
      savedSheetTemplates: [],
    });
    useViewerStore.getState().createSheet({ paperId: 'A4_PORTRAIT' });
    useViewerStore.getState().setSheetEnabled(true);

    let openedEditor = 0;
    const ui = render(<SheetSetupPanel onOpenTitleBlockEditor={() => { openedEditor += 1; }} />);

    const layoutTrigger = [...ui.querySelectorAll('[role="combobox"]')].find((node) =>
      node.textContent?.includes(resolve('sheetsPdf.sheetSetup.layoutStandard')),
    );
    assert.ok(layoutTrigger, 'Title block layout combobox renders');
    click(layoutTrigger);
    const extendedOpt = [...document.querySelectorAll('[role="option"]')].find((opt) =>
      opt.textContent?.trim() === resolve('sheetsPdf.sheetSetup.layoutExtended'),
    );
    assert.ok(extendedOpt, 'Extended layout option renders');
    click(extendedOpt);
    assert.equal(useViewerStore.getState().activeSheet?.titleBlock.layout, 'extended');

    const editFieldsBtn = [...ui.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(resolve('sheetsPdf.sheetSetup.editTitleBlockFieldsButton')),
    );
    assert.ok(editFieldsBtn, 'Edit Title Block Fields button renders');
    click(editFieldsBtn);
    assert.equal(openedEditor, 1, 'invokes onOpenTitleBlockEditor callback');

    const switches = [...ui.querySelectorAll('[role="switch"]')];
    assert.equal(switches.length, 3, 'renders Sheet enabled, Scale Bar, and North Arrow switches');
    click(switches[1]);
    assert.equal(useViewerStore.getState().activeSheet?.scaleBar.visible, false);
    click(switches[2]);
    assert.equal(useViewerStore.getState().activeSheet?.northArrow.style, 'none');

    const templatesTrigger = [...ui.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(resolve('sheetsPdf.sheetSetup.savedTemplatesHeading')),
    );
    assert.ok(templatesTrigger, 'Saved Templates collapsible trigger renders');
    click(templatesTrigger);

    const templateInput = ui.querySelector<HTMLInputElement>(
      `input[aria-label="${resolve('sheetsPdf.sheetSetup.templateNamePlaceholder')}"]`,
    );
    assert.ok(templateInput, 'template name input renders once expanded');
    type(templateInput, 'Arch A4');

    const saveBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('sheetsPdf.sheetSetup.saveTemplate')}"]`,
    );
    assert.ok(saveBtn && !saveBtn.disabled, 'Save template icon button enables when named');
    click(saveBtn);

    const saved = useViewerStore.getState().savedSheetTemplates;
    assert.equal(saved.length, 1);
    assert.equal(saved[0]?.name, 'Arch A4');

    act(() => {
      useViewerStore.getState().setPaperSize('A3_LANDSCAPE');
    });
    assert.equal(useViewerStore.getState().activeSheet?.paper.widthMm, 420);

    const loadBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('sheetsPdf.sheetSetup.loadTemplate', { name: 'Arch A4' })}"]`,
    );
    assert.ok(loadBtn, 'Load template button renders');
    click(loadBtn);
    assert.equal(useViewerStore.getState().activeSheet?.paper.widthMm, 210, 'loading template restores A4 width');

    const deleteBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('sheetsPdf.sheetSetup.deleteTemplate', { name: 'Arch A4' })}"]`,
    );
    assert.ok(deleteBtn, 'Delete template button renders');
    click(deleteBtn);
    assert.equal(useViewerStore.getState().savedSheetTemplates.length, 0);
  });
});
