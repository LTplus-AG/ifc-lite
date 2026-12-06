/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A predefined set (door or window lining / panel, #12375) shows its values
 * but offers no editor, because an edit has no `IfcProperty` to land in.
 */
import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectUnits } from '@ifc-lite/parser';
import { TooltipProvider } from '@/components/ui/tooltip.js';
import { cleanup, render } from '@/test/render.js';
import { PropertySetCard } from './PropertySetCard.js';

afterEach(() => { cleanup(); });

const props = [{ name: 'LiningDepth', value: 0.1, isMutated: false, dataType: 'IFCPOSITIVELENGTHMEASURE' }];

function card(pset: { name: string; predefined?: true }): HTMLElement {
  return render(
    <TooltipProvider>
      <PropertySetCard pset={{ ...pset, properties: props }} modelId="m" entityId={60} enableEditing projectUnits={ProjectUnits.empty()} />
    </TooltipProvider>,
  );
}

describe('PropertySetCard with a predefined set (#12375)', () => {
  it('shows the value read-only: no edit button, and the card says why', () => {
    const host = card({ name: 'Door Lining', predefined: true });
    assert.ok(host.textContent?.includes('0.1'), 'the value is shown');
    // Compare a boolean, never the element: a failing assert.equal inspects the DOM node and exhausts the heap.
    assert.equal(host.querySelector('button[aria-label^="LiningDepth"]') === null, true, 'no value editor');
    assert.ok(host.querySelector('svg.lucide-lock'), 'a lock marks the set read-only');
  });

  it('control: the same rows in an ordinary set are editable', () => {
    const host = card({ name: 'Pset_DoorCommon' });
    assert.ok(host.querySelector('button[aria-label^="LiningDepth"]'), 'value editor present');
    assert.equal(host.querySelector('svg.lucide-lock') === null, true, 'no lock on an ordinary set');
  });
});
