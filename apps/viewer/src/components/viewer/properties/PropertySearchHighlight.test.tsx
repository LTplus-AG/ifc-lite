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

it('a name still wraps between its words around a match', () => {
  const host = render(<PropertySearchHighlight name text="GrossAreaPlanned" query="planned" />);
  assert.equal(host.querySelector('mark')?.textContent, 'Planned');
  assert.match(host.innerHTML, /^Gross<wbr>Area<mark/);
});

it('a value is shown as it is', () => {
  assert.equal(render(<PropertySearchHighlight text="FireRated_EI60" />).innerHTML, 'FireRated_EI60');
});
