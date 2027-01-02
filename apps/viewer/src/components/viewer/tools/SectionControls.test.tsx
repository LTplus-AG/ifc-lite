/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import { cleanup, click, press, render, settle, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { HudPopover } from '../../viewport-ui/hud';
import { SectionActivePlaneRow } from './SectionActivePlaneRow';
import { SectionAddMenu, SectionEmptyAdd } from './SectionAddMenu';
import { SectionCapControls } from './SectionCapControls';
import { SectionPlaneChips } from './SectionPlaneChips';
import { SectionStepMenu } from './SectionStepMenu';
import { SectionZoomMenu } from './SectionZoomMenu';
import { useSectionStep } from './sectionStep';

const initial = useViewerStore.getState();
const initialStep = useSectionStep.getState();
const plane = { ...initial.sectionPlane, enabled: true, name: 'Floor', showCap: true };
afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
  useSectionStep.setState(initialStep, true);
  window.localStorage.removeItem('ifc-lite:section-step');
});

function enter(input: HTMLInputElement, keyCode: number) {
  const event = new window.KeyboardEvent('keydown', { key: 'Enter', keyCode, bubbles: true, cancelable: true });
  act(() => { input.dispatchEvent(event); });
  return event.defaultPrevented;
}

it('moves between section tabs and waits for a committed name before renaming (#13381)', () => {
  initial.installSectionPlanes([plane, { ...plane, name: 'Roof' }], 0);
  const ui = render(<SectionPlaneChips />);
  const current = () => ui.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
  press(current(), 'ArrowRight');
  assert.equal(current().textContent, 'Roof');
  assert.equal(document.activeElement, current());
  press(current(), 'F2');
  const name = ui.querySelector('input')!;
  type(name, 'Attic');
  assert.equal(enter(name, 229), false);
  assert.equal(useViewerStore.getState().sectionPlane.name, 'Roof');
  assert.ok(enter(name, 13));
  assert.equal(current().textContent, 'Attic');
  press(current(), 'F2');
  const edit = ui.querySelector('input')!;
  type(edit, 'Discard');
  press(edit, 'Escape');
  assert.equal(current().textContent, 'Attic');
});

it('keeps the selected step until custom millimetres are committed (#13381)', () => {
  const ui = render(<SectionStepMenu />);
  click(ui.querySelector('button')!);
  const menu = document.querySelector('[data-testid="section-step-menu"]')!;
  const preset = menu.querySelector('button')!;
  click(preset);
  assert.equal(preset.getAttribute('aria-pressed'), 'true');
  const custom = menu.querySelector('input')!;
  type(custom, '125');
  assert.equal(enter(custom, 229), false);
  assert.equal(useSectionStep.getState().stepM, 0.01);
  assert.ok(enter(custom, 13));
  assert.equal(useSectionStep.getState().stepM, 0.125);
  assert.equal(custom.value, '');
});

