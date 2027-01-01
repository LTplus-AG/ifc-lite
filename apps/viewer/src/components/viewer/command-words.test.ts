/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { commandWordsEn } from '@/i18n/catalogues/command-words.en';
import { EXPORT_SURFACE_COMMANDS } from './commandPaletteExports';
import { searchCommands } from './commandPaletteSearch';
import { SURFACE_COMMANDS, commandRowFromDefinition } from './surface-command-registry';

const LISTED = [...SURFACE_COMMANDS, ...EXPORT_SURFACE_COMMANDS].filter((command) => command.surfaces.some((surface) => surface === 'palette'));

/** The first ids the command search lists for what somebody typed. */
function found(query: string): string[] {
  const rows = LISTED.map((command) => commandRowFromDefinition(command, { surface: 'palette' }));
  return searchCommands(rows, query, [], (row) => (row.labelKey ? resolve(row.labelKey) : row.label)).slice(0, 3).map((row) => row.id);
}

afterEach(() => setLocale('en'));

describe('words people type for a command', () => {
  it('belong to a command the search can list', () => {
    const ids = new Set<string>(LISTED.map((command) => command.id));
    assert.deepEqual(Object.keys(commandWordsEn).map((key) => key.slice('commandPalette.words.'.length)).filter((id) => !ids.has(id)), []);
  });

  it('find what people asked for although it existed (#4771, #12224, #15209, #15849)', () => {
    assert.equal(found('background')[0], 'view:lighting');
    assert.equal(found('first person')[0], 'tool:walk');
    assert.ok(found('dxf').includes('panel:drawing'));
    assert.ok(found('classification').includes('elements:groups'));
  });

  it('count word by word, and the rare word more than "save" or "model"', () => {
    assert.equal(found('save it as a pdf')[0], 'export:pdf');
    assert.ok(found('cut through my model').includes('tool:section'));
  });

  it('follow the language, its compounds and its inflections', async () => {
    registerLocale('de', (await import('@/i18n/locales/de')).default);
    setLocale('de');
    assert.equal(found('Hintergrund')[0], 'view:lighting');
    assert.ok(found('Grundfläche').includes('measure-panel:quantities'));
    assert.equal(found('wande')[0], 'tool:wall');
    assert.ok(found('Kollisionen finden').includes('panel:clash'));
  });

  it('answer nothing to a word no command knows', () => {
    assert.deepEqual(found('xqzvw'), []);
  });
});
