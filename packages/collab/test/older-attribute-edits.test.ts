/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { withOlderAttributeEdits } from '../src/snapshot/older-attribute-edits.js';

/** What readers find for `name` when an older viewer sent `sent` for it, and the room had `before`. */
function read(code: string, name: string, sent: string, before?: unknown): unknown {
  const key = `bsi::ifc::prop::${name}`;
  return withOlderAttributeEdits({ 'bsi::ifc::class': { code }, [name]: sent, ...(before === undefined ? {} : { [key]: before }) })[key];
}

describe('withOlderAttributeEdits (#14822)', () => {
  it('takes a number sign as text where the schema has text', () => {
    expect(read('IfcTask', 'Identification', '#12', 'T-1')).toBe('#12');
    expect(read('IfcTask', 'Identification', '#12')).toBe('#12');
    expect(read('IfcTask', 'TaskId', '#12')).toBe('#12'); // as IFC2X3 names it
    expect(read('IfcWall', 'Tag', '#51', '#50')).toBe('#51');
    expect(read('IfcDocumentReference', 'Location', '#anchor-3')).toBe('#anchor-3');
    expect(read('IfcDocumentReference', 'Location', '#3', 'plan.pdf')).toBe('#3');
  });

  it('leaves the number of a record in the file of the sender out', () => {
    const at = { 'ifc-lite::entityPath': '/m0/ifc-lite-ref-6' };
    expect(read('IfcWall', 'ObjectPlacement', '#1', at)).toBe(at);
    expect(read('IfcWall', 'ObjectPlacement', '#1')).toBeUndefined();
    expect(read('IfcAxis2Placement3D', 'Location', '#5', at)).toBe(at);
    expect(read('IfcConstructionMaterialResource', 'Usage', '#5')).toBeUndefined();
    expect(read('IfcWall', 'OwnerHistory', '#2')).toBeUndefined();
  });
});