it('switches zoom targets and units, rejects invalid margins and waits for Enter (#13381)', async () => {
  useViewerStore.setState({ sectionZoom: { target: 'selection', margin: { kind: 'fraction', value: 0.1 } } });
  const ui = render(<SectionZoomMenu compact />);
  click(ui.querySelector('button')!);
  const menu = document.querySelector('[data-testid="section-zoom-menu"]')!;
  const [selection, cut, model] = menu.querySelectorAll<HTMLInputElement>('input[type="radio"]');
  assert.ok(selection.disabled && cut.checked);
  click(model);
  assert.equal(useViewerStore.getState().sectionZoom.target, 'model');
  const field = menu.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
  const [percent, metres, apply] = menu.querySelectorAll('button');
  type(field, '-1');
  assert.equal(field.getAttribute('aria-invalid'), 'true');
  assert.ok(apply.disabled);
  type(field, '2');
  click(metres);
  assert.equal(percent.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(useViewerStore.getState().sectionZoom.margin, { kind: 'metres', value: 2 });
  type(field, '3');
  assert.equal(enter(field, 229), false);
  assert.equal(useViewerStore.getState().sectionZoom.margin.value, 2);
  assert.ok(enter(field, 13));
  await settle();
  assert.equal(useViewerStore.getState().sectionZoom.margin.value, 3);
});

it('edits the active plane hatch through a native select, swatches and dimensions (#13381)', () => {
  initial.installSectionPlanes([plane], 0);
  const ui = render(<SectionCapControls />);
  const style = () => useViewerStore.getState().sectionPlane.capStyle;
  const pattern = ui.querySelector('select')!;
  const next = Array.from(pattern.options).find(o => o.value !== pattern.value)!;
  act(() => {
    pattern.value = next.value;
    pattern.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.equal(style().pattern, next.value);
  const [fill, stroke] = ui.querySelectorAll<HTMLInputElement>('input[type="color"]');
  const { fillColor, strokeColor } = style();
  type(fill, '#ff0000');
  type(stroke, '#0000ff');
  assert.deepEqual(style().fillColor, [1, 0, 0, fillColor[3]]);
  assert.deepEqual(style().strokeColor, [0, 0, 1, strokeColor[3]]);
  const [spacing, angle, width] = ui.querySelectorAll<HTMLInputElement>('input[type="number"]');
  type(spacing, '12');
  type(angle, '90');
  type(width, '2.5');
  assert.equal(style().spacingPx, 12);
  assert.equal(style().angleRad, Math.PI / 2);
  assert.equal(style().widthPx, 2.5);
});

it('adds a plane from the empty bar and disables the menu at the plane limit (#13381)', () => {
  const ui = render(<><SectionEmptyAdd /><SectionAddMenu atLimit /></>);
  assert.ok(ui.querySelector<HTMLButtonElement>('[data-testid="section-add-plane"]')!.disabled);
  click(ui.querySelector('[data-testid="section-empty-add"] button')!);
  assert.ok(useViewerStore.getState().sectionPlane.enabled);
});

it('starts a plan cut 1.2 m above the floor of the storey with the most doors', () => {
  const storeys = new Map([[10, 0], [20, 3], [30, 6]]);
  const ifcDataStore = {
    entityIndex: { byType: new Map([['IFCDOOR', [1, 2, 3]], ['IFCMEMBER', [5, 6, 7, 8, 9]]]) },
    entities: { getName: (id: number) => `Level ${id}` },
    spatialHierarchy: {
      storeyElevations: storeys, byStorey: new Map([[10, [1]], [20, [2, 3, 4]], [30, [5, 6, 7, 8, 9]]]),
      elementToStorey: new Map([[1, 10], [2, 20], [3, 20], [4, 20], [5, 30]]),
      project: { children: [] },
    },
  };
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 9, z: 10 } };
  useViewerStore.setState({
    ifcDataStore: ifcDataStore as never,
    geometryResult: { meshes: [], coordinateInfo: { shiftedBounds: box, originalBounds: box, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false } } as never,
  });
  const ui = render(<SectionEmptyAdd />);
  click(ui.querySelector('[data-testid="section-empty-add"] button')!);
  const { axis, position } = useViewerStore.getState().sectionPlane;
  assert.equal(axis, 'down');
  assert.ok(Math.abs(position / 100 * 9 - 4.2) < 1e-6, `cut at ${position / 100 * 9} m`);
});

it('nudges the active cut in both directions (#13381)', () => {
  initial.installSectionPlanes([plane], 0);
  const ui = render(<HudPopover><SectionActivePlaneRow /></HudPopover>);
  const position = () => useViewerStore.getState().sectionPlane.position;
  const start = position();
  click(ui.querySelector('button[aria-label="Move the plane forward by one step"]')!);
  assert.ok(position() > start);
  click(ui.querySelector('button[aria-label="Move the plane back by one step"]')!);
  assert.ok(Math.abs(position() - start) < 1e-8);
});
