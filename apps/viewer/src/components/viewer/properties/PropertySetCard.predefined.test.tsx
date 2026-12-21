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

function card(pset: { name: string; globalId?: string; predefined?: true }): HTMLElement {
  return render(
    <TooltipProvider>
      <PropertySetCard pset={{ ...pset, properties: props }} modelId="m" entityId={60} enableEditing projectUnits={ProjectUnits.empty()} />
    </TooltipProvider>,
  );
}

const READ_ONLY_STATUS = 'Predefined set (lining or panel): its values are attributes of the IFC record and cannot be edited here';

describe('PropertySetCard with a predefined set (#12375)', () => {
  it('shows the value read-only: no edit button, and the disclosure heading exposes why', () => {
    const host = card({ name: 'Door Lining', predefined: true });
    assert.ok(host.textContent?.includes('0.1'), 'the value is shown');
    // Compare a boolean, never the element: a failing assert.equal inspects the DOM node and exhausts the heap.
    assert.equal(host.querySelector('button[aria-label^="LiningDepth"]') === null, true, 'no value editor');
    const trigger = host.querySelector('button[aria-expanded]');
    assert.ok(trigger, 'focusable disclosure button exists');
    assert.equal(trigger.querySelector('button') === null, true, 'no nested button inside disclosure');
    assert.equal(trigger.textContent?.includes(READ_ONLY_STATUS) ?? false, true, 'accessible text includes read-only status');
    assert.equal(trigger.getAttribute('title'), READ_ONLY_STATUS, 'disclosure carries tooltip explanation');
    const lock = host.querySelector('svg.lucide-lock');
    assert.ok(lock, 'a lock marks the set read-only');
    assert.equal(lock.getAttribute('aria-hidden'), 'true', 'lock icon is decorative');
  });

  it('shows the values of a parametric object read-only too, with its own reason (ifcx-param#34)', () => {
    const host = card({ name: 'IfcxParam_Values', globalId: 'IfcxParam_Values' });
    assert.ok(host.textContent?.includes('0.1'), 'the value is shown');
    assert.equal(host.querySelector('button[aria-label^="LiningDepth"]') === null, true, 'no value editor');
    const trigger = host.querySelector('button[aria-expanded]');
    assert.match(trigger?.getAttribute('title') ?? '', /parametric object/);
    assert.ok(host.querySelector('svg.lucide-lock'), 'a lock marks the set read-only');
  });

  it('#14287 keeps an ordinary set named IfcxParam_Values editable', () => {
    const host = card({ name: 'IfcxParam_Values' });
    assert.ok(host.querySelector('button[aria-label^="LiningDepth"]'), 'value editor present');
    assert.equal(host.querySelector('svg.lucide-lock') === null, true, 'no derived-value lock');
  });

  it('control: the same rows in an ordinary set are editable', () => {
    const host = card({ name: 'Pset_DoorCommon' });
    assert.ok(host.querySelector('button[aria-label^="LiningDepth"]'), 'value editor present');
    const trigger = host.querySelector('button[aria-expanded]');
    assert.ok(trigger, 'focusable disclosure button exists');
    assert.equal(trigger.textContent?.includes(READ_ONLY_STATUS) ?? false, false, 'no read-only status on ordinary set');
    assert.equal(trigger.getAttribute('title'), null, 'no predefined tooltip on ordinary set');
    assert.equal(host.querySelector('svg.lucide-lock') === null, true, 'no lock on an ordinary set');
  });
});
