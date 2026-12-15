/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13381 (axe baseline 7 -> 0): the shell has one banner, one main and one
 * contentinfo landmark, and an `<h1>` (the product name) inside `<main>`, so
 * `region`, `landmark-one-main` and `page-has-heading-one` stay fixed. With
 * the h1 in place, properties-pane titles are `<h2>` (`heading-order`). The
 * e2e axe run (`tests/e2e/viewer-smoke.axe-baseline.json`) records the same.
 */

import '@/test/setup-dom.js';
(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = '0.0.0-test';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render } from '@/test/render.js';
import { renderViewerLayout } from '@/test/viewer-layout-harness.js';
import { useViewerStore } from '@/store';
import { formFactorState } from '@/test/form-factor-state';
import { EntityHeader } from './properties/EntityHeader';

const follows = (a: Element, b: Element) => Boolean(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('ViewerLayout landmarks and heading order (#13381)', () => {
  beforeEach(() => {
    useViewerStore.setState({ models: new Map(), ...formFactorState(false), leftPanelCollapsed: true, rightPanelCollapsed: true });
  });

  afterEach(() => cleanup());

  it('renders one header, main and footer, with the product-name h1 inside main', () => {
    const root = renderViewerLayout();
    const [header, ...extraHeaders] = root.querySelectorAll('header');
    const [main, ...extraMains] = root.querySelectorAll('main');
    const [footer, ...extraFooters] = root.querySelectorAll('footer');
    assert.ok(header && main && footer, 'banner, main and contentinfo landmarks are all present');
    assert.equal(extraHeaders.length + extraMains.length + extraFooters.length, 0, 'one of each');
    assert.ok(follows(main, header) && follows(footer, main), 'header, then main, then footer');

    const h1s = root.querySelectorAll('h1');
    assert.equal(h1s.length, 1, 'exactly one h1');
    assert.equal(h1s[0].parentElement, main, 'the h1 belongs to the main landmark');
    assert.equal(h1s[0].textContent, 'IFClite');
    assert.ok(h1s[0].classList.contains('sr-only'), 'the h1 is for assistive tech only');
  });

  it('titles the properties pane with an h2, the level under the shell h1', () => {
    const root = render(<EntityHeader name="Basic Wall" entityType="IfcWall" />);
    const title = root.querySelector('[title="Basic Wall"]');
    assert.equal(title?.tagName, 'H2');
  });
});
