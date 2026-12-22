/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The audit filter tells assistive tech which severity is showing (#13381). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { IDSAuditReport } from '@ifc-lite/ids';
import { cleanup, click, render } from '@/test/render.js';
import { IDSAuditSummary } from './IDSAuditSummary.js';

afterEach(cleanup);

const report = {
  status: 'error',
  issues: [
    { severity: 'error', code: 'E_TEST', message: 'broken facet', path: '' },
    { severity: 'warning', code: 'W_TEST', message: 'odd facet', path: '' },
  ],
} as unknown as IDSAuditReport;

it('marks the severity filter in use as pressed, and only that one', () => {
  const ui = render(<IDSAuditSummary report={report} />);
  click(ui.querySelector('button[aria-expanded="false"]')!);
  const tabs = () => [...ui.querySelectorAll('button[aria-pressed]')];
  const pressed = () => tabs().map((tab) => tab.getAttribute('aria-pressed'));
  assert.deepEqual(pressed(), ['true', 'false', 'false']);
  click(tabs()[2]!);
  assert.deepEqual(pressed(), ['false', 'false', 'true']);
  assert.match(ui.textContent!, /odd facet/);
  assert.doesNotMatch(ui.textContent!, /broken facet/);
});
