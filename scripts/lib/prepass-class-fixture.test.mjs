/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The fixture side of the #2088 prepass class boundary cases, checked without
// a built wasm package. The boundary cases themselves run under
// `pnpm test:wasm-contract`.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLASS_BYTES,
  CLASS_CODE_MASK,
  CLASS_FLAG_GEOMETRY_JOB,
  CLASS_FLAG_TYPE_CANDIDATE,
  EXPECTED_CLASS,
  HOST_CONSUMED_CODES,
  flagNamedCodes,
  keywordIn,
} from './prepass-class-fixture.mjs';

/** `[start, length]` of every `#id=KEYWORD(...);` record line in `bytes`. */
function recordSpans(bytes) {
  // String indices equal byte offsets only while the fixture is ASCII.
  assert.ok(bytes.every((b) => b < 0x80), 'the STEP fixture must stay ASCII');
  const text = new TextDecoder().decode(bytes);
  const spans = [];
  for (const m of text.matchAll(/^#\d+=[^\n]*;$/gm)) spans.push([m.index, m[0].length]);
  return spans;
}

describe('prepass class fixture (#2088)', () => {
  it('flagNamedCodes flags named codes and leaves pure-flag bytes alone', () => {
    const both = CLASS_FLAG_GEOMETRY_JOB | CLASS_FLAG_TYPE_CANDIDATE;
    const input = Uint8Array.from([0, CLASS_FLAG_TYPE_CANDIDATE, CLASS_FLAG_GEOMETRY_JOB, 4, 13]);
    assert.deepEqual(
      [...flagNamedCodes(input)],
      // An unflagged 0x40 type candidate must stay a type candidate: ORing 0x80
      // onto it would turn it into a geometry job.
      [0, CLASS_FLAG_TYPE_CANDIDATE, CLASS_FLAG_GEOMETRY_JOB, 4 | both, 13 | both],
    );
  });

  it('every keyword in EXPECTED_CLASS has a record in the class fixture', () => {
    const keywords = new Set(recordSpans(CLASS_BYTES).map(([s, l]) => keywordIn(s, l)));
    const missing = Object.keys(EXPECTED_CLASS).filter((k) => !keywords.has(k));
    assert.deepEqual(missing, []);
  });

  it('every host-consumed code is expected on some fixture record', () => {
    // Otherwise the host span-list check for that code would compare two empty lists.
    const named = new Set(Object.values(EXPECTED_CLASS).map((c) => c & CLASS_CODE_MASK));
    assert.deepEqual(HOST_CONSUMED_CODES.filter((c) => !named.has(c)), []);
  });
});
