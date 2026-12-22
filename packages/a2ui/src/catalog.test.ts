/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MessageProcessor } from '@a2ui/web_core/v1_0';
import { expect, it } from 'vitest';
import { createIfcAgent } from './agent.js';
import { createIfcCatalog, IFC_EXPRESS_EXAMPLES, ifcCatalogDocument } from './catalog/index.js';

// Exercise the real Express parser, RendererState and web core on the same
// catalog. A mismatched Zod dialect can also silently erase nested schemas.
it('publishes the IFC query shape in the negotiated catalog (#14271)', () => {
  expect(ifcCatalogDocument()).toMatchObject({
    components: { EntityTable: { properties: {
      query: { properties: { modelId: { type: 'string' }, where: { type: 'array' } } },
    } } },
  });
});

it.each(IFC_EXPRESS_EXAMPLES)('streams "$title" into a web core renderer (#14271)', ({ source }) => {
  const renderer = new MessageProcessor([createIfcCatalog()]);
  try {
    const stream = createIfcAgent().openStream({ renderer });
    const split = Math.floor(source.length / 2);
    const parts = [
      ...stream.feed(`<a2ui>\n${source.slice(0, split)}`),
      ...stream.feed(`${source.slice(split)}\n</a2ui>`),
      ...stream.close(),
    ];
    expect(parts.filter(p => p.type === 'error')).toEqual([]);
    expect(renderer.model.surfacesMap.size).toBe(1);
  } finally {
    renderer.dispose();
  }
});
