/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Extension icons: a manifest key resolves to its icon, loose spellings of a
 * key still resolve, and anything unknown, absent or retired (`sparkles`, the
 * old default the picker no longer offers) draws the default puzzle piece.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Puzzle, Wrench } from 'lucide-react';
import { ICON_CHOICES, resolveExtensionIcon } from './icon-registry';

describe('resolveExtensionIcon', () => {
  it('resolves a picker key, and its loose spellings', () => {
    for (const key of ['wrench', 'Wrench', 'icon-wrench', 'icon_wrench']) assert.equal(resolveExtensionIcon(key), Wrench, key);
  });

  it('draws the puzzle piece for an unknown, absent or retired key', () => {
    for (const key of ['sparkles', 'no-such-icon', '', undefined, null]) assert.equal(resolveExtensionIcon(key), Puzzle, String(key));
  });

  it('the picker offers the puzzle piece and no longer offers sparkles', () => {
    const keys = ICON_CHOICES.map((choice) => choice.key);
    assert.ok(keys.includes('puzzle'));
    assert.equal(keys.includes('sparkles'), false);
  });
});
