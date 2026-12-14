/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral tests for DrawingSettingsPanel preset rules and custom rule editing:
 * - Preset selection renders direct and compound IFC type summaries and copies rules to custom
 * - Global overrides enable/disable toggle updates store state and aria-pressed
 * - Adding a custom rule edits name, fill hex color, custom mm line weight, enabled state, and deletes cleanly
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GraphicOverridePreset } from '@ifc-lite/drawing-2d';
import { resolve } from '@/i18n/registry.js';
import { cleanup, click, render, type } from '@/test/render';
import { useViewerStore } from '@/store';
import { DrawingSettingsPanel } from './DrawingSettingsPanel';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState);
});

const SAMPLE_PRESETS: GraphicOverridePreset[] = [
  {
    id: 'preset-structural',
    name: 'Structural Contrast',
    icon: 'Building2',
    builtIn: true,
    rules: [
      {
        id: 'rule-direct',
        name: 'Load-Bearing Envelope',
        enabled: true,
        priority: 10,
        criteria: {
          type: 'ifcType',
          ifcTypes: ['IfcWall', 'IfcSlab'],
          includeSubtypes: true,
        },
        style: { fillColor: '#404040', strokeColor: '#000000' },
      },
      {
        id: 'rule-compound',
        name: 'Exterior Openings',
        enabled: true,
        priority: 20,
        criteria: {
          logic: 'and',
          conditions: [
            {
              type: 'ifcType',
              ifcTypes: ['IfcDoor'],
              includeSubtypes: true,
            },
          ],
        },
        style: { fillColor: '#909090' },
      },
    ],
  },
];

describe('DrawingSettingsPanel — preset & custom rules', () => {
  it('toggles global overrides and renders preset rule IFC types before copying to custom rules', () => {
    useViewerStore.setState({
      graphicOverridePresets: SAMPLE_PRESETS,
      activePresetId: 'preset-structural',
      customOverrideRules: [],
      overridesEnabled: true,
    });

    const ui = render(<DrawingSettingsPanel />);

    assert.ok(ui.textContent?.includes('Load-Bearing Envelope'), 'renders preset rule name');
    assert.ok(ui.textContent?.includes('IfcWall, IfcSlab'), 'renders direct IFC types summary');
    assert.ok(ui.textContent?.includes('IfcDoor'), 'renders compound condition IFC types summary');

    const toggleLabel = resolve('drawingUnderlay.settings.overridesEnabled');
    const toggleBtn = [...ui.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === toggleLabel,
    );
    assert.ok(toggleBtn, 'renders overrides toggle button');
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
    click(toggleBtn);
    assert.equal(useViewerStore.getState().overridesEnabled, false);

    const copyBtn = [...ui.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(resolve('drawingUnderlay.settings.editAsCustomButton')),
    );
    assert.ok(copyBtn, 'renders Edit as Custom button');
    click(copyBtn);

    const state = useViewerStore.getState();
    assert.equal(state.activePresetId, null, 'clears active preset after copying rules');
    assert.equal(state.customOverrideRules.length, 2, 'copies both preset rules to custom list');
    assert.deepEqual(
      state.customOverrideRules.map((r) => r.name),
      ['Load-Bearing Envelope', 'Exterior Openings'],
    );
  });

  it('adds, edits, toggles, and deletes a custom override rule through mounted controls', () => {
    useViewerStore.setState({
      graphicOverridePresets: SAMPLE_PRESETS,
      activePresetId: null,
      customOverrideRules: [],
      overridesEnabled: true,
    });

    const ui = render(<DrawingSettingsPanel />);
    const addBtn = [...ui.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(resolve('drawingUnderlay.settings.addCustomRuleButton')),
    );
    assert.ok(addBtn, 'renders Add Custom Rule button');
    click(addBtn);

    assert.equal(useViewerStore.getState().customOverrideRules.length, 1);

    const nameInput = ui.querySelector<HTMLInputElement>(
      `input[aria-label="${resolve('drawingUnderlay.settings.ruleNameLabel')}"]`,
    );
    assert.ok(nameInput, 'rule name input renders in edit mode');
    type(nameInput, 'Fire Walls');
    assert.equal(useViewerStore.getState().customOverrideRules[0]?.name, 'Fire Walls');

    const fillHexInput = ui.querySelector<HTMLInputElement>(
      `input[aria-label="${resolve('drawingUnderlay.settings.fillColorHexLabel')}"]`,
    );
    assert.ok(fillHexInput, 'fill color hex input renders in edit mode');
    type(fillHexInput, '#cc2200');
    assert.equal(useViewerStore.getState().customOverrideRules[0]?.style.fillColor, '#cc2200');

    const lineWeightTrigger = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('drawingUnderlay.settings.lineWeightLabel')}"]`,
    );
    assert.ok(lineWeightTrigger, 'line weight selector renders');
    click(lineWeightTrigger);
    const heavyOption = [...document.querySelectorAll('[role="option"]')].find(
      (opt) => opt.textContent?.trim() === 'Heavy (0.5mm)',
    );
    assert.ok(heavyOption, 'heavy line weight option renders');
    click(heavyOption);
    assert.equal(useViewerStore.getState().customOverrideRules[0]?.style.lineWeight, 'heavy');

    click(lineWeightTrigger);
    const customOption = [...document.querySelectorAll('[role="option"]')].find(
      (opt) => opt.textContent?.trim() === resolve('drawingUnderlay.settings.customLineWeightOption'),
    );
    assert.ok(customOption, 'custom line weight option renders');
    click(customOption);
    assert.equal(useViewerStore.getState().customOverrideRules[0]?.style.lineWeight, 0.35);

    const customMmInput = ui.querySelector<HTMLInputElement>(
      `input[aria-label="${resolve('drawingUnderlay.settings.customLineWeightInputLabel')}"]`,
    );
    assert.ok(customMmInput, 'custom mm input appears when Custom is chosen');
    type(customMmInput, '0.75');
    assert.equal(useViewerStore.getState().customOverrideRules[0]?.style.lineWeight, 0.75);

    const doneBtn = [...ui.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === resolve('common.done'),
    );
    assert.ok(doneBtn, 'Done button renders in edit mode');
    click(doneBtn);

    const disableBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('drawingUnderlay.settings.disableRule', { name: 'Fire Walls' })}"]`,
    );
    assert.ok(disableBtn, 'summary row shows rule disable icon button');
    click(disableBtn);
    assert.equal(useViewerStore.getState().customOverrideRules[0]?.enabled, false);

    const summaryBtn = [...ui.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Fire Walls'),
    );
    assert.ok(summaryBtn, 'summary row opens rule edit mode on click');
    click(summaryBtn);

    const deleteBtn = [...ui.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(resolve('common.delete')),
    );
    assert.ok(deleteBtn, 'Delete button renders inside edit mode');
    click(deleteBtn);
    assert.equal(useViewerStore.getState().customOverrideRules.length, 0);
  });
});
