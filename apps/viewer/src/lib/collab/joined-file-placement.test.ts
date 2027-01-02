/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The IFC file someone who joined a room saves has moved elements at their real place (#14949).
 * Sharing, joining and exporting are the app's own; only the relay is left out.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { exportModelStep } from '@/lib/export/model-step-export';
import * as placementIntoFile from '@/lib/collab/placement-into-file';
import { placementPoints } from '@/lib/collab/placement-point';
import { prepareShareSeed } from '@/lib/collab/share-scope';
import { joiner, ownerShare, type RoomDoc } from '@/test/collab-room-harness';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';

type Vec3 = [number, number, number];
type Rewrite = (step: string) => string;
const SLOT = collab.modelSlotRef('m0'), WALL_PATH = `${SLOT.pathPrefix}/3cUkl32yn9qRSPvBJVyWYp`;
/** Only a model with an annotation takes its source file into the room. */
const NOTE = "#90=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#91,$);\n#91=IFCLOCALPLACEMENT(#41,#21);\nENDSEC;\nEND-ISO";
const turnedWall: Rewrite = (step) => step.replace('#55=IFCDIRECTION((1.,0.,0.));', '#55=IFCDIRECTION((0.,1.,0.));');
/** The storey's x axis points along the building's y axis. */
const turnedStorey: Rewrite = (step) => step.replace('#41=IFCLOCALPLACEMENT($,#21);', '#41=IFCLOCALPLACEMENT($,#42);\n#42=IFCAXIS2PLACEMENT3D(#22,#54,#43);\n#43=IFCDIRECTION((0.,1.,0.));');

interface Case { /** Changes the room when the joined model stands, as others do between two rebuilds. */ late?: (doc: RoomDoc) => void; scale?: 1 | 1000; rewrite?: Rewrite; /** Shared by a version that did not say along which axes moves are. */ old?: boolean; before?: () => void }

/** Share the wall, let `act` change the room, and save the file of someone who joins. */
async function joinedFile(act: (doc: RoomDoc) => void, { scale = 1, rewrite = (step) => step, old, before, late }: Case = {}) {
  await seedRectangleWall(WALL_UNITS.find((each) => each.scale === scale)!.unit, scale, (step) => rewrite(step).replace('ENDSEC;\nEND-ISO', NOTE));
  before?.();
  const { models, mutationViews } = useViewerStore.getState();
  const seed = await prepareShareSeed(models, mutationViews, WALL_MODEL, 'all');
  const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  await ownerShare(doc, blobs, seed.models, new Map([[WALL_MODEL, SLOT]]), old ? undefined : (id) => placementPoints(useViewerStore.getState(), id));
  if (old) {
    const slots = doc.getMap('models'), { movesAlong: _, ...rest } = slots.get('m0') as Record<string, unknown>;
    slots.set('m0', rest);
  }
  act(doc);
  const guest = joiner(doc, blobs, 'joined-file');
  try {
    await guest.reconstructor.reconstruct();
    const model = guest.store.state().models.values().next().value!;
    late?.(doc);
    const { content, stats } = await exportModelStep({ modelId: model.id, dataStore: model.ifcDataStore!, scheduleState: null,
      options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never });
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
    const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(text)![1];
    const [point, axis, direction] = row(/#(\d+)$/.exec(row(/IFCWALL\('3cU[^\n]*?,#(\d+),#\d+,/.exec(text)![1]))![1]).split(',')
      .map((ref) => ref === '$' ? null : row(ref.slice(1)).replace(/[()]/g, '').split(',').map(Number));
    return { point: point!, axis, direction, text, left: stats.warnings.filter((line) => line.includes('old place')), stayed: stats.warnings.filter((line) => line.includes('shared placement did not follow')) };
  } finally { guest.reconstructor.teardown(); }
}
const move = (by: Vec3, yaw = 0) => (doc: RoomDoc): void => {
  const { location, refDirection = [1, 0, 0] } = collab.getEntityPlacement(doc, WALL_PATH) ?? { location: [0, 0, 0] };
  const angle = Math.atan2(refDirection[1], refDirection[0]) + yaw;
  collab.setEntityPlacement(doc, WALL_PATH, { location: location.map((v, i) => v + by[i]) as Vec3, refDirection: [Math.cos(angle), Math.sin(angle), 0] });
};
const near = (actual: readonly number[] | null, expected: readonly number[], tolerance = 1e-6) =>
  assert.ok(actual?.length === expected.length && actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance), `${actual} is not ${expected}`);

for (const scale of [1, 1000] as const) {
  it(`a turned wall that was moved keeps its place, its turn and the unit, ${scale === 1 ? 'metres' : 'millimetres'} (#14949)`, async () => {
    const file = await joinedFile(move([1, 0, 0]), { scale, rewrite: turnedWall });
    near(file.point, [3 * scale, scale, 0]); near(file.direction, [0, 1, 0]); near(file.axis, [0, 0, 1]);
    assert.deepEqual(file.left, []);
  });

  it(`on a turned storey the wall stands where the room shows it, ${scale === 1 ? 'metres' : 'millimetres'} (#14949)`, async () => {
    const file = await joinedFile(move([1, 0, 0]), { scale, rewrite: turnedStorey });
    near(file.point, [2 * scale, 0, 0], 1e-6 * scale);
    assert.deepEqual(file.left, []);
  });
}

it('a turn adds to the one the wall has (#14949)', async () => {
  const file = await joinedFile(move([0, 0, 0], Math.PI / 4), { rewrite: turnedWall });
  near(file.point, [2, 1, 0]); near(file.direction, [-Math.SQRT1_2, Math.SQRT1_2, 0]);
});

it('a wall with a tilted axis keeps it (#14949)', async () => {
  const file = await joinedFile(move([1, 0, 0]), { rewrite: (step) => step.replace('#54=IFCDIRECTION((0.,0.,1.));', '#54=IFCDIRECTION((0.,-1.,0.));') });
  near(file.point, [3, 1, 0]); near(file.axis, [0, -1, 0]); near(file.direction, [1, 0, 0]);
});

it('a wall that was moved before the share starts from there (#14949)', async () => {
  const file = await joinedFile(move([1, 0, 0]), { before: () => { assert.ok(useViewerStore.getState().translateEntity(WALL_MODEL, WALL, [10, 0, 0]).ok); } });
  near(file.point, [13, 1, 0]);
});

it('a wall nobody moved, or that was moved back, is written as it was (#14949)', async () => {
  const placement = (text: string) => text.split('\n').filter((row) => /^#5\d=/.test(row));
  const untouched = await joinedFile(() => {}, { rewrite: turnedWall });
  near(untouched.point, [2, 1, 0]); near(untouched.direction, [0, 1, 0]);
  for (const old of [false, true]) {
    const back = await joinedFile((doc) => { move([1, 0, 0])(doc); move([-1, 0, 0])(doc); }, { rewrite: (step) => turnedStorey(turnedWall(step)), old });
    assert.deepEqual(placement(back.text), placement(untouched.text));
    assert.deepEqual(back.left, []);
  }
});

it('a room shared by an older version is read where its moves are clear, and says so where not (#14949)', async () => {
  near((await joinedFile(move([1, 0, 0]), { old: true, rewrite: turnedWall })).point, [3, 1, 0]);
  const unclear = await joinedFile(move([1, 0, 0]), { old: true, rewrite: turnedStorey });
  near(unclear.point, [2, 1, 0]);
  assert.equal(unclear.left.length, 1);
  assert.match(unclear.left[0], /W \(#50\)/);
});

it('a wall that shares its placement splits cleanly in the joined export while leaving the sibling untouched (#15403)', async () => {
  const file = await joinedFile(move([1, 0, 0]), { rewrite: (step) => step.replace('ENDSEC;\nEND-ISO', "#92=IFCWALL('1cUkl32yn9qRSPvBJVyWYp',$,'W2',$,$,#51,#80,$,.STANDARD.);\nENDSEC;\nEND-ISO") });
  near(file.point, [3, 1, 0]);
  assert.deepEqual(file.left, []);
  const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(file.text)![1];
  const [w2PtRef] = row(/#(\d+)$/.exec(row(/IFCWALL\('1cU[^\n]*?,#(\d+),#\d+,/.exec(file.text)![1]))![1]).split(',');
  near(row(w2PtRef.slice(1)).replace(/[()]/g, '').split(',').map(Number), [2, 1, 0]);
});

const AMBIGUOUS_SHARED_LP = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#92=IFCWALL('1cUkl32yn9qRSPvBJVyWYp',$,'W2',$,$,#51,#80,$,.STANDARD.);
#93=IFCOPENINGELEMENT('2cUkl32yn9qRSPvBJVyWYq',$,'Op',$,$,#94,$,$,.OPENING.);
#94=IFCLOCALPLACEMENT(#51,#21);
#95=IFCRELVOIDSELEMENT('3cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,#93);
#96=IFCBUILDINGELEMENTPROXY('4cUkl32yn9qRSPvBJVyWYs',$,'Pipe',$,$,#97,$,$,$);
#97=IFCLOCALPLACEMENT(#94,#21);
ENDSEC;
END-ISO`);

it('a wall whose shared placement has ambiguous child ownership stays where it was and is named (#14949, #15403)', async () => {
  const file = await joinedFile(move([1, 0, 0]), { rewrite: AMBIGUOUS_SHARED_LP });
  near(file.point, [2, 1, 0]);
  assert.match(file.left.join(), /W \(#50\)/);
});

it('the export names an element by the name it has in the room (#14949)', async () => {
  const file = await joinedFile((doc) => { move([1, 0, 0])(doc); collab.setAttribute(doc, WALL_PATH, 'bsi::ifc::prop::Name', 'Core wall'); },
    { rewrite: AMBIGUOUS_SHARED_LP });
  assert.match(file.left.join(), /Core wall \(#50\)/);
});

it('the export has what the room holds at that moment, not what it held when the model was last rebuilt (#14949)', async () => {
  const file = await joinedFile(move([1, 0, 0]), { late: (doc) => {
    move([0, 2, 0], Math.PI / 2)(doc);
    collab.setAttribute(doc, WALL_PATH, 'bsi::ifc::prop::Name', 'Core wall');
    collab.setPropertyValue(doc, WALL_PATH, 'Pset_WallCommon', 'FireRating', { type: 'IfcLabel', value: 'REI 90' });
    collab.setQuantityValue(doc, WALL_PATH, 'Qto_WallBaseQuantities', 'Length', 4, { type: 'IfcQuantityLength' });
  } });
  near(file.point, [3, 3, 0]); near(file.direction, [0, 1, 0]);
  assert.match(file.text, /IFCWALL\('3cUkl32yn9qRSPvBJVyWYp',[^,]*,'Core wall'/);
  assert.match(file.text, /'FireRating',\$,IFCLABEL\('REI 90'\)/);
  assert.match(file.text, /IFCQUANTITYLENGTH\('Length',[^\n]*4\./);
});

for (const [what, late] of [
  ['added', (doc: RoomDoc) => collab.createEntity(doc, `${SLOT.pathPrefix}/1cUkl32yn9qRSPvBJVyWYp`, { ifcClass: 'IfcWall' })],
  ['deleted', (doc: RoomDoc) => collab.deleteEntity(doc, WALL_PATH)],
] as const) it(`the export refuses while an element that was ${what} is not in the model yet (#14949)`, async () => {
  await assert.rejects(joinedFile(() => {}, { late: (doc) => { late(doc); } }), (error: Error & { reason?: string }) => error.reason === 'roomMoved');
});

it('a turn in a room that does not say what it goes about is left out and named (#14949)', async () => {
  const file = await joinedFile(move([0, 0, 0], Math.PI / 2), { old: true });
  near(file.point, [2, 1, 0]); near(file.direction, [1, 0, 0]);
  assert.match(file.left.join(), /W \(#50\)/);
});

it('a child moved in a room whose parent was turned is flagged instead of silently disagreeing (#14949)', async () => {
  const storeyPath = `${SLOT.pathPrefix}/2hQBAVPOr5VxhS3Jl0O47h`;
  const file = await joinedFile((doc) => {
    move([1, 0, 0])(doc);
    collab.setEntityPlacement(doc, storeyPath, { location: [0, 0, 0], refDirection: [0, 1, 0] });
  });
  near(file.point, [2, 1, 0]);
  assert.match(file.left.join(), /W \(#50\)/);
  const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(file.text)![1];
  const [, , storeyDirRef] = row(/#(\d+)$/.exec(row(/IFCBUILDINGSTOREY\('2hQB[^\n]*?,#(\d+),/.exec(file.text)![1]))![1]).split(',');
  near(row(storeyDirRef.slice(1)).replace(/[()]/g, '').split(',').map(Number), [0, 1, 0]);
});

it('joined export keeps pure-translation owner+part sharers commutative in both line orders, and omits ancestor-turn + part-move in both orders (#15403)', async () => {
  const partGuid = '5cUkl32yn9qRSPvBJVyWYt';
  const partPath = `${SLOT.pathPrefix}/${partGuid}`;
  const moveBoth = (doc: RoomDoc) => {
    move([1, 0, 0])(doc);
    collab.setEntityPlacement(doc, partPath, { location: [0.5, 0, 0] });
  };
  const turnOwnerMovePart = (doc: RoomDoc) => {
    move([0, 0, 0], Math.PI / 2)(doc);
    collab.setEntityPlacement(doc, partPath, { location: [0.5, 0, 0] });
  };
  for (const [kind, makeRewrite] of [
    ['IfcRelAggregates part', (partFirst: boolean) => (step: string) => {
      const partLine = `#92=IFCBUILDINGELEMENTPART('${partGuid}',$,'Part',$,$,#51,#80,$,$);`;
      const relLine = `#93=IFCRELAGGREGATES('5dUkl32yn9qRSPvBJVyWYu',$,$,$,#50,(#92));`;
      const withPart = partFirst
        ? step.replace('#50=IFCWALL', `${partLine}\n#50=IFCWALL`)
        : step.replace('ENDSEC;\nEND-ISO', `${partLine}\nENDSEC;\nEND-ISO`);
      return withPart.replace('ENDSEC;\nEND-ISO', `${relLine}\nENDSEC;\nEND-ISO`);
    }],
    ['IfcRelVoidsElement opening', (partFirst: boolean) => (step: string) => {
      const openLine = `#92=IFCOPENINGELEMENT('${partGuid}',$,'Open',$,$,#51,#80,$,.OPENING.);`;
      const relLine = `#93=IFCRELVOIDSELEMENT('5eUkl32yn9qRSPvBJVyWYv',$,$,$,#50,#92);`;
      const withOpen = partFirst
        ? step.replace('#50=IFCWALL', `${openLine}\n#50=IFCWALL`)
        : step.replace('ENDSEC;\nEND-ISO', `${openLine}\nENDSEC;\nEND-ISO`);
      return withOpen.replace('ENDSEC;\nEND-ISO', `${relLine}\nENDSEC;\nEND-ISO`);
    }],
  ] as const) {
    for (const partFirst of [true, false]) {
      // Pure translations commute: wall ends at [3, 1, 0] and part hangs under wall's LP with local [0.5, 0, 0] -> world [3.5, 1, 0].
      const file = await joinedFile(moveBoth, { rewrite: makeRewrite(partFirst) });
      assert.deepEqual(file.left, [], `${kind} pure translation partFirst=${partFirst} has no omissions`);
      near(file.point, [3, 1, 0]);
      const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(file.text)![1];
      const wallLp = /IFCWALL\('3cUkl[^)]*?#(\d+),#80/.exec(file.text)![1];
      const partLp = /'5cUkl32yn9qRSPvBJVyWYt'[^)]*?#(\d+),#80/.exec(file.text)![1];
      const [partRelTo, partAxis] = row(partLp).split(',');
      assert.equal(partRelTo, `#${wallLp}`, `${kind} partFirst=${partFirst}: part LP hangs under wall LP`);
      const partPt = /^#(\d+)/.exec(row(partAxis.slice(1)))![1];
      near(row(partPt).replace(/[()]/g, '').split(',').map(Number), [0.5, 0, 0]);

      // Ancestor turn + part move does NOT commute: both stay at x=2 and both are named regardless of line order.
      const turned = await joinedFile(turnOwnerMovePart, { rewrite: makeRewrite(partFirst) });
      near(turned.point, [2, 1, 0]);
      assert.match(turned.left.join(), /W \(#50\)/, `${kind} turned partFirst=${partFirst} names wall`);
      assert.match(turned.left.join(), /\(#92\)/, `${kind} turned partFirst=${partFirst} names child`);
    }
  }

  // Unrelated strangers on the same IfcLocalPlacement both split cleanly in BOTH line orders.
  for (const strangerFirst of [true, false]) {
    const rewrite = (step: string) => {
      const line = `#92=IFCWALL('${partGuid}',$,'Stranger',$,$,#51,#80,$,.STANDARD.);`;
      return strangerFirst
        ? step.replace('#50=IFCWALL', `${line}\n#50=IFCWALL`)
        : step.replace('ENDSEC;\nEND-ISO', `${line}\nENDSEC;\nEND-ISO`);
    };
    const file = await joinedFile(moveBoth, { rewrite });
    assert.deepEqual(file.left, [], `strangerFirst=${strangerFirst}`);
    near(file.point, [3, 1, 0]);
    const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(file.text)![1];
    const lp = /IFCWALL\('5cUkl[^)]*?#(\d+),#80/.exec(file.text)![1];
    const axis = /#(\d+)$/.exec(row(lp))![1];
    const pt = /^#(\d+)/.exec(row(axis))![1];
    near(row(pt).replace(/[()]/g, '').split(',').map(Number), [2.5, 1, 0]);
  }
});

it('joined export omits a moved child of a turned shared-LP ancestor in both line orders (#15403)', async () => {
  const partGuid = '6cUkl32yn9qRSPvBJVyWYw';
  const partPath = `${SLOT.pathPrefix}/${partGuid}`;
  const turnAAndMoveC = (doc: RoomDoc) => {
    move([0, 0, 0], Math.PI / 2)(doc);
    collab.setEntityPlacement(doc, partPath, { location: [0.5, 0, 0] });
  };
  for (const wallFirst of [true, false]) {
    const rewrite = (step: string) => {
      const partLines = [
        `#92=IFCBUILDINGELEMENTPART('${partGuid}',$,'PartC',$,$,#93,#80,$,$);`,
        `#93=IFCLOCALPLACEMENT(#51,#95);`,
        `#95=IFCAXIS2PLACEMENT3D(#96,#54,#55);`,
        `#96=IFCCARTESIANPOINT((0.,0.,0.));`,
        `#94=IFCWALL('6dUkl32yn9qRSPvBJVyWYx',$,'StrangerB',$,$,#51,#80,$,.STANDARD.);`,
        `#97=IFCRELAGGREGATES('6eUkl32yn9qRSPvBJVyWYy',$,$,$,#50,(#92));`,
      ].join('\n');
      return wallFirst
        ? step.replace('ENDSEC;\nEND-ISO', `${partLines}\nENDSEC;\nEND-ISO`)
        : step.replace('#50=IFCWALL', `${partLines}\n#50=IFCWALL`);
    };
    const file = await joinedFile(turnAAndMoveC, { rewrite });
    assert.match(file.left.join(), /PartC \(#92\)/, `wallFirst=${wallFirst}: PartC must be omitted and named`);
    const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(file.text)![1];
    const lp = /IFCBUILDINGELEMENTPART\('6cUkl[^)]*?#(\d+),#80/.exec(file.text)![1];
    const axis = /#(\d+)$/.exec(row(lp))![1];
    const pt = /^#(\d+)/.exec(row(axis))![1];
    near(row(pt).replace(/[()]/g, '').split(',').map(Number), [0, 0, 0]);
  }
});

it('joined export splits unrelated sharers in any order, keeps unowned relative followers on #51, and warns about them (#15403)', async () => {
  const strangerGuid = '7cUkl32yn9qRSPvBJVyWYz';
  const strangerPath = `${SLOT.pathPrefix}/${strangerGuid}`;
  const moveBothSharers = (doc: RoomDoc) => {
    collab.setEntityPlacement(doc, strangerPath, { location: [0, 0, -5] });
    move([1, 0, 0])(doc);
  };
  for (const wallFirst of [true, false]) {
    const rewrite = (step: string) => {
      const strangerLine = `#95=IFCWALL('${strangerGuid}',$,'Stranger95',$,$,#51,#80,$,.STANDARD.);`;
      const followerLines = [
        `#96=IFCFURNISHINGELEMENT('7dUkl32yn9qRSPvBJVyWY0',$,'Follower96',$,$,#97,#80,$);`,
        `#97=IFCLOCALPLACEMENT(#51,#98);`,
        `#98=IFCAXIS2PLACEMENT3D(#99,#54,#55);`,
        `#99=IFCCARTESIANPOINT((0.,0.,0.));`,
      ].join('\n');
      const withStranger = wallFirst
        ? step.replace('ENDSEC;\nEND-ISO', `${strangerLine}\nENDSEC;\nEND-ISO`)
        : step.replace('#50=IFCWALL', `${strangerLine}\n#50=IFCWALL`);
      return withStranger.replace('ENDSEC;\nEND-ISO', `${followerLines}\nENDSEC;\nEND-ISO`);
    };
    const file = await joinedFile(moveBothSharers, { rewrite });
    // Both sharers move cleanly in both line orders, #97 stays on untouched #51, and Follower96 (#96) is reported in stayed warnings.
    assert.deepEqual(file.left, [], `wallFirst=${wallFirst}: no omitted moves`);
    near(file.point, [3, 1, 0]);
    const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(file.text)![1];
    const lp95 = /IFCWALL\('7cUkl[^)]*?#(\d+),#80/.exec(file.text)![1];
    const pt95 = /^#(\d+)/.exec(row(/#(\d+)$/.exec(row(lp95))![1]))![1];
    near(row(pt95).replace(/[()]/g, '').split(',').map(Number), [2, 1, -5]);
    assert.match(file.text, /^#97=IFCLOCALPLACEMENT\(#51,#98\);/m, `wallFirst=${wallFirst}: follower stays on #51`);
    assert.match(file.text, /^#53=IFCCARTESIANPOINT\(\(2\.,1\.,0\.\)\);/m, `wallFirst=${wallFirst}: original #51 point untouched`);
    assert.match(file.stayed.join(), /Follower96 \(#96\)/, `wallFirst=${wallFirst}: warns about unowned follower #96`);
  }

  // Moving only one of the two sharers splits cleanly, keeps #96 on #51, and warns about #96.
  const onlyStrangerMoved = await joinedFile(
    (doc) => collab.setEntityPlacement(doc, strangerPath, { location: [0, 0, -5] }),
    {
      rewrite: (step) => step.replace('ENDSEC;\nEND-ISO', [
        `#95=IFCWALL('${strangerGuid}',$,'Stranger95',$,$,#51,#80,$,.STANDARD.);`,
        `#96=IFCFURNISHINGELEMENT('7dUkl32yn9qRSPvBJVyWY0',$,'Follower96',$,$,#97,#80,$);`,
        `#97=IFCLOCALPLACEMENT(#51,#98);`,
        `#98=IFCAXIS2PLACEMENT3D(#99,#54,#55);`,
        `#99=IFCCARTESIANPOINT((0.,0.,0.));`,
        'ENDSEC;\nEND-ISO',
      ].join('\n')),
    },
  );
  assert.deepEqual(onlyStrangerMoved.left, []);
  near(onlyStrangerMoved.point, [2, 1, 0]);
  assert.match(onlyStrangerMoved.text, /^#97=IFCLOCALPLACEMENT\(#51,#98\);/m);
  assert.match(onlyStrangerMoved.stayed.join(), /Follower96 \(#96\)/);

  // If the unowned follower (#96) has its own room move, do not emit a false "stayed in place" warning (written or omitted).
  const followerPath = `${SLOT.pathPrefix}/7dUkl32yn9qRSPvBJVyWY0`;
  const withFollowerRewrite = (step: string) => step.replace('ENDSEC;\nEND-ISO', [
    `#95=IFCWALL('${strangerGuid}',$,'Stranger95',$,$,#51,#80,$,.STANDARD.);`,
    `#96=IFCFURNISHINGELEMENT('7dUkl32yn9qRSPvBJVyWY0',$,'Follower96',$,$,#97,#80,$);`,
    `#97=IFCLOCALPLACEMENT(#51,#98);`,
    `#98=IFCAXIS2PLACEMENT3D(#99,#54,#55);`,
    `#99=IFCCARTESIANPOINT((0.,0.,0.));`,
    'ENDSEC;\nEND-ISO',
  ].join('\n'));
  const bothWallAndFollowerMoved = await joinedFile(
    (doc) => { move([1, 0, 0])(doc); collab.setEntityPlacement(doc, followerPath, { location: [0.25, 0, 0] }); },
    { rewrite: withFollowerRewrite },
  );
  assert.deepEqual(bothWallAndFollowerMoved.left, []);
  assert.match(bothWallAndFollowerMoved.stayed.join(), /did not follow.*Follower96 \(#96\)/, 'follower with its own move still gets truthful did-not-follow warning');
  const wallTurnedFollowerMoved = await joinedFile(
    (doc) => { move([0, 0, 0], Math.PI / 2)(doc); collab.setEntityPlacement(doc, followerPath, { location: [0.25, 0, 0] }); },
    { rewrite: withFollowerRewrite },
  );
  assert.match(wallTurnedFollowerMoved.left.join(), /Follower96 \(#96\)/);
  assert.deepEqual(wallTurnedFollowerMoved.stayed, [], 'omitted follower is not duplicated in stayed warning');

  // If both sharers moved and the only relative child is OWNED by #50 (no unowned follower), both split cleanly with 0 warnings.
  for (const wallFirst of [true, false]) {
    const rewrite = (step: string) => {
      const strangerLine = `#95=IFCWALL('${strangerGuid}',$,'Stranger95',$,$,#51,#80,$,.STANDARD.);`;
      const ownedOpenLines = [
        `#96=IFCOPENINGELEMENT('7eUkl32yn9qRSPvBJVyWY1',$,'OwnedOpen',$,$,#97,#80,$,.OPENING.);`,
        `#97=IFCLOCALPLACEMENT(#51,#98);`,
        `#98=IFCAXIS2PLACEMENT3D(#99,#54,#55);`,
        `#99=IFCCARTESIANPOINT((0.,0.,0.));`,
        `#100=IFCRELVOIDSELEMENT('7fUkl32yn9qRSPvBJVyWY2',$,$,$,#50,#96);`,
      ].join('\n');
      const withStranger = wallFirst
        ? step.replace('ENDSEC;\nEND-ISO', `${strangerLine}\nENDSEC;\nEND-ISO`)
        : step.replace('#50=IFCWALL', `${strangerLine}\n#50=IFCWALL`);
      return withStranger.replace('ENDSEC;\nEND-ISO', `${ownedOpenLines}\nENDSEC;\nEND-ISO`);
    };
    const file = await joinedFile(moveBothSharers, { rewrite });
    assert.deepEqual(file.left, [], `owned-only wallFirst=${wallFirst}: no omitted warning`);
    assert.deepEqual(file.stayed, [], `owned-only wallFirst=${wallFirst}: no stayed-follower warning`);
    near(file.point, [3, 1, 0]);
    const wallLp = /#50=IFCWALL\([^)]*?#(\d+),#80/.exec(file.text)![1];
    assert.match(file.text, new RegExp(`^#97=IFCLOCALPLACEMENT\\(#${wallLp},#98\\);`, 'm'),
      `owned-only wallFirst=${wallFirst}: owned opening follows #50`);
  }
});

it('joined export omits competing-parent sharers independent of line order even when one competing parent is stationary, and handles 2,000 unrelated sharers in linear time (#15403)', async () => {
  const parent2Guid = '8cUkl32yn9qRSPvBJVyWY1';
  const childGuid = '8dUkl32yn9qRSPvBJVyWY2';
  const parent2Path = `${SLOT.pathPrefix}/${parent2Guid}`;
  const childPath = `${SLOT.pathPrefix}/${childGuid}`;
  const line50 = "#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'W',$,$,#51,#80,$,.STANDARD.);";
  const line155 = `#155=IFCWALL('${parent2Guid}',$,'Parent2',$,$,#51,#80,$,.STANDARD.);`;
  const line175 = `#175=IFCBUILDINGELEMENTPART('${childGuid}',$,'SharedPart',$,$,#51,#80,$,$);`;
  const rels = [
    "#195=IFCRELAGGREGATES('8eUkl32yn9qRSPvBJVyWY3',$,$,$,#50,(#175));",
    "#196=IFCRELAGGREGATES('8fUkl32yn9qRSPvBJVyWY4',$,$,$,#155,(#175));",
  ].join('\n');
  const perms: ReadonlyArray<readonly [string, string, string]> = [
    [line50, line155, line175],
    [line50, line175, line155],
    [line155, line50, line175],
    [line155, line175, line50],
    [line175, line50, line155],
    [line175, line155, line50],
  ];
  const makeRewrite = (order: readonly [string, string, string]) => (step: string) => step
    .replace(line50, order.join('\n'))
    .replace('ENDSEC;\nEND-ISO', `${rels}\nENDSEC;\nEND-ISO`);

  // 1. Only #50 and #175 moved (#155 stationary): EVERY STEP line order must omit both #50 and #175 identically.
  const move50And175 = (doc: RoomDoc) => {
    move([1, 0, 0])(doc);
    collab.setEntityPlacement(doc, childPath, { location: [0.5, 0, 0] });
  };
  for (const [idx, order] of perms.entries()) {
    const file = await joinedFile(move50And175, { rewrite: makeRewrite(order) });
    near(file.point, [2, 1, 0]);
    assert.match(file.left.join(), /W \(#50\)/, `perm=${idx} stationary #155 names #50`);
    assert.match(file.left.join(), /SharedPart \(#175\)/, `perm=${idx} stationary #155 names #175`);
    assert.doesNotMatch(file.left.join(), /Parent2 \(#155\)/, `perm=${idx} stationary #155 not named`);
  }

  // 2. All three (#50, #155, #175) moved: EVERY permutation omits all three identically.
  const moveAllThree = (doc: RoomDoc) => {
    move50And175(doc);
    collab.setEntityPlacement(doc, parent2Path, { location: [0, 0, -2] });
  };
  for (const [idx, order] of perms.entries()) {
    const file = await joinedFile(moveAllThree, { rewrite: makeRewrite(order) });
    near(file.point, [2, 1, 0]);
    assert.match(file.left.join(), /W \(#50\)/, `all3 perm=${idx} names #50`);
    assert.match(file.left.join(), /Parent2 \(#155\)/, `all3 perm=${idx} names #155`);
    assert.match(file.left.join(), /SharedPart \(#175\)/, `all3 perm=${idx} names #175`);
  }

  // 3. Work-count check: 2,000 unrelated changed sharers on one LP must finish in O(N) Set lookups (not O(N^3)).
  const wallLines: string[] = [];
  const ownerIds = new Map<number, number>();
  const placements = new Map<number, { location: [number, number, number] }>();
  const baselines = new Map<number, { location: [number, number, number] }>();
  for (let i = 0; i < 2000; i++) {
    const id = 100 + i;
    wallLines.push(`#${id}=IFCWALL('9${String(i).padStart(4, '0')}kl32yn9qRSPvBJVyW',$,'W${i}',$,$,#51,$,$,.STANDARD.);`);
    ownerIds.set(id, id);
    placements.set(id, { location: [1, 0, 0] });
    baselines.set(id, { location: [0, 0, 0] });
  }
  const bigStep = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#20),#30);\n#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);\n#21=IFCAXIS2PLACEMENT3D(#22,$,$);\n#22=IFCCARTESIANPOINT((0.,0.,0.));\n#30=IFCUNITASSIGNMENT((#31));\n#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#51=IFCLOCALPLACEMENT($,#21);\n${wallLines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`;
  const bytes = new TextEncoder().encode(bigStep);
  const bigStore = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { disableWorkerScan: true });
  const bigView = new MutablePropertyView(bigStore.properties ?? null, 'big');
  const bigEditor = new StoreEditor(bigStore, bigView);
  let setHasCalls = 0;
  const origSetHas = Set.prototype.has;
  Set.prototype.has = function (...args: Parameters<typeof origSetHas>) {
    setHasCalls++;
    return origSetHas.apply(this, args);
  };
  try {
    const conflicts = placementIntoFile.conflictingSharedCoOwners({ dataStore: bigStore, ownerIds, placements, baselines }, bigView, bigEditor);
    assert.equal(conflicts.size, 0, '2,000 unrelated sharers have 0 conflicts');
    // Direct ownership lookup stays O(N) (~60k Set.has calls = 30*N vs ~4B for O(N^3)).
    assert.ok(setHasCalls < 200_000, `expected linear Set.has work (< 200,000), got ${setHasCalls}`);
  } finally {
    Set.prototype.has = origSetHas;
  }

  // 4. Work-count check: a 2,000-node linear IfcRelAggregates chain on one LP with 2 edits must also stay linear
  //    (pair enumeration over ancestors would visit C(2000, 3) ~= 1.33 billion pairs).
  const chainWalls: string[] = [];
  const chainRels: string[] = [];
  const chainOwnerIds = new Map<number, number>();
  const chainPlacements = new Map<number, { location: [number, number, number]; refDirection?: [number, number, number] }>();
  const chainBaselines = new Map<number, { location: [number, number, number]; refDirection?: [number, number, number] }>();
  for (let i = 0; i < 2000; i++) {
    const id = 100 + i;
    chainWalls.push(`#${id}=IFCWALL('8${String(i).padStart(4, '0')}kl32yn9qRSPvBJVyW',$,'C${i}',$,$,#51,$,$,.STANDARD.);`);
    if (i > 0) {
      const relId = 5000 + i;
      chainRels.push(`#${relId}=IFCRELAGGREGATES('7${String(i).padStart(4, '0')}kl32yn9qRSPvBJVyW',$,$,$,#${id - 1},(#${id}));`);
    }
  }
  chainOwnerIds.set(100, 100);
  chainOwnerIds.set(2099, 2099);
  chainPlacements.set(100, { location: [1, 0, 0] });
  chainPlacements.set(2099, { location: [2, 0, 0] });
  chainBaselines.set(100, { location: [0, 0, 0] });
  chainBaselines.set(2099, { location: [0, 0, 0] });
  const chainStep = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#20),#30);\n#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);\n#21=IFCAXIS2PLACEMENT3D(#22,$,$);\n#22=IFCCARTESIANPOINT((0.,0.,0.));\n#30=IFCUNITASSIGNMENT((#31));\n#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#51=IFCLOCALPLACEMENT($,#21);\n${chainWalls.join('\n')}\n${chainRels.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`;
  const chainBytes = new TextEncoder().encode(chainStep);
  const chainStore = await new IfcParser().parseColumnar(chainBytes.buffer.slice(chainBytes.byteOffset, chainBytes.byteOffset + chainBytes.byteLength) as ArrayBuffer, { disableWorkerScan: true });
  const chainView = new MutablePropertyView(chainStore.properties ?? null, 'chain');
  const chainEditor = new StoreEditor(chainStore, chainView);
  let chainSetHas = 0;
  Set.prototype.has = function (...args: Parameters<typeof origSetHas>) {
    chainSetHas++;
    return origSetHas.apply(this, args);
  };
  try {
    const pureMoves = placementIntoFile.conflictingSharedCoOwners(
      { dataStore: chainStore, ownerIds: chainOwnerIds, placements: chainPlacements, baselines: chainBaselines },
      chainView, chainEditor,
    );
    assert.equal(pureMoves.size, 0, 'linear chain with pure translations has 0 conflicts');
    assert.ok(chainSetHas < 200_000, `expected linear chain Set.has work (< 200,000), got ${chainSetHas}`);

    // Turning the chain root (#100) while moving the leaf (#2099) still detects the turned-ancestor conflict.
    chainPlacements.set(100, { location: [1, 0, 0], refDirection: [0, 1, 0] });
    const turnedConflict = placementIntoFile.conflictingSharedCoOwners(
      { dataStore: chainStore, ownerIds: chainOwnerIds, placements: chainPlacements, baselines: chainBaselines },
      chainView, chainEditor,
    );
    assert.deepEqual([...turnedConflict].sort((a, b) => a - b), [100, 2099], 'linear chain detects turned ancestor + moved leaf');
  } finally {
    Set.prototype.has = origSetHas;
  }
});
