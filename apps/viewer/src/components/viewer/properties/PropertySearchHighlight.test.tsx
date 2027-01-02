/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render } from '@/test/render.js';
import { PropertySearchHighlight } from './PropertySearchHighlight.js';

afterEach(cleanup);

it('a property name may wrap between its words and stays the same text', () => {
  const host = render(<PropertySearchHighlight name text="ThermalTransmittance_UValue.Max" />);
  assert.equal(host.innerHTML, 'Thermal<wbr>Transmittance_<wbr>UValue.<wbr>Max');
  assert.equal(host.textContent, 'ThermalTransmittance_UValue.Max');
});

it('a name still wraps between its words where a match begins, ends or runs on', () => {
  const host = (query: string) => render(<PropertySearchHighlight name text="GrossAreaPlanned" query={query} />);
  const plain = (query: string) => host(query).innerHTML.replace(/<\/?mark[^>]*>/g, '');
  for (const query of ['planned', 'area', 'grossa', 'ossareap']) assert.equal(plain(query), 'Gross<wbr>Area<wbr>Planned', query);
  assert.equal(host('planned').querySelector('mark')?.textContent, 'Planned');
});

it('a zero-width space of the name itself is kept', () => {
  assert.equal(render(<PropertySearchHighlight name text={'Fire\u200bRating'} />).textContent, 'Fire\u200bRating');
});

it('a value is shown as it is', () => {
  assert.equal(render(<PropertySearchHighlight text="FireRated_EI60" />).innerHTML, 'FireRated_EI60');
});
