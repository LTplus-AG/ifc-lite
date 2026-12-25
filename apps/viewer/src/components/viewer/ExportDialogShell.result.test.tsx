/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, click, render, waitFor } from '@/test/render';
import { ExportDialogShell } from './ExportDialogShell';

afterEach(() => { cleanup(); mock.restoreAll(); });

it('scrolls the result into view together with its warnings and details (panel audit for #14517)', async () => {
  const revealed: string[] = [];
  mock.method(Element.prototype, 'scrollIntoView', function (this: Element) { revealed.push(this.textContent ?? ''); });
  render(
    <ExportDialogShell open icon={null} title="Test export" description="Test" cancelLabel="Cancel" exportLabel="Export"
      exportingLabel="Exporting" resultDetails={<a href="#asset">Open the asset</a>}
      onExport={async () => ({ success: true, message: 'Saved.', warnings: ['One wall was skipped.'] })}>
      <div>Options</div>
    </ExportDialogShell>,
  );
  const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'Export');
  assert.ok(button);
  click(button);
  await waitFor(() => revealed.length > 0, 'the result is revealed');
  for (const part of ['Saved.', 'One wall was skipped.', 'Open the asset']) assert.ok(revealed[0].includes(part), part);
});
