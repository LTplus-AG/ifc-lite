/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `Q:X` with the member `A` and `Q` with `X:A` are two values, also in the marks of the panel (#14841). */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { ProjectUnits } from '@ifc-lite/parser';
import { Rule } from '@ifc-lite/rules';
import { TooltipProvider } from '@/components/ui/tooltip.js';
import { render, cleanup, click } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { BsddCard } from './BsddCard.js';
import { useSelectedEntityData } from './useSelectedEntityData.js';
import { PropertySetCard } from './PropertySetCard.js';
import { usePendingPropertyFocus } from './usePendingPropertyFocus.js';
import { buildFilterListDraft } from '../useSearchFilterRowActions.js';

const realFetch = globalThis.fetch;
const originalState = useViewerStore.getState();
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  useViewerStore.setState(originalState, true);
});

/** The panel's data for an element with these sets in the file. */
function panelData(view: MutablePropertyView) {
  let data: ReturnType<typeof useSelectedEntityData> | undefined;
  function Panel() {
    data = useSelectedEntityData({
      selectedEntity: { modelId: 'm1', expressId: 10 }, modelQuery: null, activeDataStore: null, model: null, ifcDataStore: null,
      mutationViews: new Map([['m1', view]]), mutationVersion: 1, overlayAwareQuery: {} as Parameters<typeof useSelectedEntityData>[0]['overlayAwareQuery'], editMode: false,
    });
    return null;
  }
  render(<Panel />);
  assert.ok(data);
  return data;
}

it('marks only the property that was edited', () => {
  const view = new MutablePropertyView(null, 'm1');
  view.setOnDemandExtractor(() => [['Q', 'X:A'], ['Q:X', 'A']].map(([name, member]) => ({
    name, globalId: name, properties: [{ name: member, value: 1, type: PropertyValueType.Real }],
  })));
  view.setProperty(10, 'Q:X', 'A', 9, PropertyValueType.Real);
  const marks = panelData(view).mergedProperties.map(set => [set.name, set.properties.map(p => [p.name, p.isMutated])]);
  assert.deepEqual(marks, [['Q', [['X:A', false]]], ['Q:X', [['A', true]]]]);
});

it('offers a bSDD member that only another set has', async () => {
  const view = new MutablePropertyView(null, 'm1');
  for (const member of ['X:A', 'B']) view.setProperty(10, 'Pset', member, 1, PropertyValueType.Real);
  for (const member of ['X:A', 'B']) view.setQuantity(10, 'Qto_Wall', member, 1, QuantityType.Count);
  const { existingProps, existingQuants } = panelData(view);
  const rows = [['Pset', 'B'], ['Pset:X', 'A'], ['Qto_Wall', 'B'], ['Qto_Wall:X', 'A']];
  globalThis.fetch = (async () => new Response(JSON.stringify({
    uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/IfcWall', code: 'IfcWall', name: 'IfcWall', definition: 'A wall.',
    classProperties: rows.map(([propertySet, name]) => ({ name, propertyCode: name, propertyUri: name, description: null, dataType: 'Real', propertySet, units: [] })),
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  useViewerStore.setState({ ...fixtureModels(fixtureModel('m1')), editEnabled: true, mutationViews: new Map([['m1', view]]) });
  const ui = render(<TooltipProvider><BsddCard entityType="IfcWall" modelId="m1" entityId={10} existingPsets={['Pset']} existingProps={existingProps} existingQsets={['Qto_Wall']} existingQuants={existingQuants} /></TooltipProvider>);
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  const offered = rows.map(([set]) => {
    const header = [...ui.querySelectorAll('button[aria-expanded]')].find(button => [...button.children].some(child => child.textContent === set));
    assert.ok(header, `${set} is listed`);
    if (header.getAttribute('aria-expanded') === 'false') click(header);
    return [set, header.parentElement?.querySelector('button[aria-label="Add to element"]') != null];
  });
  assert.deepEqual(offered, [['Pset', false], ['Pset:X', true], ['Qto_Wall', false], ['Qto_Wall:X', true]]);
});

it('highlights and scrolls only the property that the bSDD card added', () => {
  const rows = () => [...document.querySelectorAll('[data-prop-key]')].map(row => [row.textContent?.startsWith('X:A') ? 'Q.X:A' : 'Q:X.A', row.className.includes('ring-foreground')]);
  const scrolled: string[] = [];
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  const origScroll = Element.prototype.scrollIntoView;
  const rafQueue: FrameRequestCallback[] = [];
  function Panel() {
    const focusedPropKey = usePendingPropertyFocus({ modelId: 'm1', expressId: 10 }, 'properties', '', () => {});
    return <TooltipProvider>{[['Q', 'X:A'], ['Q:X', 'A']].map(([name, member]) => <PropertySetCard key={name} modelId="m1" entityId={10} focusedPropKey={focusedPropKey} projectUnits={ProjectUnits.empty()}
      searchQuery={member} pset={{ name, properties: [{ name: member, value: 1, isMutated: false }] }} />)}</TooltipProvider>;
  }
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => rafQueue.push(cb)) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = () => {};
  Element.prototype.scrollIntoView = function () { scrolled.push(this.textContent?.startsWith('X:A') ? 'Q.X:A' : 'Q:X.A'); };
  try {
    useViewerStore.setState({ pendingPropertyFocus: { modelId: 'm1', entityId: 10, psetName: 'Q:X', propName: 'A' } });
    render(<Panel />);
    assert.deepEqual(rows(), [['Q.X:A', false], ['Q:X.A', true]]);
    while (rafQueue.length > 0) rafQueue.shift()!(0);
    assert.deepEqual(scrolled, ['Q:X.A']);
    assert.deepEqual([...document.querySelectorAll('[data-prop-key]')].map(row => row.getAttribute('data-prop-key')), ['10:Q:X:A', '10:Q:X:A']);
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
    Element.prototype.scrollIntoView = origScroll;
  }
});

it('makes a list column for each property and quantity of a filter', () => {
  const rules = [Rule.property('Q', 'X:A', 'isSet', ''), Rule.property('Q:X', 'A', 'isSet', ''), Rule.quantity('Q', 'X:A', 'gte', 1), Rule.quantity('Q:X', 'A', 'gte', 1)];
  const result = { columns: ['express_id'], rows: [[10]] } as unknown as Parameters<typeof buildFilterListDraft>[0];
  const draft = buildFilterListDraft(result, [{ rules, combinator: 'AND' }], 'm1');
  assert.deepEqual(draft?.columns.slice(2).map(column => [column.source, column.psetName, column.propertyName]),
    [['property', 'Q', 'X:A'], ['property', 'Q:X', 'A'], ['quantity', 'Q', 'X:A'], ['quantity', 'Q:X', 'A']]);
});
