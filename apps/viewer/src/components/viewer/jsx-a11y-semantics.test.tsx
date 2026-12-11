/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral accessibility coverage for the viewer jsx-a11y burn-down (W1-16a):
 * native semantic elements replacing ARIA role stand-ins (<output>, <section>),
 * combobox aria-controls linkage, heading children, and mount-focus callback
 * refs replacing JSX autoFocus.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { render, cleanup, press } from '@/test/render';
import { ComboInput } from '../ui/combo-input';
import { AlertTitle } from '../ui/alert';
import { EmptyState } from '../ui/empty-state';
import { clampBottomStripKeyHeight, useBottomStripHeight } from './useBottomStripHeight';
import { FloatingPanel } from './dock/FloatingPanel';
import { LocationMapSearchBar } from './properties/location-map-search';
import { HudHint } from '../viewport-ui/hud/HudHint';
import { HudChip } from '../viewport-ui/hud/HudChip';
import { HudValueField } from '../viewport-ui/hud/HudValueField';

afterEach(cleanup);

it('status announcements render as native <output> live regions instead of role="status" divs', () => {
  const container = render(
    <>
      <HudHint>Click a face</HudHint>
      <HudChip as="output">Basemap unavailable</HudChip>
      <EmptyState as="output" icon={<span />} title="No topics" />
    </>,
  );
  const outputs = [...container.querySelectorAll('output')];
  assert.equal(outputs.length, 3, 'all three status regions render as native <output>');
  assert.equal(outputs[0].textContent, 'Click a face');
  assert.equal(outputs[1].textContent, 'Basemap unavailable');
  assert.equal(outputs[1].getAttribute('aria-live'), 'polite');
  assert.equal(outputs[2].textContent, 'No topics');
  assert.equal(container.querySelector('[role="status"]'), null, 'no fallback role="status" elements');
});

it('ComboInput wires aria-controls to its portaled listbox and navigates options via keyboard', () => {
  let committed = '';
  const container = render(
    <ComboInput
      value=""
      onChange={(next) => { committed = next; }}
      options={['IfcWall', 'IfcSlab', 'IfcBeam']}
      aria-label="IFC type"
    />,
  );
  const input = container.querySelector<HTMLInputElement>('[role="combobox"]');
  assert.ok(input, 'combobox input rendered');
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  assert.equal(input.getAttribute('aria-controls'), null);

  act(() => {
    input.focus();
  });

  const listbox = document.body.querySelector<HTMLElement>('[role="listbox"]');
  assert.ok(listbox, 'portaled listbox opened on focus');
  assert.ok(listbox.id.length > 0, 'listbox has a generated id');
  assert.equal(input.getAttribute('aria-expanded'), 'true');
  assert.equal(input.getAttribute('aria-controls'), listbox.id, 'combobox aria-controls references listbox id');

  press(input, 'ArrowDown');
  const options = [...listbox.querySelectorAll<HTMLElement>('[role="option"]')];
  assert.equal(options[1].getAttribute('aria-selected'), 'true', 'ArrowDown advances option highlight');

  press(input, 'Enter');
  assert.equal(committed, 'IfcSlab', 'Enter commits highlighted option');
  assert.equal(input.getAttribute('aria-controls'), null, 'aria-controls clears once listbox closes');
});

it('HudValueField and LocationMapSearchBar focus on mount via callback ref without HTML autoFocus', () => {
  const fieldContainer = render(
    <HudValueField value={12} onChange={() => {}} aria-label="Offset" />,
  );
  const spinbutton = fieldContainer.querySelector<HTMLElement>('[role="spinbutton"]');
  assert.ok(spinbutton, 'spinbutton rendered in display mode');

  press(spinbutton, 'Enter');
  const fieldInput = fieldContainer.querySelector<HTMLInputElement>('input');
  assert.ok(fieldInput, 'Enter switches field to edit input');
  assert.equal(document.activeElement, fieldInput, 'mount-focus callback ref focuses HudValueField input');
  assert.equal(fieldInput.hasAttribute('autofocus'), false, 'HudValueField omits HTML autofocus');

  let closed = false;
  const searchContainer = render(
    <LocationMapSearchBar
      query=""
      onQueryChange={() => {}}
      results={[]}
      onResultsChange={() => {}}
      loading={false}
      placeholder="Search address"
      onSelect={() => {}}
      onClose={() => { closed = true; }}
    />,
  );
  const searchInput = searchContainer.querySelector<HTMLInputElement>('input[aria-label="Search address"]');
  assert.ok(searchInput, 'location search input rendered');
  assert.equal(document.activeElement, searchInput, 'mount-focus callback ref focuses LocationMapSearchBar input');
  assert.equal(searchInput.hasAttribute('autofocus'), false, 'LocationMapSearchBar omits HTML autofocus');

  press(searchInput, 'Escape');
  assert.equal(closed, true, 'Escape closes the search bar');
});

