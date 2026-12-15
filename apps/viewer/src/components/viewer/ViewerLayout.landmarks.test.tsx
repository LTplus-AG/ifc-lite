/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13381 (axe baseline 8 -> 0): the shell has one banner, one main and one
 * contentinfo landmark, and an `<h1>` (the product name) inside `<main>`, so
 * `region`, `landmark-one-main` and `page-has-heading-one` stay fixed. With
 * the h1 in place, properties-pane titles are `<h2>` (`heading-order`). The
 * e2e axe run (`tests/e2e/viewer-smoke.axe-baseline.json`) records the same.
 */

import '@/test/setup-dom.js';
(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = '0.0.0-test';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render, waitFor } from '@/test/render.js';
import { renderViewerLayout } from '@/test/viewer-layout-harness.js';
import { useViewerStore } from '@/store';
import { formFactorState } from '@/test/form-factor-state';
import { EntityHeader } from './properties/EntityHeader';
import { ModelMetadataPanel } from './properties/ModelMetadataPanel';
import { parseFixtureModel } from './anonymized-export/anonymized-export-fixture.test-support';
import { fixtureModel } from '@/test/store-fixture';

afterEach(() => cleanup());

const follows = (a: Element, b: Element) => Boolean(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('ViewerLayout landmarks and heading order (#13381)', () => {
  beforeEach(() => {
    useViewerStore.setState({ models: new Map(), ...formFactorState(false), leftPanelCollapsed: true, rightPanelCollapsed: true });
  });


  it('renders one header, main and footer, with the product-name h1 inside main', () => {
    const root = renderViewerLayout();
    const [header, ...extraHeaders] = root.querySelectorAll('header');
    const [main, ...extraMains] = root.querySelectorAll('main');
    const [footer, ...extraFooters] = root.querySelectorAll('footer');
    assert.ok(header && main && footer, 'banner, main and contentinfo landmarks are all present');
    assert.equal(extraHeaders.length + extraMains.length + extraFooters.length, 0, 'one of each');
    assert.equal(header.parentElement, main.parentElement, 'banner and main are siblings');
    assert.equal(footer.parentElement, main.parentElement, 'contentinfo stays outside main');
    assert.ok(follows(main, header) && follows(footer, main), 'header, then main, then footer');

    const h1s = root.querySelectorAll('h1');
    assert.equal(h1s.length, 1, 'exactly one h1');
    assert.equal(h1s[0].parentElement, main, 'the h1 belongs to the main landmark');
    assert.equal(h1s[0].textContent, 'IFClite');
    assert.ok(h1s[0].classList.contains('sr-only'), 'the h1 is for assistive tech only');
  });

  it('keeps one banner and main around the phone shell and omits the desktop status bar', async (test) => {
    test.mock.getter(window, 'innerWidth', () => 390);
    test.mock.getter(window, 'innerHeight', () => 844);
    const root = renderViewerLayout();
    await waitFor(() => root.querySelector('[data-mobile-shell]') !== null, 'the phone shell renders');
    const [header, ...otherHeaders] = root.querySelectorAll('header');
    const [main, ...otherMains] = root.querySelectorAll('main');
    assert.ok(header && main);
    assert.equal(otherHeaders.length + otherMains.length, 0);
    assert.equal(header.parentElement, main.parentElement);
    assert.ok(follows(main, header));
    assert.ok(main.querySelector('[data-mobile-shell="bottom-bar"]'));
    assert.equal(root.querySelector('footer'), null);
    const [heading, ...otherHeadings] = root.querySelectorAll('h1');
    assert.equal(otherHeadings.length, 0);
    assert.equal(heading?.parentElement, main);
    assert.equal(heading?.textContent, 'IFClite');
  });

  it('titles the properties pane with an h2, the level under the shell h1', () => {
    const root = render(<EntityHeader name="Basic Wall" entityType="IfcWall" />);
    const title = root.querySelector('[title="Basic Wall"]');
    assert.equal(title?.tagName, 'H2');
  });
});

describe('Model metadata heading hierarchy (#13381)', () => {
  it('uses an h2 for an IFC model title', async () => {
    const model = { ...fixtureModel('sample.ifc'), fileSize: 1024, loadedAt: 0, ifcDataStore: await parseFixtureModel() };
    const root = render(<ModelMetadataPanel model={model} />);
    assert.equal(root.querySelector('h2[title="sample.ifc"]')?.textContent, 'sample.ifc');
  });

  it('uses an h2 for a capture title and h3s for its sections', () => {
    const model = {
      ...fixtureModel('sample.splat'), fileSize: 1024, loadedAt: 0,
      gaussianSplat: {
        handle: { id: 1, modelIndex: 1 }, format: 'splat', count: 3, shDegree: 0,
        sourceCenterBounds: { min: [0, 0, 0], max: [1, 1, 1] },
        placement: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        placementOrigin: 'source', calibration: 'uncalibrated',
      },
    } satisfies Parameters<typeof ModelMetadataPanel>[0]['model'];
    const root = render(<ModelMetadataPanel model={model} />);
    assert.deepEqual([...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((heading) => heading.tagName), ['H2', 'H3', 'H3']);
    assert.equal(root.querySelector('h2')?.textContent, 'sample.splat');
  });
});
