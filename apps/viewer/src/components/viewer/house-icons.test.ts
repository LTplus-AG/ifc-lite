/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

// The test runner replaces every house icon by one stub, so two panels are compared in the source.
it('does not use one symbol for two panels', () => {
  const source = readFileSync(new URL('./house-icons.ts', import.meta.url), 'utf8');
  const table = source.slice(source.indexOf('PANEL_ICONS'), source.indexOf('};'));
  const icons = [...table.matchAll(/\w+: (\w+),/g)].map((match) => match[1]);
  assert.ok(icons.length > 25);
  assert.equal(new Set(icons).size, icons.length);
});

it('shows Section and Measure with the symbol of their ribbon button everywhere', () => {
  assert.notEqual(commandIcon(surfaceCommand('tool:section', 'palette')), surfaceCommand('tool:section', 'palette').icon);
  assert.equal(commandIcon(surfaceCommand('tool:measure', 'palette')), panelIcon('measurements'));
});
