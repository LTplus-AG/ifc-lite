/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Headless `bim.store.removeEntity` warns when removing a product
 * (not a spatial element) leaves `IfcRelAggregates` / `IfcRelNests` parts behind without a
 * living parent (#16138).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { createBimContext } from '../context.js';
import { HeadlessBackend } from './backend.js';
import { openModel } from './session.js';

const bytes = (step: string) => new TextEncoder().encode(step);
const waitTick = () => new Promise((resolve) => setTimeout(resolve, 20));

function assemblyIfc(
  partCount = 2,
  options: { relType?: 'IFCRELAGGREGATES' | 'IFCRELNESTS'; extraRel?: string } = {},
): string {
  const relType = options.relType ?? 'IFCRELAGGREGATES';
  const parts: string[] = [];
  const refs: string[] = [];
  for (let i = 0; i < partCount; i++) {
    const id = 100 + i;
    parts.push(`#${id}=IFCMEMBER('${String(id).padStart(22, '0')}',$,'M${i}',$,$,$,$,$,.MULLION.);`);
    refs.push(`#${id}`);
  }
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','',(''),(''),'','','');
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
#20=IFCCURTAINWALL('0000000000000000000020',$,'CW-1',$,$,$,$,$,.NOTDEFINED.);
#21=IFCCURTAINWALL('0000000000000000000021',$,'CW-2',$,$,$,$,$,.NOTDEFINED.);
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000022',$,$,$,(#20,#21),#4);
#30=${relType}('0000000000000000000030',$,$,$,#20,(${refs.join(',')}));
${options.extraRel ? `${options.extraRel}\n` : ''}${parts.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
}

function plainWallsIfc(count: number): string {
  const walls: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = 100 + i;
    walls.push(`#${id}=IFCWALL('${String(id).padStart(22, '0')}',$,'W${i}',$,$,$,$,$,.NOTDEFINED.);`);
  }
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('w.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
${walls.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
}

async function openBackend(step: string) {
  const buf = bytes(step);
  const store = await new IfcParser().parseColumnar(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), { disableWorkerScan: true });
  const backend = new HeadlessBackend(store, 'a.ifc', 'model');
  const bim = createBimContext({ backend });
  return { store, backend, bim };
}

describe('headless removeEntity warns when assembly parts stay behind (#16138)', () => {
  // Only this warning counts. The parser also warns about these small files, e.g. that they name no unit.
  const warn = vi.fn<(message: string) => void>();

  beforeEach(() => {
    warn.mockClear();
    vi.spyOn(console, 'warn').mockImplementation((message: unknown) => {
      if (String(message).startsWith('[@ifc-lite/sdk] Deleted ')) warn(String(message));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warns once for IfcRelAggregates (capped at 10 ids with accurate before-delete advice) and for IfcRelNests', async () => {
    const agg = await openModel(bytes(assemblyIfc(12)), { modelId: 'model' });
    try {
      expect(agg.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      await waitTick();
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain('IfcCurtainWall #20 "CW-1"');
      expect(message).toContain('leaving 12 parts');
      expect(message).toContain('#100, #101, #102, #103, #104, #105, #106, #107, #108, #109, and 2 more');
      expect(message).toContain('bim.decomposes(ref) before deleting the parent');
      expect(message).toContain('bim.store.removeEntity(part.ref)');
      expect(message).toContain('undo the deletion or reopen the file first');
    } finally {
      agg.close();
    }
    expect(warn).toHaveBeenCalledTimes(1);

    warn.mockClear();
    const nest = await openModel(bytes(assemblyIfc(1, { relType: 'IFCRELNESTS' })), { modelId: 'model' });
    try {
      expect(nest.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
    } finally {
      nest.close();
    }
    await waitTick();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('leaving 1 part');
    expect(String(warn.mock.calls[0][0])).toContain('#100');
  });

  it('warns once after delete, undo, and delete again before flush', async () => {
    const { backend, bim } = await openBackend(assemblyIfc(2));
    try {
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      undoRecordedMutationOperations(backend.getMutationView()!, 1, () => { throw new Error('expected undo'); });
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      await waitTick();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('IfcCurtainWall #20 "CW-1"');
    } finally {
      backend.dispose();
    }
  });

  it('does not keep a stale candidate list after delete, undo, relation removal, and delete again', async () => {
    const { backend, bim } = await openBackend(assemblyIfc(2));
    try {
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      undoRecordedMutationOperations(backend.getMutationView()!, 1, () => { throw new Error('expected undo'); });
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 30 })).toBe(true);
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      await waitTick();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      backend.dispose();
    }
  });

  it('stays quiet when the parts are collected before deletion and deleted too', async () => {
    const session = await openModel(bytes(assemblyIfc(2)), { modelId: 'model' });
    try {
      const parent = { modelId: 'model', expressId: 20 };
      const parts = session.bim.decomposes(parent);
      expect(parts).toHaveLength(2);
      expect(session.bim.store.removeEntity(parent)).toBe(true);
      for (const part of parts) expect(session.bim.store.removeEntity(part.ref)).toBe(true);
      await waitTick();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      session.close();
    }
  });

  it('stays quiet when parts are reparented via single ref, bracketed list, RelatingObject, or new relation', async () => {
    const byRelating = await openModel(bytes(assemblyIfc(2)), { modelId: 'model' });
    try {
      expect(byRelating.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      byRelating.bim.mutate.setAttribute({ modelId: 'model', expressId: 30 }, 'RelatingObject', '#21');
      await waitTick();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      byRelating.close();
    }

    const extra = "#99=IFCMEMBER('0000000000000000000099',$,'Existing',$,$,$,$,$,.MULLION.);\n"
      + "#31=IFCRELAGGREGATES('0000000000000000000031',$,$,$,#21,(#99));";
    const bySingleNamed = await openModel(bytes(assemblyIfc(1, { extraRel: extra })), { modelId: 'model' });
    try {
      expect(bySingleNamed.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      bySingleNamed.bim.mutate.setAttribute({ modelId: 'model', expressId: 31 }, 'RelatedObjects', '#100');
      expect(bySingleNamed.bim.decomposedBy({ modelId: 'model', expressId: 100 })?.ref.expressId).toBe(21);
      await waitTick();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      bySingleNamed.close();
    }

    const byBracketedList = await openModel(bytes(assemblyIfc(2, { extraRel: extra })), { modelId: 'model' });
    try {
      expect(byBracketedList.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      byBracketedList.bim.mutate.setAttribute({ modelId: 'model', expressId: 31 }, 'RelatedObjects', '(#100,#101)');
      expect(byBracketedList.bim.decomposedBy({ modelId: 'model', expressId: 100 })?.ref.expressId).toBe(21);
      expect(byBracketedList.bim.decomposedBy({ modelId: 'model', expressId: 101 })?.ref.expressId).toBe(21);
      await waitTick();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      byBracketedList.close();
    }

    // Positional bracketed text is exported quoted, not as a reference list, so parts stay unparented and warn.
    const byPositionalString = await openModel(bytes(assemblyIfc(2, { extraRel: extra })), { modelId: 'model' });
    try {
      expect(byPositionalString.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      byPositionalString.bim.store.setPositionalAttribute({ modelId: 'model', expressId: 31 }, 5, '(#100,#101)');
      expect(byPositionalString.bim.decomposedBy({ modelId: 'model', expressId: 100 })).toBeNull();
      await waitTick();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      byPositionalString.close();
    }
    warn.mockClear();

    const byNewRel = await openModel(bytes(assemblyIfc(2)), { modelId: 'model' });
    try {
      expect(byNewRel.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      byNewRel.bim.store.addEntity('model', {
        type: 'IfcRelAggregates',
        attributes: ['0000000000000000000098', null, null, null, '#21', ['#100', '#101']],
      });
      await waitTick();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      byNewRel.close();
    }
  });

  it('stays quiet for spatial structure deletions (project, site, building)', async () => {
    const session = await openModel(bytes(assemblyIfc(2)), { modelId: 'model' });
    try {
      // Top-down, and the storey stays: it loses its parent, but spatial structure never warns.
      for (const id of [1, 2, 3]) {
        expect(session.bim.store.removeEntity({ modelId: 'model', expressId: id })).toBe(true);
      }
      await waitTick();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      session.close();
    }
  });

  it('warns for an IFC4X3 alignment whose segments stay behind, though it is no IfcElement', async () => {
    const step = assemblyIfc(2)
      .replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC4X3_ADD2'))")
      .replace('ENDSEC;\nEND-ISO', `#40=IFCALIGNMENTHORIZONTAL('0000000000000000000040',$,'H1',$,$,$,$);
#41=IFCALIGNMENTSEGMENT('0000000000000000000041',$,'S1',$,$,$,$,#43);
#42=IFCALIGNMENTSEGMENT('0000000000000000000042',$,'S2',$,$,$,$,#43);
#43=IFCALIGNMENTHORIZONTALSEGMENT($,$,#44,0.,0.,0.,10.,$,.LINE.);
#44=IFCCARTESIANPOINT((0.,0.));
#45=IFCRELNESTS('0000000000000000000045',$,$,$,#40,(#41,#42));
ENDSEC;
END-ISO`);
    const session = await openModel(bytes(step), { modelId: 'model' });
    try {
      expect(session.bim.store.removeEntity({ modelId: 'model', expressId: 40 })).toBe(true);
      await waitTick();
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain('IfcAlignmentHorizontal #40 "H1"');
      expect(message).toContain('leaving 2 parts');
      expect(message).toContain('#41, #42');
    } finally {
      session.close();
    }
  });

  it('stays quiet when the deletion is rolled back', async () => {
    const { backend, bim } = await openBackend(assemblyIfc(2));
    try {
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      undoRecordedMutationOperations(backend.getMutationView()!, 1, () => { throw new Error('expected undo'); });
      await waitTick();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      backend.dispose();
    }
  });

  it('uses the current label for created, renamed (named/positional/cleared), and retyped parents', async () => {
    // Session-created assembly and part.
    const created = await openModel(bytes(assemblyIfc(0)), { modelId: 'model' });
    try {
      const parent = created.bim.store.addEntity('model', {
        type: 'IfcElementAssembly',
        attributes: ['0000000000000000000500', null, 'Created-Asm', null, null, null, null, null, null, '.NOTDEFINED.'],
      });
      const part = created.bim.store.addEntity('model', {
        type: 'IfcMember',
        attributes: ['0000000000000000000501', null, 'Part-1', null, null, null, null, null, '.MULLION.'],
      });
      created.bim.store.addEntity('model', {
        type: 'IfcRelAggregates',
        attributes: ['0000000000000000000502', null, null, null, `#${parent.expressId}`, [`#${part.expressId}`]],
      });
      expect(created.bim.store.removeEntity(parent)).toBe(true);
      created.close();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain(`IfcElementAssembly #${parent.expressId} "Created-Asm"`);
    } finally {
      created.close();
    }

    // Named rename.
    warn.mockClear();
    const named = await openModel(bytes(assemblyIfc(1)), { modelId: 'model' });
    try {
      named.bim.mutate.setAttribute({ modelId: 'model', expressId: 20 }, 'Name', 'Named-CW');
      expect(named.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      named.close();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('IfcCurtainWall #20 "Named-CW"');
    } finally {
      named.close();
    }

    // Positional rename overrides named edit.
    warn.mockClear();
    const positional = await openModel(bytes(assemblyIfc(1)), { modelId: 'model' });
    try {
      positional.bim.mutate.setAttribute({ modelId: 'model', expressId: 20 }, 'Name', 'Named-CW');
      positional.bim.store.setPositionalAttribute({ modelId: 'model', expressId: 20 }, 2, 'Positional-CW');
      expect(positional.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      positional.close();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('IfcCurtainWall #20 "Positional-CW"');
    } finally {
      positional.close();
    }

    // Positional clear drops the name instead of falling back to the source or named value.
    warn.mockClear();
    const cleared = await openModel(bytes(assemblyIfc(1)), { modelId: 'model' });
    try {
      cleared.bim.mutate.setAttribute({ modelId: 'model', expressId: 20 }, 'Name', 'Named-CW');
      cleared.bim.store.setPositionalAttribute({ modelId: 'model', expressId: 20 }, 2, null);
      expect(cleared.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      cleared.close();
      expect(warn).toHaveBeenCalledTimes(1);
      const msg = String(warn.mock.calls[0][0]);
      expect(msg).toContain('Deleted IfcCurtainWall #20,');
      expect(msg).not.toContain('CW-1');
      expect(msg).not.toContain('Named-CW');
    } finally {
      cleared.close();
    }

    // Retyped parent shows its effective class.
    warn.mockClear();
    const retyped = await openBackend(assemblyIfc(1));
    try {
      retyped.backend.ensureEditor();
      retyped.backend.getMutationView()!.setEntityType(20, 'IfcElementAssembly');
      expect(retyped.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      retyped.backend.dispose();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('IfcElementAssembly #20 "CW-1"');
    } finally {
      retyped.backend.dispose();
    }
  });

  it('does constant work per removal across 2,500 plain deletions without per-removal overlay scans', async () => {
    const { store, backend, bim } = await openBackend(plainWallsIfc(2500));
    backend.ensureEditor();
    const view = backend.getMutationView()!;
    const getEntitySpy = vi.spyOn(store, 'getEntity');
    const getEffectiveChangesSpy = vi.spyOn(view, 'getEffectiveChanges');
    try {
      for (let i = 0; i < 2500; i++) {
        expect(bim.store.removeEntity({ modelId: 'model', expressId: 100 + i })).toBe(true);
      }
      expect(getEffectiveChangesSpy).toHaveBeenCalledTimes(0);
      expect(getEntitySpy).toHaveBeenCalledTimes(0);
      backend.dispose();
      expect(getEffectiveChangesSpy.mock.calls.length).toBeLessThanOrEqual(1);
      expect(getEntitySpy).toHaveBeenCalledTimes(0);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      backend.dispose();
    }
  });

  it('handles 5,000 parts with a single overlay build (both left behind and reparented)', async () => {
    const step = assemblyIfc(5000);
    const leftBehind = await openBackend(step);
    leftBehind.backend.ensureEditor();
    const changesSpyA = vi.spyOn(leftBehind.backend.getMutationView()!, 'getEffectiveChanges');
    const getEntitySpyA = vi.spyOn(leftBehind.store, 'getEntity');
    try {
      expect(leftBehind.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      leftBehind.backend.dispose();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('leaving 5000 parts');
      expect(String(warn.mock.calls[0][0])).toContain('and 4990 more');
      expect(changesSpyA.mock.calls.length).toBeLessThanOrEqual(1);
      expect(getEntitySpyA).toHaveBeenCalledTimes(0);
    } finally {
      leftBehind.backend.dispose();
    }

    warn.mockClear();
    const reparented = await openBackend(step);
    reparented.backend.ensureEditor();
    const changesSpyB = vi.spyOn(reparented.backend.getMutationView()!, 'getEffectiveChanges');
    const getEntitySpyB = vi.spyOn(reparented.store, 'getEntity');
    try {
      const partRefs = Array.from({ length: 5000 }, (_, i) => `#${100 + i}`);
      expect(reparented.bim.store.removeEntity({ modelId: 'model', expressId: 20 })).toBe(true);
      reparented.bim.store.addEntity('model', {
        type: 'IfcRelAggregates',
        attributes: ['0000000000000000000097', null, null, null, '#21', partRefs],
      });
      reparented.backend.dispose();
      expect(warn).not.toHaveBeenCalled();
      expect(changesSpyB.mock.calls.length).toBeLessThanOrEqual(1);
      expect(getEntitySpyB).toHaveBeenCalledTimes(0);
    } finally {
      reparented.backend.dispose();
    }
  });

  it('registers at most one shared beforeExit listener across concurrent sessions', async () => {
    const baseline = process.listenerCount('beforeExit');
    const a = await openModel(bytes(assemblyIfc(1)), { modelId: 'a' });
    const b = await openModel(bytes(assemblyIfc(1)), { modelId: 'b' });
    try {
      a.bim.store.removeEntity({ modelId: 'a', expressId: 20 });
      b.bim.store.removeEntity({ modelId: 'b', expressId: 20 });
      expect(process.listenerCount('beforeExit')).toBe(baseline + 1);
    } finally {
      a.close();
      b.close();
    }
    expect(process.listenerCount('beforeExit')).toBe(baseline);
  });
});