it('FloatingPanel renders a named <section> landmark and AlertTitle renders heading children', () => {
  const container = render(
    <>
      <AlertTitle>Connection notice</AlertTitle>
      <FloatingPanel
        panel={{ id: 'properties', snap: 'free', x: 10, y: 10, w: 320, h: 240 }}
        title="Properties"
        zIndex={10}
        bounds={{ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }}
        area={{ width: 800, height: 600, top: 0 }}
        onRect={() => {}}
        onSnap={() => {}}
        onFocus={() => {}}
        onDock={() => {}}
        onClose={() => {}}
      >
        <div>Body</div>
      </FloatingPanel>
    </>,
  );

  const heading = container.querySelector('h5');
  assert.ok(heading, 'AlertTitle renders an h5 heading');
  assert.equal(heading.textContent, 'Connection notice');

  const section = container.querySelector('section[aria-label="Properties"]');
  assert.ok(section, 'FloatingPanel renders as a named <section> landmark');
});

it('useBottomStripHeight computes consistent [minHeight, maxHeight] bounds for BottomStrip splitter', () => {
  const host = document.createElement('div');
  Object.defineProperty(host, 'clientHeight', { value: 800, configurable: true });
  const captured: Array<{ height: number; minHeight: number; maxHeight: number }> = [];
  function Probe({ panel, containerRef }: { panel: 'gantt' | 'drawing'; containerRef: { current: HTMLDivElement | null } }) {
    const { height, minHeight, maxHeight } = useBottomStripHeight(panel, containerRef);
    captured.push({ height, minHeight, maxHeight });
    return <div data-height={height} data-min={minHeight} data-max={maxHeight} />;
  }
  render(<Probe panel="gantt" containerRef={{ current: host }} />);
  const measured = captured[captured.length - 1];
  assert.ok(measured, 'hook rendered');
  assert.equal(measured.minHeight, 120);
  assert.equal(measured.maxHeight, 560, 'maxHeight reflects 70% of 800px container clientHeight');
  assert.ok(measured.minHeight <= measured.height && measured.height <= measured.maxHeight);

  // Drawing strip in a short 150px host caps to 105px; minHeight/maxHeight track that cap so valuemin <= valuenow <= valuemax.
  cleanup();
  captured.length = 0;
  const shortHost = document.createElement('div');
  Object.defineProperty(shortHost, 'clientHeight', { value: 150, configurable: true });
  render(<Probe panel="drawing" containerRef={{ current: shortHost }} />);
  const shortDrawing = captured[captured.length - 1];
  assert.ok(shortDrawing, 'short drawing hook rendered');
  assert.equal(shortDrawing.height, 105);
  assert.equal(shortDrawing.minHeight, 105);
  assert.equal(shortDrawing.maxHeight, 105);
  assert.equal(clampBottomStripKeyHeight(shortDrawing.height, shortDrawing.minHeight, shortDrawing.maxHeight, 24), 105);
  assert.equal(clampBottomStripKeyHeight(shortDrawing.height, shortDrawing.minHeight, shortDrawing.maxHeight, -24), 105);

  cleanup();
  captured.length = 0;
  render(<Probe panel="gantt" containerRef={{ current: null }} />);
  const fallback = captured[captured.length - 1];
  assert.ok(fallback, 'hook rendered without container');
  assert.ok(fallback.maxHeight >= fallback.height && fallback.maxHeight >= 140, 'fallback maxHeight bounds current height');

  // Keyboard resize stays within the advertised [minHeight, maxHeight] range:
  // a persisted 600px strip in a 500px host does not shrink on ArrowUp, and a 150px host never drops below 120px.
  assert.equal(clampBottomStripKeyHeight(600, 120, 600, 24), 600);
  assert.equal(clampBottomStripKeyHeight(600, 120, 600, -24), 576);
  assert.equal(clampBottomStripKeyHeight(140, 120, 140, -24), 120);
  assert.equal(clampBottomStripKeyHeight(120, 120, 105, -24), 120);
});
