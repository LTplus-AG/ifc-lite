/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { takeStylesIn } from './plugin.ts';

const page = '<head>\n  <link rel="stylesheet" crossorigin href="/assets/index-1.css">\n</head>';
const files = (styles: string) => (name: string) => (name === 'assets/index-1.css' ? styles : undefined);

test('the styles are in the page, and its link is there for Vite\'s loader but fetches nothing', () => {
  const html = takeStylesIn(page, files('p::before { content: "$& $1" }\n'));
  assert.ok(html.includes('<style>p::before { content: "$& $1" }</style>'), 'word for word');
  assert.ok(html.includes('<link rel="stylesheet" crossorigin disabled href="/assets/index-1.css">'));
  assert.equal(html.match(/rel="stylesheet"/g)?.length, 1);
});

test('the build stops if there are no styles to take in, or if they would break the page', () => {
  assert.throws(() => takeStylesIn('<head></head>', files('p {}')), /no stylesheet/);
  assert.throws(() => takeStylesIn(page, () => undefined), /no stylesheet/);
  assert.throws(() => takeStylesIn(page, files('a { content: "</style>" }')), /would end/);
});
