/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { EntityBlockIndex } from './entity-block-index.js';
import { scoutLookup } from './sparse-tile-closure.js';
import { encodeTilePayload } from './tile-codec.js';
import type { UnboundedDataStore } from './unbounded-data-store.js';
import { bindProductBounds } from './unbounded-product-bounds.js';
import type { TileTask } from './unbounded-sparse-tile.js';
import { TileDemand } from './unbounded-tile-demand.js';

// One shape, 4 m by 1 m and 2 m high, used by two products. #101 stands moved
// by (100, 50, 0) and turned by 90 degrees about the vertical axis.
const FILE = `ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCCARTESIANPOINT((100.,50.,0.));
#7=IFCDIRECTION((0.,1.,0.));
#8=IFCAXIS2PLACEMENT3D(#6,#2,#7);
#9=IFCLOCALPLACEMENT($,#8);
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.0,1.0);
#21=IFCEXTRUDEDAREASOLID(#20,#4,#2,2.0);
#22=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#21));
#47=IFCREPRESENTATIONMAP(#4,#22);
#48=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);
#49=IFCMAPPEDITEM(#47,#48);
#50=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#49));
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));
#100=IFCFURNISHINGELEMENT($,$,$,$,$,#5,#51,$);
#101=IFCFURNISHINGELEMENT($,$,$,$,$,#9,#51,$);
ENDSEC;END-ISO-10303-21;`;
const wasmPath = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const skip = !existsSync(wasmPath) && 'Run pnpm build:wasm to exercise real sparse tiles';

it('measures a moved and turned instance while its tile is being loaded (#14750)', { skip }, async () => {
  const wasm = await import('@ifc-lite/wasm');
  wasm.initSync({ module: readFileSync(wasmPath) });
  const { scoutFile } = await import('./unbounded-file-scan.js');
  const { meshSparseTile } = await import('./unbounded-sparse-tile.js');
  const file = new File([FILE], 'instances.ifc');
  const scout = await scoutFile(file);
  const source = { file, index: EntityBlockIndex.fromSerialized(scout.blocks), lookup: scoutLookup(scout) };
  const session = new AbortController(), instances: number[] = [], tasks: number[][] = [];
  const never = new Promise<never>((_, reject) => {
    session.signal.addEventListener('abort', () => reject(session.signal.reason), { once: true });
  });
  const demand = new TileDemand(
    [{ tileId: 1, min: [-2, 0, -60], max: [110, 2, 10], productCount: 2, sampleProductId: 100, rgba8: 0 }],
    {
      cache: { readCachedTile: async () => null, readTileProducts: async () => Uint32Array.of(100, 101), writeCachedTile: async () => true },
      meshers: {
        async mesh(task: TileTask) {
          tasks.push([...task.productIds]);
          // The tile keeps one of the two places for reading, as a slow one does.
          if (task.tileId === 1) return never;
          const { tile, ...rest } = await meshSparseTile(source, scout, task);
          instances.push(tile.instanceCount);
          return { ...rest, buffer: encodeTilePayload(tile) };
        },
      },
      layer: { hasTile: () => false, evictTile() {}, uploadTile: () => true, fitsBeside: () => true, isFull: () => false, memoryFreed: async () => false },
      signal: session.signal, onWarning: assert.fail, onUpload() {},
    },
  );
  const store: Pick<UnboundedDataStore, 'productBounds'> = { productBounds: null };
  bindProductBounds(store, demand, [50, 1, -25], session.signal, assert.fail);
  demand.update([0, 1, 20], 800);
  await setImmediate();
  assert.deepEqual(tasks, [[100, 101]], 'its tile is being read');
  assert.ok(store.productBounds);
  const { box, unread } = await store.productBounds([101], new AbortController().signal);
  const round = (point: readonly number[]) => point.map((value) => Math.round(value * 1000) / 1000 + 0);
  assert.ok(box);
  // Y is up: IFC (x, y, z) is drawn at (x, z, -y).
  assert.deepEqual([round(box.min), round(box.max)], [[99.5, 0, -52], [100.5, 2, -48]]);
  assert.equal(unread, 0);
  assert.deepEqual(instances, [1], 'the element is an instance of a shared shape');
  assert.deepEqual(tasks, [[100, 101], [101]], 'its tile is still being read');
  session.abort();
});
