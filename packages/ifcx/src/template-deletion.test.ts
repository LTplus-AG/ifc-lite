/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15570: `ifclite::deleted` counts for the node that states it and its children, not for what inherits from it. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { bakeLayers } from './bake.js';
import { composeIfcx } from './composition.js';
import { composeFederated } from './federated-composition.js';
import { createLayerStack } from './layer-stack.js';
import { IFCLITE_ATTR, type ComposedNode, type IfcxFile, type IfcxNode } from './types.js';

const NAME = 'bsi::ifc::prop::Name', RATING = 'bsi::ifc::prop::FireRating';
const deletion = (path: string, value: boolean | null): IfcxNode => ({ path, attributes: { [IFCLITE_ATTR.DELETED]: value } });

function file(id: string, data: IfcxNode[]): IfcxFile {
  return {
    header: { id, ifcxVersion: 'ifcx-alpha', dataVersion: '1', author: 'test', timestamp: '2026-12-28T00:00:00Z' },
    imports: [], schemas: {}, data,
  };
}

/** Both composers, over the same layers, the weakest first. */
const COMPOSERS: Record<string, (layers: IfcxNode[][]) => Map<string, ComposedNode>> = {
  composeIfcx: (layers) => composeIfcx(file('all', layers.flat())),
  composeFederated: (layers) => {
    const stack = createLayerStack();
    layers.forEach((data, i) => stack.addLayerAt(file(`layer-${i}`, data), new ArrayBuffer(0), `layer-${i}`, 0, { type: 'buffer', name: `layer-${i}` }));
    return new Map<string, ComposedNode>(composeFederated(stack).composed);
  },
};

const BASE: IfcxNode[] = [
  { path: 'T', children: { Part: 'P' }, attributes: { [RATING]: 'EI 60' } },
  { path: 'P' },
  { path: 'W', inherits: { type: 'T' }, attributes: { [NAME]: 'Wall' }, children: { Body: 'G' } },
  { path: 'G' },
];

/** The same without the template's own child. */
const PLAIN: IfcxNode[] = [{ path: 'T' }, ...BASE.slice(2)];

for (const [name, compose] of Object.entries(COMPOSERS)) {
  describe(`${name}: deleting a template (#15570)`, () => {
    it('keeps what inherits from it, with its own children and the inherited values', () => {
      const composed = compose([BASE, [deletion('T', true)]]);
      assert.deepStrictEqual([...composed.keys()].sort(), ['G', 'W']);
      const wall = composed.get('W')!;
      assert.deepStrictEqual(Object.fromEntries(wall.attributes), { [RATING]: 'EI 60', [NAME]: 'Wall' });
      // The template's own child went with it, also where the wall inherits the edge.
      assert.deepStrictEqual([...wall.children.keys()], ['Body']);
    });

    it('does not reach through a chain of templates', () => {
      const chain: IfcxNode[] = [
        { path: 'T' }, { path: 'M', inherits: { base: 'T' } }, { path: 'W', inherits: { type: 'M' } },
      ];
      assert.deepStrictEqual([...compose([chain, [deletion('T', true)]]).keys()].sort(), ['M', 'W']);
      assert.deepStrictEqual([...compose([chain, [deletion('M', true)]]).keys()].sort(), ['T', 'W']);
    });

    it('still deletes an occurrence that states it itself, whatever its template says', () => {
      for (const template of [false, null]) {
        const composed = compose([PLAIN, [deletion('W', true)], [deletion('T', template)]]);
        assert.deepStrictEqual([...composed.keys()], ['T'], String(template));
      }
    });

    it('still deletes what a deleted element holds', () => {
      const composed = compose([[{ path: 'S', children: { Wall: 'W' } }, ...PLAIN], [deletion('S', true)]]);
      assert.deepStrictEqual([...composed.keys()], ['T']);
    });
  });
}

it('bakeLayers keeps the occurrences of a deleted template (#15570)', () => {
  const baked = bakeLayers([file('base', BASE), file('delete', [deletion('T', true)])]);
  assert.deepStrictEqual(baked.data, [
    { path: 'G' },
    { path: 'W', children: { Body: 'G' }, attributes: { [RATING]: 'EI 60', [NAME]: 'Wall' } },
  ]);
});
