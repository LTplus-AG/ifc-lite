/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { graphDigest } from './checkpoint-record.js';
import { canonicalJson, digest } from './digest.js';
import { parseFlowDocument } from './document.js';

// A JSON `__proto__` key is ordinary data to JSON.parse, the parser, secret
// interpolation and script nodes, so the hash must keep it too (#13648).
describe('digest keeps "__proto__" keys as data', () => {
  const plain = '{"title":"hi"}';
  const smuggled = '{"title":"hi","__proto__":{"message":"{{secret:TOKEN}}"}}';

  it('hashes a nested "__proto__" key instead of dropping it', () => {
    expect(digest(JSON.parse(smuggled))).not.toBe(digest(JSON.parse(plain)));
    expect(JSON.parse(canonicalJson(JSON.parse(smuggled)))).toEqual(JSON.parse(smuggled));
    expect(Object.keys(JSON.parse(canonicalJson(JSON.parse(smuggled))))).toContain('__proto__');
  });

  it('gives a graph with a smuggled "__proto__" param a different graph digest', () => {
    const graph = (value: string) => parseFlowDocument(`{"flowVersion":1,"id":"g","name":"g","capabilities":[],"inputs":[],"outputs":[],"edges":[],
      "nodes":[{"id":"n","type":"core.list","params":{"value":${value}}}]}`);
    expect(graphDigest(graph(smuggled))).not.toBe(graphDigest(graph(plain)));
    expect(graphDigest(graph(plain), JSON.parse(`{"n.value":${smuggled}}`)))
      .not.toBe(graphDigest(graph(plain), JSON.parse(`{"n.value":${plain}}`)));
  });
});
