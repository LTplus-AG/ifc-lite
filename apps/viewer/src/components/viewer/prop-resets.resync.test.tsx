/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Local state that follows or resets on a prop or store change. #12305: the
 * copy or reset ran in an effect, so each change committed once with the old
 * state first. Each test asserts the first commit after the change.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, press, renderCommits } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { ComboInput } from '@/components/ui/combo-input';
import { StoreyInlineField } from './model/storeys/StoreyInlineField.js';
import { ReviewDecision } from './review/ReviewDecision.js';
import { usePersistentDisclosure } from './properties/usePersistentDisclosure.js';
import { PlacementPanel } from './placement/PlacementPanel.js';

const originalState = useViewerStore.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
  localStorage.clear();
});

const ignore = () => {};
const inputValue = (container: HTMLElement) => container.querySelector('input')?.value;

it('#12305 StoreyInlineField shows a new stored value on its first commit', () => {
  const field = (value: string) => <StoreyInlineField value={value} label="Elevation" onCommit={() => true} />;
  const ui = renderCommits(field('3.00'), inputValue);
  assert.deepEqual(ui.rerender(field('4.50')), ['4.50']);
});

it('#12305 ReviewDecision shows a new stored comment on its first commit', () => {
  const decision = (comment: string) => ({ cardKey: 'card-1', status: 'accepted' as const, comment, updatedAt: '2026-01-01T00:00:00.000Z' });
  const ui = renderCommits(<ReviewDecision cardKey="card-1" decision={decision('Keep it')} />,
    (container) => container.querySelector('textarea')?.value);
  assert.deepEqual(ui.rerender(<ReviewDecision cardKey="card-1" decision={decision('Move it')} />), ['Move it']);
});

it('#12305 ComboInput highlights the first option on the first commit after the options change', () => {
  const combo = (options: string[]) => <ComboInput value="" onChange={ignore} options={options} aria-label="Material" />;
  const highlighted = () => [...document.querySelectorAll('[role="option"]')].findIndex((option) => option.getAttribute('aria-selected') === 'true');
  const ui = renderCommits(combo(['Brick', 'Concrete', 'Steel']), highlighted);
  const input = ui.container.querySelector('input')!;
  click(input);
  press(input, 'ArrowDown');
  assert.equal(highlighted(), 1);
  assert.deepEqual(ui.rerender(combo(['Glass', 'Timber'])), [0]);
});

it('#12305 usePersistentDisclosure shows another section\'s saved state on its first commit', () => {
  localStorage.setItem('ifc-lite:properties:section:quantities', 'closed');
  function Section({ id }: { id: string }) {
    const [open] = usePersistentDisclosure(id);
    return <span>{open ? 'open' : 'closed'}</span>;
  }
  const ui = renderCommits(<Section id="attributes" />, (container) => container.textContent);
  assert.deepEqual(ui.rerender(<Section id="quantities" />), ['closed']);
});

it('#12305 PlacementPanel switches to the Local tab on the first commit after reposition opens', () => {
  useViewerStore.setState({ ...fixtureModels(fixtureModel('ifc')), modelPlacement: emptyPlacementState(), repositionOpen: false, cesiumPlacementEditMode: false });
  const activeTab = (container: HTMLElement) => container.querySelector('[role="tab"][data-state="active"]')?.textContent;
  const ui = renderCommits(<PlacementPanel />, activeTab);
  act(() => useViewerStore.setState({ cesiumPlacementEditMode: true }));
  assert.equal(activeTab(ui.container), 'Georeference');
  assert.equal(ui.during(() => useViewerStore.getState().openReposition(['ifc']))[0], 'Local');
});

it('#12305 PlacementPanel opens on Georeference when both workflows are already active', () => {
  useViewerStore.setState({ ...fixtureModels(fixtureModel('ifc')), modelPlacement: emptyPlacementState(), repositionOpen: true, cesiumPlacementEditMode: true });
  const commits: (string | null | undefined)[] = [];
  renderCommits(<PlacementPanel />, (container) => { const tab = container.querySelector('[role="tab"][data-state="active"]')?.textContent; commits.push(tab); return tab; });
  assert.equal(commits[0], 'Georeference');
});
