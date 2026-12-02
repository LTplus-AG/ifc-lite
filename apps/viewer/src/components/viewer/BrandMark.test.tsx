/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The inline mark draws exactly the package's mark (`@ifc-lite/brand`), and
 * the wordmark spells the name the one way the brand allows.
 */
import '@/test/setup-dom.js';
import { createRequire } from 'node:module';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanup, render } from '@/test/render';
import { BrandMark, BrandWordmark } from './BrandMark';
/** A file of @ifc-lite/brand, resolved through the package's exports. */
const brandFile = (path: string) => createRequire(import.meta.url).resolve(path);

afterEach(cleanup);

const PACKAGE_MARK = readFileSync(brandFile('@ifc-lite/brand/mark/mark.svg'), 'utf8');

function pathsOf(markup: string): { d: string; roof: boolean }[] {
  return [...markup.matchAll(/<path\b([^>]*)\/?>/g)].map(([, attrs]) => ({
    d: /\bd="([^"]+)"/.exec(attrs)?.[1] ?? '',
    roof: /\bclass="a"/.test(attrs) || /data-mark-roof/.test(attrs),
  }));
}

it('renders the package mark: the same panes and the same roof', () => {
  const ui = render(<BrandMark />);
  const svg = ui.querySelector('svg');
  assert.ok(svg);
  assert.equal(svg.getAttribute('viewBox'), /viewBox="([^"]+)"/.exec(PACKAGE_MARK)?.[1]);
  assert.deepEqual(pathsOf(svg.outerHTML), pathsOf(PACKAGE_MARK));
  assert.equal(svg.getAttribute('aria-hidden'), 'true', 'decorative: the name carries the meaning');
});

it('paints the roof, and only the roof, in the brand red', () => {
  const ui = render(<BrandMark />);
  const red = [...ui.querySelectorAll('path')].filter((p) => p.getAttribute('class')?.includes('text-brand-red'));
  assert.equal(red.length, 1);
  assert.equal(red[0].hasAttribute('data-mark-roof'), true);
});

it('spells the name IFClite, with no CSS uppercase', () => {
  const ui = render(<BrandWordmark />);
  const word = ui.querySelector('span');
  assert.equal(word?.textContent, 'IFClite');
  assert.equal(/\buppercase\b/.test(word?.className ?? ''), false);
});
