/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SparqlResults } from '@ifc-lite/semantic';
import { cleanup, click, renderCommits } from '@/test/render.js';
import { SemanticResults } from './SemanticResults.js';

afterEach(cleanup);

const results = (count: number): SparqlResults =>
  ({ columns: ['label'], rows: Array.from({ length: count }, (_, i) => ({ label: { type: 'literal', value: `row ${i + 1}` } })) });

// #12305: a new query result starts on its first page in the same commit,
// instead of committing once on the previous result's page.
it('#12305 new results show their first page on the first commit', () => {
  const pageLabel = (container: HTMLElement) => container.querySelector('section > div:nth-of-type(2) span')?.textContent;
  const view = (rows: SparqlResults) => <SemanticResults results={rows} mapping={{}} revisions={new Map()} onError={() => {}} />;
  const ui = renderCommits(view(results(120)), pageLabel);
  const next = [...ui.container.querySelectorAll('button')].find((button) => button.textContent === 'Next rows');
  assert.ok(next);
  click(next);
  assert.equal(pageLabel(ui.container), 'Rows 51–100 of 120');
  assert.deepEqual(ui.rerender(view(results(120))), ['Rows 1–50 of 120']);
});
