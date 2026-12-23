/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13200: Ribbon menu loops (Elements Tree view, View camera presets, Home Walk
 * split menu, View Site group) respect `isSurfaceCommandAvailable` when an
 * embedding host switches commands or features off, and hide their parent menu
 * trigger/group when zero items remain available.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, render } from '@/test/render';
import { resetFeaturesForTest, type FeatureId } from '@/lib/features';
import { COMMAND_FEATURE } from '@/components/viewer/surface-command-features';
import type { SurfaceCommandId } from '@/components/viewer/surface-command-registry';
import { ElementsTab } from './tabs/ElementsTab';
import { ViewTab } from './tabs/ViewTab';
import { HomeTab } from './tabs/HomeTab';

function withCommandGates(gates: Partial<Record<SurfaceCommandId, FeatureId>>, run: () => void): void {
  const previous = new Map<string, { had: boolean; value: unknown }>();
  for (const [id, feature] of Object.entries(gates)) {
    previous.set(id, {
      had: Object.prototype.hasOwnProperty.call(COMMAND_FEATURE, id),
      value: Reflect.get(COMMAND_FEATURE, id),
    });
    Reflect.set(COMMAND_FEATURE, id, feature);
  }
  try {
    run();
  } finally {
    for (const [id, entry] of previous) {
      if (entry.had) Reflect.set(COMMAND_FEATURE, id, entry.value);
      else Reflect.deleteProperty(COMMAND_FEATURE, id);
    }
  }
}

function openMenu(trigger: HTMLElement | null, label: string): void {
  assert.equal(trigger !== null, true, `${label} trigger must render`);
  act(() => {
    trigger!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  });
}

const ALL_TREE_VIEW_IDS: readonly SurfaceCommandId[] = [
  'elements:spatial',
  'elements:class',
  'elements:type',
  'elements:materials',
  'elements:groups',
  'elements:presentation-layers',
];

const ALL_CAMERA_PRESET_IDS: readonly SurfaceCommandId[] = [
  'view:top',
  'view:bottom',
  'view:front',
  'view:back',
  'view:left',
  'view:right',
];

afterEach(() => {
  cleanup();
  resetFeaturesForTest();
});

describe('ribbon menu surface-command availability (#13200)', () => {
  it('ElementsTab Tree view menu omits host-disabled presentation-layers and hides trigger when all modes are off', () => {
    const baseline = render(<ElementsTab />);
    openMenu(baseline.querySelector('[data-ribbon-content-id="elements:tree-view"]'), 'Tree view (baseline)');
    assert.equal(
      document.querySelectorAll('[role="menu"] [data-command-id="elements:presentation-layers"]').length,
      1,
      'presentation-layers is present before a host disables it',
    );
    cleanup();

    withCommandGates({ 'elements:presentation-layers': 'edit.model' }, () => {
      resetFeaturesForTest({ default: 'all', disable: ['edit.model'] });
      const container = render(<ElementsTab />);
      openMenu(container.querySelector('[data-ribbon-content-id="elements:tree-view"]'), 'Tree view');
      assert.equal(
        document.querySelectorAll('[role="menu"] [data-command-id="elements:presentation-layers"]').length,
        0,
        'disabled presentation-layers must be omitted from Tree view menu',
      );
      assert.equal(
        document.querySelectorAll('[role="menu"] [data-command-id="elements:spatial"]').length,
        1,
        'available Tree view modes remain selectable',
      );
    });

    cleanup();

    const disableAllTree = Object.fromEntries(ALL_TREE_VIEW_IDS.map((id) => [id, 'edit.model'])) as Partial<Record<SurfaceCommandId, FeatureId>>;
    withCommandGates(disableAllTree, () => {
      resetFeaturesForTest({ default: 'all', disable: ['edit.model'] });
      const container = render(<ElementsTab />);
      assert.equal(
        container.querySelectorAll('[data-ribbon-content-id="elements:tree-view"]').length,
        0,
        'Tree view trigger hides when zero modes remain available',
      );
    });
  });

  it('ViewTab Views preset menu omits host-disabled camera presets and hides trigger when all presets are off', () => {
    const baseline = render(<ViewTab />);
    openMenu(baseline.querySelector('[data-ribbon-content-id="view:presets-menu"]'), 'Views (baseline)');
    assert.equal(
      document.querySelectorAll('[role="menu"] [data-command-id="view:top"]').length,
      1,
      'view:top is present before a host disables it',
    );
    cleanup();

    withCommandGates({ 'view:top': 'edit.model' }, () => {
      resetFeaturesForTest({ default: 'all', disable: ['edit.model'] });
      const container = render(<ViewTab />);
      openMenu(container.querySelector('[data-ribbon-content-id="view:presets-menu"]'), 'Views');
      assert.equal(
        document.querySelectorAll('[role="menu"] [data-command-id="view:top"]').length,
        0,
        'disabled camera preset must be omitted from Views menu',
      );
      assert.equal(
        document.querySelectorAll('[role="menu"] [data-command-id="view:front"]').length,
        1,
        'available camera presets remain selectable',
      );
    });

    cleanup();

    const disableAllPresets = Object.fromEntries(ALL_CAMERA_PRESET_IDS.map((id) => [id, 'edit.model'])) as Partial<Record<SurfaceCommandId, FeatureId>>;
    withCommandGates(disableAllPresets, () => {
      resetFeaturesForTest({ default: 'all', disable: ['edit.model'] });
      const container = render(<ViewTab />);
      assert.equal(
        container.querySelectorAll('[data-ribbon-content-id="view:presets-menu"]').length,
        0,
        'Views trigger hides when zero camera presets remain available',
      );
    });
  });

  it('HomeTab Walk split menu and ViewTab Site group hide cleanly when their features are disabled', () => {
    const homeBaseline = render(<HomeTab />);
    assert.equal(homeBaseline.querySelectorAll('[data-command-id="tool:walk"]').length, 1);
    assert.equal(homeBaseline.querySelectorAll('[data-ribbon-content-id="tool:walk-menu"]').length, 1);
    cleanup();

    resetFeaturesForTest({ default: 'all', disable: ['tools.walk'] });
    const home = render(<HomeTab />);
    assert.equal(home.querySelectorAll('[data-command-id="tool:walk"]').length, 0);
    assert.equal(home.querySelectorAll('[data-ribbon-content-id="tool:walk-menu"]').length, 0);
    cleanup();

    resetFeaturesForTest();
    const viewBaseline = render(<ViewTab />);
    assert.equal(viewBaseline.querySelectorAll('[role="group"][aria-label="Site"]').length, 1);
    cleanup();

    resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] });
    const view = render(<ViewTab />);
    assert.equal(view.querySelectorAll('[data-command-id="view:site-context"]').length, 0);
    assert.equal(view.querySelectorAll('[data-command-id="view:flood-check"]').length, 0);
    assert.equal(
      view.querySelectorAll('[data-command-id="view:site"]').length,
      1,
      'local Site workspace entry remains available for offline positioning when third-party features are off',
    );
    assert.equal(
      view.querySelectorAll('[role="group"][aria-label="Site"]').length,
      1,
      'Site group stays visible to host the local Site entry when third-party features are off',
    );
  });
});
