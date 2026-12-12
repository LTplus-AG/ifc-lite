/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render } from '@/test/render.js';
import { useFileCommands } from '../toolbar/useFileCommands';
import { RibbonToolbar } from './RibbonToolbar';
import { HomeTab } from './tabs/HomeTab';
import { ElementsTab } from './tabs/ElementsTab';
import { ViewTab } from './tabs/ViewTab';
import { FileTab } from './tabs/FileTab';
import { AnalyzeTab } from './tabs/AnalyzeTab';
import { AuthorTab } from './tabs/AuthorTab';
import { RIBBON_EXPORT_ICONS } from './tabs/ribbon-export-icons';

function FileTabHarness() {
  const fileCommands = useFileCommands();
  return <FileTab fileCommands={fileCommands} />;
}

function assertAllPrimaryRibbonButtonsUseHouseIcons(container: HTMLElement, surfaceName: string): void {
  const buttons = Array.from(
    container.querySelectorAll<HTMLButtonElement>('button[data-command-id], button[data-ribbon-content-source]'),
  ).filter((button) => button.getAttribute('data-ribbon-content-id') !== 'tool:walk-menu');

  assert.ok(buttons.length > 0, `${surfaceName}: expected rendered ribbon buttons`);

  for (const button of buttons) {
    const id = button.getAttribute('data-command-id')
      ?? button.getAttribute('data-ribbon-content-id')
      ?? button.getAttribute('aria-label')
      ?? '<unknown>';
    const houseIcons = button.querySelectorAll('svg[data-testid="icon-stub"]');
    const nonChevronLucide = button.querySelectorAll('svg.lucide:not(.lucide-chevron-down):not(.lucide-chevron-up)');
    assert.equal(
      nonChevronLucide.length,
      0,
      `${surfaceName}: button "${id}" must not render a 2px Lucide icon (${Array.from(nonChevronLucide).map((el) => el.getAttribute('class')).join(', ')})`,
    );
    assert.ok(
      houseIcons.length >= 1,
      `${surfaceName}: button "${id}" must render a 1px house icon stub`,
    );
  }
}

afterEach(() => {
  cleanup();
});

describe('ribbon button icon standard', () => {
  it('every mounted ribbon tab renders 1px house icons instead of Lucide fallbacks', () => {
    const tabs: Array<{ name: string; element: React.ReactElement }> = [
      { name: 'HomeTab', element: <HomeTab /> },
      { name: 'ElementsTab', element: <ElementsTab /> },
      { name: 'ViewTab', element: <ViewTab /> },
      { name: 'FileTab', element: <FileTabHarness /> },
      { name: 'AnalyzeTab', element: <AnalyzeTab /> },
      { name: 'AuthorTab', element: <AuthorTab /> },
    ];

    for (const { name, element } of tabs) {
      const container = render(element);
      assertAllPrimaryRibbonButtonsUseHouseIcons(container, name);
      cleanup();
    }
  });

  it('previously mismatched Elements, File, Author, Analyze, Home, and Toolbar buttons all use house icons', () => {
    const elements = render(<ElementsTab />);
    for (const id of [
      'vis:transparent',
      'vis:opacity-menu',
      'vis:reset-transparency',
      'vis:toggle-iso',
      'vis:reset-colors',
    ]) {
      const btn = elements.querySelector<HTMLButtonElement>(`button[data-command-id="${id}"]`);
      assert.ok(btn, `expected ElementsTab button ${id}`);
      assert.equal(btn.querySelectorAll('svg[data-testid="icon-stub"]').length, 1, `${id} should use a house icon`);
      assert.equal(btn.querySelectorAll('svg.lucide:not(.lucide-chevron-down)').length, 0, `${id} must not use Lucide`);
    }
    cleanup();

    const home = render(<HomeTab />);
    for (const id of ['view:fit', 'vis:show']) {
      const btn = home.querySelector<HTMLButtonElement>(`button[data-command-id="${id}"]`);
      assert.ok(btn, `expected HomeTab button ${id}`);
      assert.equal(btn.querySelectorAll('svg[data-testid="icon-stub"]').length, 1, `${id} should use a house icon`);
    }
    cleanup();

    const file = render(<FileTabHarness />);
    for (const selector of [
      'button[data-command-id="file:model-tags"]',
      'button[data-command-id="file:open-federation-setup"]',
      'button[data-command-id="learn:hub"]',
      'button[data-ribbon-content-id="help:shortcuts"]',
    ]) {
      const btn = file.querySelector<HTMLButtonElement>(selector);
      assert.ok(btn, `expected FileTab button ${selector}`);
      assert.equal(btn.querySelectorAll('svg[data-testid="icon-stub"]').length, 1, `${selector} should use a house icon`);
    }
    cleanup();

    const exportIcons = render(
      <div>
        {Object.entries(RIBBON_EXPORT_ICONS).map(([id, Icon]) => (
          <button key={id} type="button" data-export-icon={id}>
            <Icon />
          </button>
        ))}
      </div>,
    );
    for (const [id] of Object.entries(RIBBON_EXPORT_ICONS)) {
      const btn = exportIcons.querySelector<HTMLButtonElement>(`button[data-export-icon="${id}"]`);
      assert.ok(btn, `expected RIBBON_EXPORT_ICONS button for ${id}`);
      assert.equal(btn.querySelectorAll('svg[data-testid="icon-stub"]').length, 1, `RIBBON_EXPORT_ICONS.${id} should render a house icon`);
      assert.equal(btn.querySelectorAll('svg.lucide').length, 0, `RIBBON_EXPORT_ICONS.${id} must not render Lucide`);
    }
    assert.ok(
      exportIcons.querySelector('button[data-export-icon="more"]'),
      'RIBBON_EXPORT_ICONS must supply a house icon for the More formats button',
    );
    cleanup();

    const author = render(<AuthorTab />);
    const changesBtn = author.querySelector<HTMLButtonElement>('button[data-command-id="panel:changes"]');
    assert.ok(changesBtn, 'expected AuthorTab panel:changes button');
    assert.equal(changesBtn.querySelectorAll('svg[data-testid="icon-stub"]').length, 1, 'panel:changes should use a house icon');
    cleanup();

    const analyze = render(<AnalyzeTab />);
    const idsStudioBtn = analyze.querySelector<HTMLButtonElement>('button[data-command-id="panel:idsStudio"]');
    assert.ok(idsStudioBtn, 'expected AnalyzeTab panel:idsStudio button');
    assert.equal(idsStudioBtn.querySelectorAll('svg[data-testid="icon-stub"]').length, 1, 'panel:idsStudio should use a house icon');
    cleanup();

    const toolbar = render(<RibbonToolbar />);
    const editBtn = toolbar.querySelector<HTMLButtonElement>('button[data-command-id="tool:edit-mode"]');
    assert.ok(editBtn, 'expected RibbonToolbar edit-mode button');
    assert.equal(editBtn.querySelectorAll('svg[data-testid="icon-stub"]').length, 1, 'tool:edit-mode should use a house icon');

    const kbd = toolbar.querySelector('kbd');
    const paletteBtn = kbd?.closest('button');
    assert.ok(paletteBtn, 'expected RibbonToolbar command palette button');
    assert.equal(paletteBtn.querySelectorAll('svg[data-testid="icon-stub"]').length, 1, 'command palette button should use a house icon');
    assert.equal(paletteBtn.querySelectorAll('svg.lucide').length, 0, 'command palette button must not use Lucide');
  });
});
