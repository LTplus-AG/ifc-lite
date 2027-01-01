/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { getPanelDef, WORKSPACE_PANELS } from '@/lib/panels/registry';
import { commandIcon, panelIcon } from './house-icons';
import { SURFACE_COMMANDS, surfaceCommand } from './surface-command-registry';

it('gives every panel a symbol, and the command that opens it the same one', () => {
  for (const panel of WORKSPACE_PANELS) assert.ok(panelIcon(panel.id), panel.id);
  const house = WORKSPACE_PANELS.filter(({ id }) => panelIcon(id) !== getPanelDef(id)?.Icon);
  assert.ok(house.length > 25, 'most panels have a house symbol');
  const opening = SURFACE_COMMANDS.filter((command) => command.id.startsWith('panel:') && command.panelId);
  assert.ok(opening.length > 20);
  for (const command of opening) {
    if (command.id === 'panel:parametric' || panelIcon(command.panelId!) === getPanelDef(command.panelId!)?.Icon) continue;
    assert.equal(commandIcon(command), panelIcon(command.panelId!), command.id);
  }
});

it('shows Section and Measure with the symbol of their ribbon button everywhere', () => {
  assert.notEqual(commandIcon(surfaceCommand('tool:section', 'palette')), surfaceCommand('tool:section', 'palette').icon);
  assert.equal(commandIcon(surfaceCommand('tool:measure', 'palette')), panelIcon('measurements'));
});

/** Rows of a ribbon menu, where a small lined symbol is enough, and two whose registry entry already is a house symbol. */
const KEEPS_ITS_OWN = /^(learn:|vis:opacity-\d|vis:structural|view:spacemouse$|tool:walkFromPoint$|model:derive-structural$|view:render$|view:centreline$)/;

it('gives every button of the ribbon a house symbol, never the thicker one of its registry entry', () => {
  const buttons = SURFACE_COMMANDS.filter(({ id, surfaces }) => surfaces.includes('ribbon') && !KEEPS_ITS_OWN.test(id));
  assert.ok(buttons.length > 40);
  assert.deepEqual(buttons.filter((command) => commandIcon(command) === command.icon).map(({ id }) => id), []);
});
