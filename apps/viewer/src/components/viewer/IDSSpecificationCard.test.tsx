/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, click, render } from '@/test/render.js';
import { SpecificationCard } from './IDSSpecificationCard.js';

installLayout();
afterEach(cleanup);

it('shows an unreadable rule separately from zero matches and selects its element (#15686)', () => {
  const picked: string[] = [];
  const result = {
    specification: { id: 's', name: 'Widths' }, status: 'fail' as const, applicableCount: 0,
    failedCount: 0, passedCount: 0, passRate: 0, entityResults: [], error: 'Incomplete check',
    notEvaluated: [{ expressId: 41, reason: 'Missing #999' }, { expressId: null, reason: 'Missing units' }],
  };
  const ui = render(<SpecificationCard result={result} isIDS modelId="door-model" isActive={false}
    onSelect={() => undefined} onIsolateSet={() => undefined} filterMode="all"
    onEntityClick={(model, id) => picked.push(`${model}:${id}`)} />);
  assert.match(ui.textContent ?? '', /Could not be checked/);
  assert.doesNotMatch(ui.textContent ?? '', /Not checked/);
  click(ui.querySelector('button')!);
  assert.match(ui.textContent ?? '', /Missing units/);
  const row = [...ui.querySelectorAll('button')].find(b => b.textContent?.includes('#41'));
  assert.ok(row);
  assert.match(row.textContent ?? '', /Missing #999/);
  click(row);
  assert.deepEqual(picked, ['door-model:41']);
});

it('shows Could not be checked for non-IDS rule-set specifications too', () => {
  const result = {
    specification: { id: 'r', name: 'Doors named' }, status: 'fail' as const, applicableCount: 1,
    failedCount: 0, passedCount: 1, passRate: 0, entityResults: [],
    error: 'Specification could not be checked. Record #11 is too wide to build',
    notEvaluated: [{ expressId: 11, reason: 'Record #11 is too wide to build' }],
  };
  const ui = render(<SpecificationCard result={result} isIDS={false} modelId="m" isActive={false}
    onSelect={() => undefined} onIsolateSet={() => undefined} filterMode="all"
    onEntityClick={() => undefined} />);
  assert.match(ui.textContent ?? '', /Could not be checked/);
  assert.match(ui.textContent ?? '', /Record #11 is too wide to build/);
});
