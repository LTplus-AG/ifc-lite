/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12572: the title block editor shows the auto Drawing Title the preview and
 * export print. With the editor open, changing the cut from a plan to a
 * section must re-title the field, not leave the plan's title on screen.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, render } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { createDefaultSheet } from '@/store/slices/sheetSlice';
import { restoreSheet } from '@/store/slices/sheetSlice.validation';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { TitleBlockEditor } from './TitleBlockEditor.js';

const initialPlane = useViewerStore.getState().sectionPlane;
const plane = (axis: 'down' | 'front', enabled: boolean) => ({ ...initialPlane, axis, position: 50, enabled });

afterEach(() => {
  cleanup();
  useViewerStore.setState({ activeSheet: null, sheetEnabled: false, drawing2DPlane: null, sectionPlane: plane('down', false), models: new Map(), anchorModelIdOverride: null });
});

it('re-titles an auto Drawing Title when the cut changes while the editor stays open', () => {
  const sheet = restoreSheet(createDefaultSheet());
  assert.ok(sheet);
  useViewerStore.setState({ activeSheet: sheet, sheetEnabled: true, drawing2DPlane: null, sectionPlane: plane('down', true) });
  render(<TitleBlockEditor open onOpenChange={() => {}} />);
  const title = () => document.body.querySelector<HTMLInputElement>('input[aria-label="Drawing Title"]')?.value;
  assert.equal(title(), 'Floor Plan');
  act(() => { useViewerStore.setState({ sectionPlane: plane('front', true) }); });
  assert.equal(title(), 'Section');
});

it('re-states an auto Project when the anchor model changes while the editor stays open', () => {
  const project = (name: string) => ({ spatialHierarchy: { project: { name } } });
  const first = { ...fixtureModel('a'), ifcDataStore: project('Project A') } as never;
  const second = { ...fixtureModel('b'), ifcDataStore: project('Project B') } as never;
  const sheet = restoreSheet(createDefaultSheet());
  assert.ok(sheet);
  useViewerStore.setState({
    ...fixtureModels(first, second), anchorModelIdOverride: 'a',
    activeSheet: sheet, sheetEnabled: true, drawing2DPlane: null, sectionPlane: plane('down', true),
  });
  render(<TitleBlockEditor open onOpenChange={() => {}} />);
  const projectField = () => document.body.querySelector<HTMLInputElement>('input[aria-label="Project"]')?.value;
  assert.equal(projectField(), 'Project A');
  act(() => { useViewerStore.setState({ anchorModelIdOverride: 'b' }); });
  assert.equal(projectField(), 'Project B');
});

it('updates an auto Date field across local midnight while the editor stays open', (t) => {
  const beforeMidnight = new Date(2026, 11, 6, 23, 59, 50);
  const afterMidnight = new Date(2026, 11, 7, 0, 0, 5);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: beforeMidnight.getTime() });
  const sheet = restoreSheet(createDefaultSheet());
  assert.ok(sheet);
  useViewerStore.setState({ activeSheet: sheet, sheetEnabled: true, drawing2DPlane: null, sectionPlane: plane('down', true) });
  render(<TitleBlockEditor open onOpenChange={() => {}} />);
  const dateField = () => document.body.querySelector<HTMLInputElement>('input[aria-label="Date"]')?.value;
  assert.equal(dateField(), beforeMidnight.toLocaleDateString());
  act(() => { t.mock.timers.tick(15_000); });
  assert.equal(dateField(), afterMidnight.toLocaleDateString());
});
