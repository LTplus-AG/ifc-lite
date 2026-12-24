/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { decodeSchemaRegistry } from './generated/schema-registry-decoder.js';
import { decodeSchemaRegistry as decodeIfc2x3 } from './generated/ifc2x3/schema-registry-decoder.js';
import { decodeSchemaRegistry as decodeIfc4x3 } from './generated/ifc4x3/schema-registry-decoder.js';

it('the three schema registries share one decoder, so a bundle such as the parser worker carries it once', () => {
  expect(decodeIfc2x3).toBe(decodeSchemaRegistry);
  expect(decodeIfc4x3).toBe(decodeSchemaRegistry);
});
