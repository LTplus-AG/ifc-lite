/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compare and the storey labels read an entity in the units of its own project
 * (#14634). The first project is in metres in every file here.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DiffEntry } from '@ifc-lite/diff';
import type { MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { levelStoreys } from '@/hooks/levelStoreys.js';
import { effectiveStoreyOption } from '@/lib/search/filter-schema-effective.js';
import type { FederatedModel } from '../../store/types.js';
import { buildEntityFingerprints, type CompareRef } from './buildFingerprints.js';
import { describeChange } from './describeChange.js';
import { worldPlacementFingerprint } from './worldPlacement.js';

const MM = 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)';
const M = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)';
/** An SI unit with a name that is not one: declared, but nobody can read it. */
const UNREADABLE = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.CUBIT.)';
const STOREY = 26, WALL = 28;

/** A storey at 4, in metres unless `first` says otherwise, in the first project. The second has `unit`, and its storey, wall width and heights are `per` as large. */
async function load(unit: string, per: number, { width = 0.2, storeyZ = 3, first = M } = {}): Promise<IfcDataStore> {
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project1aaaaaaaaaaaaa',$,'P1',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=${first};
#4=IFCBUILDINGSTOREY('0Storey1aaaaaaaaaaaaaa',$,'L1',$,$,$,$,$,.ELEMENT.,4.);
#5=IFCRELAGGREGATES('0Aggreg1aaaaaaaaaaaaaa',$,$,$,#1,(#4));
#20=IFCPROJECT('0Project2aaaaaaaaaaaaa',$,'P2',$,$,$,$,$,#21);
#21=IFCUNITASSIGNMENT((#22));
#22=${unit};
#23=IFCCARTESIANPOINT((0.,0.,${(storeyZ * per).toFixed(3)}));
#24=IFCAXIS2PLACEMENT3D(#23,$,$);
#25=IFCLOCALPLACEMENT($,#24);
#${STOREY}=IFCBUILDINGSTOREY('0Storey2aaaaaaaaaaaaaa',$,'L2',$,$,#25,$,$,.ELEMENT.,${(storeyZ * per).toFixed(3)});
#27=IFCRELAGGREGATES('0Aggreg2aaaaaaaaaaaaaa',$,$,$,#20,(#${STOREY}));
#${WALL}=IFCWALL('0Wall2aaaaaaaaaaaaaaaa',$,'W2',$,$,$,$,$,$);
#29=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Contai2aaaaaaaaaaaaaa',$,$,$,(#${WALL}),#${STOREY});
#30=IFCPROPERTYSET('0Pset2aaaaaaaaaaaaaaaa',$,'Pset_X',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(${(width * per).toFixed(3)}),$);
#32=IFCRELDEFINESBYPROPERTIES('0RelPs2aaaaaaaaaaaaaaa',$,$,$,(#${WALL}),#30);
ENDSEC;
END-ISO-10303-21;
`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
}

const wallHash = async (store: IfcDataStore) => {
  const built = await buildEntityFingerprints({
    modelId: 'A', store, meshes: [{ expressId: WALL, geometryHash: 7n } as MeshData], idOffset: 0,
  });
  return built.find((f) => f.ref.localId === WALL)?.dataHash;
};

function detail(base: IfcDataStore, head: IfcDataStore, localId: number, kind: 'data' | 'geometry') {
  const side = (modelId: string) => ({ key: 'k', ifcType: 'X', dataHash: modelId, ref: { modelId, localId, globalId: localId, meshed: false } });
  const entry: DiffEntry<CompareRef> = { key: 'k', state: 'modified', changeKinds: [kind], base: side('A'), head: side('B') };
  return describeChange(entry, new Map([
    ['A', { ifcDataStore: base, geometryResult: null } as FederatedModel],
    ['B', { ifcDataStore: head, geometryResult: null } as FederatedModel],
  ]));
}

describe('compare reads the units of the owning project (#14634)', () => {
  it('hashes one width alike in both units', async () => {
    const mm = await load(MM, 1000), m = await load(M, 1), wider = await load(M, 1, { width: 0.3 });
    const hash = await wallHash(mm);
    assert.ok(hash);
    assert.equal(await wallHash(m), hash);
    assert.notEqual(await wallHash(wider), hash);
  });

  it('explains a width whose unit can no longer be read, though its number is the same', async () => {
    const mm = await load(MM, 1000), unread = await load(UNREADABLE, 1000);
    assert.notEqual(await wallHash(unread), await wallHash(mm));
    assert.deepEqual(detail(mm, unread, WALL, 'data')?.data.map((row) => row.name), ['Width']);
  });

  it('does so with the millimetre project first', async () => {
    const hash = await wallHash(await load(M, 1));
    assert.equal(await wallHash(await load(M, 1, { first: MM })), hash);
    assert.notEqual(await wallHash(await load(M, 1, { first: MM, width: 200 })), hash);
    const [m, higher] = [await load(M, 1, { first: MM }), await load(M, 1, { first: MM, storeyZ: 5 })];
    assert.equal(worldPlacementFingerprint(m, STOREY), worldPlacementFingerprint(await load(M, 1), STOREY));
    assert.ok(Math.abs((detail(m, higher, STOREY, 'geometry')?.geometry?.movedDistance ?? 0) - 2) < 1e-9);
  });

  it('compares and measures placements in metres', async () => {
    const mm = await load(MM, 1000), m = await load(M, 1), higher = await load(MM, 1000, { storeyZ: 5 });
    const placement = worldPlacementFingerprint(mm, STOREY);
    assert.ok(placement);
    assert.equal(worldPlacementFingerprint(m, STOREY), placement);
    assert.notEqual(worldPlacementFingerprint(higher, STOREY), placement);
    assert.ok(Math.abs((detail(mm, higher, STOREY, 'geometry')?.geometry?.movedDistance ?? 0) - 2) < 1e-9);
  });
});

describe('storey heights are read in the units of the owning project (#14634)', () => {
  it('labels a storey of the second project in metres', async () => {
    const label = levelStoreys(await load(MM, 1000), 0).find((storey) => storey.name === 'L2');
    assert.ok(label);
    assert.ok(Math.abs(label.elevation - 3) < 1e-9, `elevation is ${label.elevation}`);
  });

  it('reads an edited elevation in the unit it is written in', async () => {
    const store = await load(MM, 1000);
    const view = new MutablePropertyView(store.properties, 'm');
    view.setAttribute(STOREY, 'Elevation', '3500', '3000');
    const option = effectiveStoreyOption(store, view, STOREY);
    assert.equal(option?.[0], 'L2');
    assert.ok(Math.abs((option?.[1] ?? 0) - 3.5) < 1e-9, `elevation is ${option?.[1]}`);
  });
});
