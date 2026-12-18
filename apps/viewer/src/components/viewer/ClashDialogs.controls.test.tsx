/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { useState } from 'react';
import { summarizeClashes, type Clash, type ClashSeverity } from '@ifc-lite/clash';
import { cleanup, click, render, settle, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { ClashBcfExportDialog } from './ClashBcfExportDialog.js';
import { ClashRuleDraftEditor, type ClashRuleDraft } from './ClashRuleDraftEditor.js';
import { ClashSettingsDialog } from './ClashSettingsDialog.js';

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
});

const clash = (id: string, severity: ClashSeverity): Clash => ({
  id, rule: id, status: 'hard', distance: -0.05, severity,
  point: [0, 0, 0], bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  a: { key: `${id}-a`, ref: 1, model: 'm', tag: 'IfcWall', name: 'Wall' },
  b: { key: `${id}-b`, ref: 2, model: 'm', tag: 'IfcColumn' },
});

it('says which severities the BCF export includes and drops the ones switched off (#13381)', async () => {
  const clashes = [clash('one', 'critical'), clash('two', 'minor')];
  useViewerStore.setState({ clashResult: { clashes, summary: summarizeClashes(clashes) } as typeof initial.clashResult });
  const ids = new Set(clashes.map((entry) => entry.id));
  render(<ClashBcfExportDialog open onOpenChange={() => {}} scope="all" onScopeChange={() => {}} scopeIds={{ selected: ids, filtered: ids }} />);
  await settle();
  const dialog = document.querySelector('[role="dialog"]')!;
  const chip = (name: string) => [...dialog.querySelectorAll('button')].find((button) => button.textContent?.startsWith(name))!;
  const pressed = () => ['Critical', 'Major', 'Minor', 'Info'].map((name) => chip(name).getAttribute('aria-pressed'));
  assert.deepEqual(pressed(), ['true', 'true', 'true', 'true']);
  const before = [...dialog.querySelectorAll('.text-2xl')].map((node) => node.textContent);
  click(chip('Critical'));
  assert.deepEqual(pressed(), ['false', 'true', 'true', 'true']);
  assert.equal(before[0], '2');
  assert.equal(dialog.querySelector('.text-2xl')?.textContent, '1');
});

it('names the rule editor close action and keeps typed edits apart (#13381)', () => {
  let cancelled = 0;
  let saved: ClashRuleDraft | undefined;
  function Editor() {
    const [draft, setDraft] = useState<ClashRuleDraft>({ id: null, name: '', selectorA: '', selectorB: '', severity: 'major' });
    saved = draft;
    return <form onSubmit={() => assert.fail('an editor action submitted the form')}>
      <ClashRuleDraftEditor draft={draft} severities={['major']} severityLabel={String} matchCount={() => 3} hasModel
        onChange={(update) => setDraft(update)} onCancel={() => { cancelled++; }} onSave={() => {}} canSave={false} />
    </form>;
  }
  const ui = render(<Editor />);
  const [name, a, b] = ui.querySelectorAll<HTMLInputElement>('input');
  type(name, 'Pipes');
  type(a, 'IfcPipeSegment');
  type(b, 'IfcWall');
  assert.deepEqual([saved?.name, saved?.selectorA, saved?.selectorB], ['Pipes', 'IfcPipeSegment', 'IfcWall']);
  const close = ui.querySelector<HTMLButtonElement>('button[aria-label="Cancel"]');
  assert.ok(close, 'the close icon has a name');
  click(close);
  assert.equal(cancelled, 1);
});

it('commits a detection tolerance from the settings dialog (#13381)', async () => {
  render(<ClashSettingsDialog open onOpenChange={() => {}} />);
  await settle();
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="number"]')!;
  type(field, '0.25');
  assert.equal(useViewerStore.getState().clashTolerance, 0.25);
});
