/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { extractAttr, extractBimSnippet } from './reader-markup.js';
import { writeBimSnippet } from './writer-markup-elements.js';

it('round-trips XML entities in BIM snippet types exactly once', () => {
  const snippet = {
    snippetType: 'A&B "detail" <x> &amp;',
    isExternal: true,
    reference: 'detail.ifc',
    referenceSchema: 'https://example.org/schema',
  };
  for (const version of ['2.1', '3.0'] as const) {
    expect(extractBimSnippet(writeBimSnippet(snippet, version))).toEqual(snippet);
  }
});

it('decodes numeric references in topic attributes and preserves absent or empty values', () => {
  const attrs = ' TopicType="A&#38;B" TopicStatus=""';
  expect(extractAttr(attrs, 'TopicType')).toBe('A&B');
  expect(extractAttr(attrs, 'TopicStatus')).toBe('');
  expect(extractAttr(attrs, 'Guid')).toBe(undefined);
});
