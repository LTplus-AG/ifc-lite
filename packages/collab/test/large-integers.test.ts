/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { createCollabDoc } from '../src/doc/schema.js';
import { seedFromIfcx } from '../src/snapshot/from-ifcx.js';
import { serializeIfcx, snapshotToIfcx } from '../src/snapshot/to-ifcx.js';

const BIG = '1234567890123456789';

describe('integers beyond 2^53 in a room (#14585)', () => {
  it('keeps every digit from the seeded file to the saved one', () => {
    const doc = createCollabDoc();
    seedFromIfcx(doc, `{"header":{"id":"x","ifcxVersion":"ifcx_alpha","dataVersion":"1","author":"","timestamp":""},"imports":[],"schemas":{},"data":[
      {"path":"w","attributes":{"bsi::ifc::class":{"code":"IfcWall"},"bsi::ifc::prop::Tag":${BIG},
      "bsi::ifc::v5a::Pset_A::Code":{"type":"IfcInteger","value":${BIG}}}}]}`);
    const text = serializeIfcx(snapshotToIfcx(doc), false);
    expect(text).toContain(`"bsi::ifc::prop::Tag":${BIG}`);
    expect(text).toContain(`"value":"${BIG}"`);
  });
});
