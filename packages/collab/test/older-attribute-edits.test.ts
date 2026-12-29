/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { createCollabDoc, createEntity, setAttribute, snapshotToIfcx, readableSnapshot } from '../src/index.js';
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

  it('coerces numeric schema attributes when no prior value exists, while keeping text as strings', () => {
    expect(read('IfcBuildingStorey', 'Elevation', '3')).toBe(3);
    expect(read('IfcBuildingStorey', 'Elevation', '-2.5')).toBe(-2.5);
    expect(read('IfcWall', 'Name', '3')).toBe('3');
  });

  it('clears a stale plain attribute on canonical setAttribute while keeping foreign refs and later plain edits', () => {
    const doc = createCollabDoc();
    createEntity(doc, 'wall', {
      ifcClass: 'IfcWall',
      attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'Original' },
    });
    setAttribute(doc, 'wall', 'Name', 'Legacy');
    setAttribute(doc, 'wall', 'ObjectPlacement', '#1');
    setAttribute(doc, 'wall', 'bsi::ifc::prop::Name', 'Current');
    const afterCanonical = readableSnapshot(snapshotToIfcx(doc)).data.find((n) => n.path === 'wall')?.attributes;
    expect(afterCanonical?.['bsi::ifc::prop::Name']).toBe('Current');
    expect(afterCanonical).not.toHaveProperty('Name');
    expect(afterCanonical?.['ObjectPlacement']).toBe('#1');
    // A later write from an older viewer still takes precedence.
    setAttribute(doc, 'wall', 'Name', 'LaterLegacy');
    const afterLaterPlain = readableSnapshot(snapshotToIfcx(doc)).data.find((n) => n.path === 'wall')?.attributes;
    expect(afterLaterPlain?.['bsi::ifc::prop::Name']).toBe('LaterLegacy');
  });

  it('preserves explicit null attribute-removal masks alongside legacy plain edits', () => {
    const file = readableSnapshot({
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0', author: 'a', timestamp: 't' },
      imports: [],
      schemas: {},
      data: [{
        path: 'wall',
        attributes: {
          'bsi::ifc::class': { code: 'IfcWall' },
          'bsi::ifc::prop::Name': null,
          Description: 'Edited',
        },
      }],
    });
    const attrs = file.data[0]?.attributes;
    expect(attrs?.['bsi::ifc::prop::Name']).toBeNull();
    expect(attrs?.['bsi::ifc::prop::Description']).toBe('Edited');
  });
});
