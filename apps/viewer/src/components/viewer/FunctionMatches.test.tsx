/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render } from '@/test/render.js';
import { FunctionMatches } from './FunctionMatches';

afterEach(cleanup);
const shown = (query: string, loose: boolean) => render(<FunctionMatches query={query} loose={loose}>{summary => summary}</FunctionMatches>).textContent;

it('names the functions behind what was typed in the search box', () => {
  assert.match(shown('cut', true) ?? '', /^Functions: .*Section/);
  assert.match(shown('screenshot', true) ?? '', /^Functions: Screenshot/);
});

it('guesses nothing for the name of a part', () => {
  assert.equal(shown('Wand-Int-ERDG-1', false), 'Functions: “Wand-Int-ERDG-1”');
  assert.equal(shown('secton', true), 'Functions: “secton”', 'a typo is left to the command search itself');
});
