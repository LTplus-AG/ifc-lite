/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Resolution-count tests for revision-cached headless relationship overlays (#16138):
 * repeated `related()` / `decomposes({ transitive: true })` reads at the same
 * `MutablePropertyView` revision resolve the overlay once, and edits, undo, and
 * redo invalidate it immediately.
 */

import { describe, expect, it, vi } from 'vitest';
import { undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '../context.js';
import type { EntityRef } from '../types.js';
import { HeadlessBackend } from './backend.js';

const bytes = (step: string) => new TextEncoder().encode(step);

function treeIfc(): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('cache.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#2=IFCSITE('0000000000000000000002',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('0000000000000000000003',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#2));
#6=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#2,(#3));
#7=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#3,(#4));
#20=IFCCURTAINWALL('0000000000000000000020',$,'RootCW',$,$,$,$,$,.NOTDEFINED.);
#21=IFCMEMBER('0000000000000000000021',$,'L1-A',$,$,$,$,$,.MULLION.);
#22=IFCMEMBER('0000000000000000000022',$,'L1-B',$,$,$,$,$,.MULLION.);
#31=IFCMEMBER('0000000000000000000031',$,'L2-A',$,$,$,$,$,.MULLION.);
#32=IFCMEMBER('0000000000000000000032',$,'L2-B',$,$,$,$,$,.MULLION.);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000050',$,$,$,(#20),#4);
#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));
#61=IFCRELNESTS('0000000000000000000061',$,$,$,#21,(#31));
#62=IFCRELAGGREGATES('0000000000000000000062',$,$,$,#22,(#32));
ENDSEC;
END-ISO-10303-21;
`;
}

describe('headless relationship overlay revision cache (#16138)', () => {
  it('resolves the overlay once across many related/decomposes calls and refreshes after edit, undo, and redo', async () => {
    const buf = bytes(treeIfc());
    const store = await new IfcParser().parseColumnar(
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      { disableWorkerScan: true },
    );
    const backend = new HeadlessBackend(store, 'cache.ifc', 'model');
    const bim = createBimContext({ backend });
    const root: EntityRef = { modelId: 'model', expressId: 20 };

    try {
      const addedA = bim.store.addEntity('model', {
        type: 'IfcMember',
        attributes: ['0000000000000000000091', null, 'Added-A', null, null, null, null, null, '.MULLION.'],
      });
      bim.store.addEntity('model', {
        type: 'IfcRelNests',
        attributes: ['0000000000000000000092', null, null, null, '#31', [`#${addedA.expressId}`]],
      });

      const view = backend.getMutationView()!;
      const resolutions = vi.spyOn(view, 'getEffectiveChanges');

      // Many related() calls across repeated transitive traversals and direct reads: one resolution.
      for (let i = 0; i < 5; i++) {
        expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([
          21, 22, 31, 32, addedA.expressId,
        ]);
        expect(bim.related({ modelId: 'model', expressId: 31 }, 'IfcRelNests', 'forward').map((e) => e.ref.expressId))
          .toEqual([addedA.expressId]);
      }
      expect(resolutions).toHaveBeenCalledTimes(1);

      // An edit advances the mutation revision and triggers one fresh resolution.
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 32 })).toBe(true);
      for (let i = 0; i < 3; i++) {
        expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([
          21, 22, 31, addedA.expressId,
        ]);
      }
      expect(resolutions).toHaveBeenCalledTimes(2);

      // Undo advances the mutation revision and triggers one fresh resolution.
      undoRecordedMutationOperations(view, 1, () => {
        throw new Error('expected compound undo');
      });
      for (let i = 0; i < 3; i++) {
        expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([
          21, 22, 31, 32, addedA.expressId,
        ]);
      }
      expect(resolutions).toHaveBeenCalledTimes(3);

      // Redo (deleting again) advances the revision and triggers one fresh resolution.
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 32 })).toBe(true);
      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([
        21, 22, 31, addedA.expressId,
      ]);
      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([
        21, 22, 31, addedA.expressId,
      ]);
      expect(resolutions).toHaveBeenCalledTimes(4);
    } finally {
      backend.dispose();
    }
  });
});
