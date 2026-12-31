/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15938 made a local rename of a property set refuse when a pending member
 * edit or deletion would land in another set of the new name. The SDK forwards
 * `bim.store.setPositionalAttribute` and `bim.mutate.setAttribute` to that view
 * and does not catch the refusal, so a script sees `SetRenameConflictError`
 * (review of the release, #15951). These tests pin what an SDK caller gets, in
 * process and through a host, and the way out that the migration note names.
 */
import { describe, expect, it } from 'vitest';
import { SetRenameConflictError } from '@ifc-lite/mutations';
import { HeadlessBackend, openModel } from '../headless.js';
import { BimHost } from '../host.js';

const WALL = 10;
const SET_P = 23;
const SET_R = 26;
/** `IfcPropertySet.Name` is the third STEP argument. */
const NAME_SLOT = 2;

// One wall owning two sets, `P` and `R`. Both hold a member `Shared`; only `P` holds `N`.
const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('sdk-set-rename-conflict.ifc','2026-12-31T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,#30);
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#${WALL}=IFCWALL('0000000000000000000010',$,'Wall A',$,$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#21=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('fromP'),$);
#${SET_P}=IFCPROPERTYSET('0000000000000000000023',$,'P',$,(#20,#21));
#24=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);
#25=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('fromR'),$);
#${SET_R}=IFCPROPERTYSET('0000000000000000000026',$,'R',$,(#24,#25));
#27=IFCRELDEFINESBYPROPERTIES('0000000000000000000027',$,$,$,(#${WALL}),#${SET_P});
#28=IFCRELDEFINESBYPROPERTIES('0000000000000000000028',$,$,$,(#${WALL}),#${SET_R});
ENDSEC;
END-ISO-10303-21;
`;

async function session() {
  const model = await openModel(new TextEncoder().encode(SOURCE), { modelId: 'm', disableWorkerScan: true });
  const bim = model.bim;
  const wall = { modelId: 'm', expressId: WALL };
  const setP = { modelId: 'm', expressId: SET_P };
  /** Every set the wall shows, as sorted `Set.Member=value` rows. */
  const rows = (): string[] => bim.properties(wall)
    .flatMap((set) => set.properties.map((property) => `${set.name}.${property.name}=${String(property.value)}`))
    .sort();
  return { model, bim, wall, setP, rows };
}

function caught(run: () => void): unknown {
  try { run(); } catch (error) { return error; }
  return undefined;
}

describe('#15938 a conflicting property set rename reaches the SDK caller', () => {
  it('bim.store.setPositionalAttribute throws SetRenameConflictError and leaves the name and the edit alone', async () => {
    const { model, bim, wall, setP, rows } = await session();
    try {
      bim.mutate.setProperty(wall, 'P', 'Shared', 'edited');
      const before = rows();
      expect(before).toEqual(['P.N=a', 'P.Shared=edited', 'R.B=b', 'R.Shared=fromR']);

      const error = caught(() => bim.store.setPositionalAttribute(setP, NAME_SLOT, 'R'));

      expect(error).toBeInstanceOf(SetRenameConflictError);
      expect(error).toMatchObject({
        name: 'SetRenameConflictError',
        kind: 'property',
        setId: SET_P,
        entityId: WALL,
        oldName: 'P',
        newName: 'R',
        memberName: 'Shared',
      });
      // The refusal comes before the write: nothing moved, nothing was lost.
      expect(rows()).toEqual(before);
    } finally { model.close(); }
  });

  it('a pending deletion refuses the same rename', async () => {
    const { model, bim, wall, setP, rows } = await session();
    try {
      bim.mutate.deleteProperty(wall, 'P', 'Shared');
      const before = rows();
      expect(before).not.toContain('P.Shared=fromP');

      const error = caught(() => bim.store.setPositionalAttribute(setP, NAME_SLOT, 'R'));

      expect(error).toBeInstanceOf(SetRenameConflictError);
      expect(error).toMatchObject({ setId: SET_P, entityId: WALL, newName: 'R', memberName: 'Shared' });
      expect(rows()).toEqual(before);
    } finally { model.close(); }
  });

  it('bim.mutate.setAttribute on the set Name is refused in the same way', async () => {
    const { model, bim, wall, setP, rows } = await session();
    try {
      bim.mutate.setProperty(wall, 'P', 'Shared', 'edited');
      const before = rows();

      const error = caught(() => bim.mutate.setAttribute(setP, 'Name', 'R'));

      expect(error).toBeInstanceOf(SetRenameConflictError);
      expect(error).toMatchObject({ setId: SET_P, entityId: WALL, oldName: 'P', newName: 'R', memberName: 'Shared' });
      expect(rows()).toEqual(before);
    } finally { model.close(); }
  });

  it('after a refusal another name is accepted and the pending edit follows the set', async () => {
    const { model, bim, wall, setP, rows } = await session();
    try {
      bim.mutate.setProperty(wall, 'P', 'Shared', 'edited');
      expect(caught(() => bim.store.setPositionalAttribute(setP, NAME_SLOT, 'R'))).toBeInstanceOf(SetRenameConflictError);

      bim.store.setPositionalAttribute(setP, NAME_SLOT, 'Safety');

      expect(rows()).toEqual(['R.B=b', 'R.Shared=fromR', 'Safety.N=a', 'Safety.Shared=edited']);
    } finally { model.close(); }
  });

  it('through a host only the message crosses, as a plain error response', async () => {
    const { model, wall, setP } = await session();
    try {
      const backend = new HeadlessBackend(model.store, 'model.ifc', 'm');
      try {
        const host = new BimHost(backend);
        const call = (namespace: string, method: string, args: unknown[]) =>
          host.dispatch({ id: `${namespace}.${method}`, namespace, method, args });
        expect(call('mutate', 'setProperty', [wall, 'P', 'Shared', 'edited']).error).toBeUndefined();

        const response = call('store', 'setPositionalAttribute', [setP, NAME_SLOT, 'R']);

        expect(response.result).toBeUndefined();
        // No class, no `name`, none of the fields: a remote caller can only read the message.
        expect(Object.keys(response.error ?? {}).sort()).toEqual(['message', 'stack']);
        expect(response.error?.message).toMatch(/^Cannot rename property set "P" to "R": /);
      } finally { backend.dispose(); }
    } finally { model.close(); }
  });

  it('the same rename is accepted when no member has a pending edit', async () => {
    const { model, bim, setP, rows } = await session();
    try {
      expect(rows()).toContain('P.N=a');

      expect(caught(() => bim.store.setPositionalAttribute(setP, NAME_SLOT, 'R'))).toBeUndefined();

      // The set took the name: the wall shows nothing under `P` any more,
      // and both source (`R.N=a`) and destination (`R.B=b`) payloads are retained.
      const after = rows();
      expect(after.filter((row) => row.startsWith('P.'))).toEqual([]);
      expect(after).toContain('R.N=a');
      expect(after).toContain('R.B=b');
    } finally { model.close(); }
  });
});
