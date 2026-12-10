/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral regression tests for deferred export dialogs, `useExportRunner`,
 * and cold-boot `PropertiesPanelHost` activation.
 *
 * Imports only pre-existing viewer entry points (`EXPORT_COMMANDS`,
 * `useExportRunner`, `renderPanelBody`, `useViewerStore`) so the suite remains
 * loadable under the revert oracle.
 */
import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StrictMode, act } from 'react';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { fixtureDataStore, fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { renderPanelBody } from '@/lib/panels/renderPanelBody.js';
import { resolve } from '@/i18n/registry';
import { TOUR_ANCHORS } from '@/lib/tours/anchors';
import { EXPORT_COMMANDS, type ExportDialogCommand } from './export-commands.js';
import { useExportRunner } from '../useExportRunner.js';

const initialState = useViewerStore.getState();

function findDialogCommand(id: string): ExportDialogCommand {
  const command = EXPORT_COMMANDS.find((entry) => entry.id === id);
  assert.ok(command && command.kind === 'dialog', `dialog export command "${id}" exists`);
  return command;
}

afterEach(() => {
  cleanup();
  act(() => useViewerStore.setState(initialState));
});

describe('deferred export dialogs and PropertiesPanel cold-boot facade', () => {
  for (const id of ['ifc', 'cityjson', '3dm', 'landxml-terrain', 'render-still'] as const) {
    it(`keeps "${id}" off Radix DialogTrigger on cold boot and opens on the first click under StrictMode`, async () => {
      act(() => useViewerStore.setState({
        ...fixtureModels(fixtureModel('m')),
        ifcDataStore: fixtureDataStore(),
      }));
      const { Dialog } = findDialogCommand(id);
      const container = render(
        <StrictMode>
          <Dialog
            surface="ribbon"
            trigger={<button type="button" data-test-lazy-export={id}>Export {id}</button>}
          />
        </StrictMode>,
      );

      const trigger = container.querySelector<HTMLButtonElement>(`button[data-test-lazy-export="${id}"]`);
      assert.ok(trigger, `${id}: trigger renders synchronously with zero layout shift`);
      // Before interaction, the lazy dialog chunk has not mounted Radix DialogTrigger yet.
      assert.equal(
        trigger.getAttribute('aria-haspopup'),
        null,
        `${id}: deferred export trigger stays outside Radix DialogTrigger before first activation`,
      );
      assert.equal(document.querySelector('[role="dialog"]'), null);

      click(trigger);
      await waitFor(
        () => document.querySelector('[role="dialog"]') !== null,
        `${id}: single-clicking the deferred trigger loads and opens the real export dialog on the first click`,
      );
      assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
    });
  }

  it('opens a cold lazy export dialog exactly once via useExportRunner under StrictMode without toggling it closed', async () => {
    act(() => useViewerStore.setState({
      ...fixtureModels(fixtureModel('m')),
      ifcDataStore: fixtureDataStore(),
    }));

    let triggerExport: ((id: 'glb') => void) | null = null;
    function RunnerHarness() {
      const { runExport, dialog } = useExportRunner('palette');
      triggerExport = (id) => runExport({ id });
      return <>{dialog}</>;
    }

    render(<StrictMode><RunnerHarness /></StrictMode>);
    assert.ok(triggerExport);
    act(() => { triggerExport?.('glb'); });

    await waitFor(
      () => document.querySelector('[role="dialog"]') !== null,
      'AutoOpenTrigger opens a cold lazy export dialog once without double-click toggling it closed',
    );
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
  });

  it('keeps the Properties tour anchor and empty chrome synchronous, then loads the full inspector when a model loads', async () => {
    act(() => useViewerStore.setState({
      models: new Map(),
      activeModelId: null,
      ifcDataStore: null,
      loading: false,
      selectedEntityId: null,
      selectedEntity: null,
      selectedModelId: null,
      selectedLandXmlSource: null,
      selectedEntities: [],
      selectedEntitiesSet: new Set(),
    }));

    const container = render(renderPanelBody('properties', () => {}));
    const emptyTitle = resolve('properties.panel.emptyTitle');
    const singleHint = resolve('properties.panel.emptyHintSingleModel');
    const multiHint = resolve('properties.panel.emptyHintMultiModel');
    assert.ok(
      container.querySelector(`[data-tour="${TOUR_ANCHORS.propertiesPanel}"]`),
      'properties tour anchor is present synchronously on cold boot',
    );
    assert.ok(container.querySelector('h2'), 'properties header chrome is present synchronously');
    assert.ok(
      (container.textContent ?? '').includes(emptyTitle) && (container.textContent ?? '').includes(singleHint),
      'cold-boot empty chrome renders the empty-selection title and single-model hint synchronously',
    );
    assert.equal(
      (container.textContent ?? '').includes('ArchShell_Unique42.ifc'),
      false,
      'model name is absent before a model is loaded',
    );

    const archModel = {
      ...fixtureModel('ArchShell_Unique42.ifc'),
      loadedAt: Date.now(),
      fileSize: 1024,
      schemaVersion: 'IFC4' as const,
    };
    const structModel = {
      ...fixtureModel('StructFrame_Unique99.ifc'),
      loadedAt: Date.now(),
      fileSize: 2048,
      schemaVersion: 'IFC4' as const,
    };
    act(() => useViewerStore.setState({
      ...fixtureModels(archModel),
      selectedModelId: 'ArchShell_Unique42.ifc',
    }));
    await waitFor(
      () => (container.textContent ?? '').includes('ArchShell_Unique42.ifc')
        && !(container.textContent ?? '').includes(emptyTitle),
      'full PropertiesPanel activates once a model is selected and replaces empty chrome',
    );

    // Multi-model session with no selection switches to the multi-model empty hint.
    act(() => useViewerStore.setState({
      ...fixtureModels(archModel, structModel),
      selectedModelId: null,
    }));
    await waitFor(
      () => (container.textContent ?? '').includes(multiHint),
      'multi-model session with no selection renders the multi-model empty hint',
    );
  });
});
