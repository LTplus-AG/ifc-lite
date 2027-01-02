/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The Properties cards' shared controls (#13381): state a screen reader hears, names on icon actions, no stray submits. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { useState } from 'react';
import { cleanup, click, press, render, settle, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { AssemblyBadge } from './AssemblyBadge.js';
import { BsddPropertySet } from './BsddPropertySet.js';
import { BsddQuantityAdd } from './BsddQuantityAdd.js';
import { GeorefCompleteRow } from './georef-complete-row.js';
import { ProjectedCrsSection } from './georef-sections.js';
import { LocationMapPickedBar } from './LocationMapPickedBar.js';
import { PropertyFindBox } from './PropertyFindBox.js';
import { RawStepRow } from './RawStepRow.js';
import { RelationshipsCard } from './RelationshipsCard.js';

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
});

it('announces whether the projected CRS section is open', () => {
  function Section() {
    const [open, setOpen] = useState(false);
    return <ProjectedCrsSection mergedCRS={{ id: 1, name: 'EPSG:2056' }} open={open} onToggle={() => setOpen((was) => !was)} isMutated={() => false} onSave={() => {}} />;
  }
  const header = render(<Section />).querySelector('button')!;
  assert.equal(header.getAttribute('aria-expanded'), 'false');
  click(header);
  assert.equal(header.getAttribute('aria-expanded'), 'true');
});

it('names the isolate action of a group and keeps it apart from inspecting the group', async () => {
  const calls: string[] = [];
  const ui = render(<RelationshipsCard
    relationships={{ voids: [], fills: [], connections: [], groups: [{ id: 9, name: 'Flat 1', type: 'IfcZone' }] }}
    onSelectEntity={(id) => calls.push(`select ${id}`)} onIsolateGroupMembers={(id) => calls.push(`isolate ${id}`)} />);
  await settle();
  const name = () => [...ui.querySelectorAll('button')].find((button) => button.title && button.textContent?.includes('Flat 1'));
  if (!name()) click(ui.querySelector('button')!);
  click(name()!);
  const isolate = [...ui.querySelectorAll('button[aria-label]')].find((button) => /member/i.test(button.getAttribute('aria-label')!));
  assert.ok(isolate, 'the isolate icon has a name');
  click(isolate);
  assert.deepEqual(calls, ['select 9', 'isolate 9']);
});

it('removes a picked pin by name and holds Apply until the height arrives', () => {
  const calls: string[] = [];
  const bar = (loading: boolean) => render(<form onSubmit={() => assert.fail('submitted')}><LocationMapPickedBar
    pickedLatLon={{ lat: 47, lon: 8 }} projectedCoords={{ easting: 1, northing: 2 }} projectionLoading={false} pickedGround={null}
    elevationLoading={loading} onApply={() => calls.push('apply')} onClear={() => calls.push('clear')} /></form>);
  const waiting = [...bar(true).querySelectorAll('button')];
  assert.deepEqual(waiting.map((button) => button.disabled), [false, true]);
  const ready = bar(false);
  const remove = ready.querySelector<HTMLButtonElement>('button[aria-label]');
  assert.ok(remove, 'the remove icon has a name');
  click(remove);
  click([...ready.querySelectorAll('button')].at(-1)!);
  assert.deepEqual(calls, ['clear', 'apply']);
});

it('adds missing coordinates and opens an assembly without submitting a host form', () => {
  const calls: string[] = [];
  const ui = render(<form onSubmit={() => assert.fail('submitted')}>
    <GeorefCompleteRow missing="conversion" onAddCoordinates={() => calls.push('coordinates')} />
    <AssemblyBadge assembly={{ expressId: 42, name: 'Truss' } as Parameters<typeof AssemblyBadge>[0]['assembly']} onSelect={(id) => calls.push(`assembly ${id}`)} />
  </form>);
  ui.querySelectorAll('button').forEach((button) => click(button));
  assert.deepEqual(calls, ['coordinates', 'assembly 42']);
});

it('commits a bSDD quantity once it parses and clears a property search', () => {
  const added: number[] = [];
  function Fields() {
    const [query, setQuery] = useState('');
    return <><BsddQuantityAdd name="NetArea" onAdd={(value) => added.push(value)} /><PropertyFindBox value={query} onChange={setQuery} hasMatches /></>;
  }
  const ui = render(<Fields />);
  const quantity = ui.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
  const add = ui.querySelector('button')!;
  assert.ok(add.disabled);
  type(quantity, '1,2,3');
  press(quantity, 'Enter');
  assert.deepEqual(added, []);
  assert.ok(add.disabled);
  type(quantity, '12.5');
  click(add);
  assert.deepEqual(added, [12.5]);
  const search = ui.querySelector<HTMLInputElement>('input[type="search"]')!;
  type(search, 'area');
  assert.equal(search.value, 'area');
  click([...ui.querySelectorAll('button')].at(-1)!);
  assert.equal(search.value, '');
});

it('shows a raw STEP value it will not edit in the muted ink, and an editable one in full ink', () => {
  const token = (editable: boolean) => [...render(<RawStepRow modelId="m" entityId={1} index={0} name="Name"
    displayToken="'Wall'" isMutated={false} enableEditing={editable} />).querySelectorAll('button')]
    .find((button) => button.textContent === "'Wall'")!;
  const locked = token(false);
  assert.ok(locked.disabled);
  assert.ok(locked.classList.contains('text-muted-foreground') && !locked.classList.contains('text-foreground'));
  const open = token(true);
  assert.ok(!open.disabled);
  assert.ok(open.classList.contains('text-foreground'));
});

it('announces whether a bSDD property set is open', () => {
  function BsddSet() {
    const [open, setOpen] = useState(false);
    return <BsddPropertySet psetName="Pset_WallCommon" props={[]} isExpanded={open} isAttrGroup={false} isQto={false}
      existingSet={new Set()} addedKeys={new Set()} canEdit={false} onToggle={() => setOpen((was) => !was)} onAdd={() => {}} onAddAll={() => {}} />;
  }
  const header = render(<BsddSet />).querySelector('button')!;
  assert.equal(header.getAttribute('aria-expanded'), 'false');
  click(header);
  assert.equal(header.getAttribute('aria-expanded'), 'true');
});
