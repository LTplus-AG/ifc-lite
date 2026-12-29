/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14996 combinatorial STEP export parity matrix across shared rooms:
 *
 * File properties (14 rows — every numeric kind both with `#31` mm and without `$`):
 *   PlainRealU/PlainReal, PlainIntU/PlainInt, LenU/Len, RatioU/Ratio, PosLenU/PosLen,
 *   LabelP, IdentP, BoolP, BlankU (`$,#31`).
 *
 * Edits (6 kinds, plain panel-style writes without explicit dataType):
 *   whole (48, Integer), decimal (3.5, Real), outOfRange (-1 for PosLen/others, 50 for Ratio, Real),
 *   text ('hello', String), bool (false, Boolean), empty (null, String).
 *
 * Directions (2):
 *   owner edits -> compare owner STEP vs participant STEP vs local non-room STEP
 *   participant edits -> compare participant STEP vs owner STEP vs local non-room STEP
 *
 * Every cell asserts identical exported STEP `(nominalToken, unitToken)` across all three exports,
 * except explicitly named cells with documented pre-existing `main` room wire-format reasons.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

register('../../test/collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, type PropertyValue } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { entityForPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';
import { roomStepExportSource } from './room-step-export.js';

const SLOT = roomSlotRef(0);
const WALL = '0wall00000000000000000';
const STOREY = '0storey000000000000000';
const PSET = 'Pset_Matrix';

const FILE_PROPS = [
  ['PlainRealU', 'IFCREAL(45.)', '#31'],
  ['PlainReal', 'IFCREAL(45.)', '$'],
  ['PlainIntU', 'IFCINTEGER(3)', '#31'],
  ['PlainInt', 'IFCINTEGER(3)', '$'],
  ['LenU', 'IFCLENGTHMEASURE(42.)', '#31'],
  ['Len', 'IFCLENGTHMEASURE(42.)', '$'],
  ['RatioU', 'IFCNORMALISEDRATIOMEASURE(0.5)', '#31'],
  ['Ratio', 'IFCNORMALISEDRATIOMEASURE(0.5)', '$'],
  ['PosLenU', 'IFCPOSITIVELENGTHMEASURE(5.)', '#31'],
  ['PosLen', 'IFCPOSITIVELENGTHMEASURE(5.)', '$'],
  ['LabelP', "IFCLABEL('x')", '$'],
  ['IdentP', "IFCIDENTIFIER('id0')", '$'],
  ['BoolP', 'IFCBOOLEAN(.T.)', '$'],
  ['BlankU', '$', '#31'],
] as const;

type PropName = (typeof FILE_PROPS)[number][0];

const PROP_IDS = FILE_PROPS.map((_, i) => `#${100 + i}`).join(',');
const PROP_LINES = FILE_PROPS.map(([name, val, unit], i) => `#${100 + i}=IFCPROPERTYSINGLEVALUE('${name}',$,${val},${unit});`);

const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('room-matrix.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#9=IFCUNITASSIGNMENT((#8));',
  '#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  '#20=IFCLOCALPLACEMENT($,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  `#50=IFCWALL('${WALL}',$,'Wall','As drawn','Type A',$,$,$,$);`,
  `#60=IFCPROPERTYSET('0pset00000000000000000',$,'${PSET}',$,(${PROP_IDS}));`,
  ...PROP_LINES,
  "#62=IFCRELDEFINESBYPROPERTIES('0reldef000000000000000',$,$,$,(#50),#60);",
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

const hook = globalThis as { __collabSessionCreated?: (session: CollabSession) => void };
const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
const path = (guid: string) => roomSlotPath(SLOT, guid);
let rooms = 0;

const parse = (text: string) =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).slice().buffer as ArrayBuffer, { disableWorkerScan: true });

/** Extract `(nominalToken, unitToken)` from the exported STEP line for `propName`. */
function exportedPair(stepText: string, propName: string): string {
  const prefix = `IFCPROPERTYSINGLEVALUE('${propName}',$,`;
  const line = stepText.split('\n').find((l) => l.includes(prefix));
  assert.ok(line, `missing ${propName} in STEP export`);
  const body = line.slice(line.indexOf(prefix) + prefix.length);
  assert.ok(body.endsWith(');'), `unexpected line ending for ${propName}: ${line}`);
  return body.slice(0, -2);
}

async function seedRoom() {
  const ownerStore = await parse(STEP);
  const doc: RoomDoc = collab.createCollabDoc();
  const blobs = await collab.createIndexedDbBlobStore(); // where a joining viewer looks for the file
  registerStoreSlot(ownerStore, SLOT);
  await ownerShare(doc, blobs, [{
    modelId: 'owner', name: 'room-matrix.ifc', store: ownerStore, isIfcx: false, meshes: [], idOffset: 0,
    schemaVersion: 'IFC4', fileName: 'room-matrix.ifc', portableStepSource: new TextEncoder().encode(STEP),
  }], new Map([['owner', SLOT]]));
  return { doc, ownerStore };
}

async function startPeer(seeded: RoomDoc, ownerStore?: IfcDataStore) {
  state().stopCollab();
  useViewerStore.setState(initial, true);
  let session!: CollabSession;
  hook.__collabSessionCreated = (created) => {
    session = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(seeded));
  };
  await state().startCollab({ roomId: `matrix-${++rooms}`, role: 'editor' });
  if (ownerStore) {
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('owner'), ifcDataStore: ownerStore }),
      collabRoomModels: new Map([['owner', SLOT]]),
    });
  }
  const modelId = [...state().collabRoomModels.keys()][0];
  assert.ok(modelId, 'joined room model');
  modelEditTarget(state(), modelId);
  useViewerStore.setState({ editEnabled: true });
  const store = state().models.get(modelId)!.ifcDataStore!;
  const wallId = entityForPath(store, path(WALL))!;
  return { doc: session.doc as RoomDoc, modelId, store, wallId };
}

function exportStep(store: IfcDataStore, view: MutablePropertyView | null | undefined): string {
  return new TextDecoder().decode(
    new StepExporter(store, view ?? undefined).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
  );
}

function exportParticipantStep(store: IfcDataStore, view: MutablePropertyView | null | undefined, modelId: string): string {
  const source = roomStepExportSource(store, view ?? undefined, modelId);
  assert.ok(source, 'participant has portable STEP source');
  return exportStep(source.dataStore, source.mutationView);
}

interface EditSpec {
  readonly id: string;
  readonly forProp: (prop: PropName) => { value: PropertyValue; valueType: PropertyValueType };
}

const EDITS: readonly EditSpec[] = [
  { id: 'whole', forProp: () => ({ value: 48, valueType: PropertyValueType.Integer }) },
  { id: 'decimal', forProp: () => ({ value: 3.5, valueType: PropertyValueType.Real }) },
  {
    id: 'outOfRange',
    forProp: (prop) => ({ value: prop === 'RatioU' || prop === 'Ratio' ? 50 : -1, valueType: PropertyValueType.Real }),
  },
  { id: 'textLabel', forProp: () => ({ value: 'hello', valueType: PropertyValueType.Label }) },
  { id: 'text', forProp: () => ({ value: 'hello', valueType: PropertyValueType.String }) },
  { id: 'bool', forProp: () => ({ value: false, valueType: PropertyValueType.Boolean }) },
  { id: 'empty', forProp: () => ({ value: null, valueType: PropertyValueType.String }) },
];

/**
 * Known pre-existing `main` wire-format exception (value and unit still match on every cell):
 * `PROPERTY_TYPE_NAMES[PropertyValueType.String]` is `'IfcText'` (`packages/ifcx/src/types.ts`),
 * whereas `serializePropertyValue(..., PropertyValueType.String)` writes `IFCLABEL(...)` locally
 * (`packages/export/src/property-value-serialization.ts`). When a property has no inherited text
 * `dataType` on the sender and is edited with generic `PropertyValueType.String`, local export
 * writes `IFCLABEL('hello'),$` while the room receiver gets `IfcText` and writes `IFCTEXT('hello'),$`.
 * `LabelP` and `IdentP` inherit their declared text `dataType` on both owner and participant, so they match.
 */
function documentedMainGap(editId: string, prop: PropName, direction: 'owner' | 'peer'): { owner: string; peer: string; local: string } | null {
  if (editId !== 'text' || prop === 'LabelP' || prop === 'IdentP') return null;
  const local = "IFCLABEL('hello'),$";
  const room = "IFCTEXT('hello'),$";
  return direction === 'owner' ? { local, owner: local, peer: room } : { local, owner: room, peer: local };
}

afterEach(() => {
  state().stopCollab();
  delete hook.__collabSessionCreated;
  useViewerStore.setState(initial, true);
});

describe('shared room STEP export parity matrix (#14996)', () => {
  for (const edit of EDITS) {
    for (const direction of ['owner', 'peer'] as const) {
      it(`edit=${edit.id}, direction=${direction}: owner STEP, participant STEP, and local STEP agree across all 14 file property kinds`, async () => {
        const { doc: seeded, ownerStore } = await seedRoom();

        // 1. Local non-room baseline: apply the exact same edits directly to the original STEP model.
        const localView = new MutablePropertyView(ownerStore.properties, 'local');
        localView.setOnDemandExtractor((id) => extractPropertiesOnDemand(ownerStore, id));
        for (const [prop] of FILE_PROPS) {
          const { value, valueType } = edit.forProp(prop);
          localView.setProperty(50, PSET, prop, value, valueType);
        }
        const localStep = exportStep(ownerStore, localView);

        let ownerStep: string;
        let peerStep: string;

        if (direction === 'owner') {
          const owner = await startPeer(seeded, ownerStore);
          for (const [prop] of FILE_PROPS) {
            const { value, valueType } = edit.forProp(prop);
            assert.doesNotThrow(() => state().setProperty(owner.modelId, owner.wallId, PSET, prop, value, valueType), `owner edit ${edit.id} on ${prop}`);
          }
          ownerStep = exportStep(owner.store, state().getMutationView(owner.modelId));
          const update = roomYjs.encodeStateAsUpdate(owner.doc);

          const peer = await startPeer(seeded);
          roomYjs.applyUpdate(peer.doc, update);
          peerStep = exportParticipantStep(peer.store, state().getMutationView(peer.modelId), peer.modelId);
        } else {
          const peer = await startPeer(seeded);
          for (const [prop] of FILE_PROPS) {
            const { value, valueType } = edit.forProp(prop);
            assert.doesNotThrow(() => state().setProperty(peer.modelId, peer.wallId, PSET, prop, value, valueType), `peer edit ${edit.id} on ${prop}`);
          }
          peerStep = exportParticipantStep(peer.store, state().getMutationView(peer.modelId), peer.modelId);
          const update = roomYjs.encodeStateAsUpdate(peer.doc);

          const owner = await startPeer(seeded, ownerStore);
          roomYjs.applyUpdate(owner.doc, update);
          ownerStep = exportStep(owner.store, state().getMutationView(owner.modelId));
        }

        for (const [prop] of FILE_PROPS) {
          const local = exportedPair(localStep, prop);
          const owner = exportedPair(ownerStep, prop);
          const peer = exportedPair(peerStep, prop);
          // A cleared property stays in the unit it has in the file. The names of those with one end in `U`.
          if (edit.id === 'empty') assert.equal(local, prop.endsWith('U') ? '$,#31' : '$,$', `cleared ${prop}`);
          const gap = documentedMainGap(edit.id, prop, direction);
          if (gap) {
            assert.deepEqual({ local, owner, peer }, gap, `documented main gap (${edit.id}, ${direction}, ${prop})`);
          } else {
            assert.equal(owner, local, `owner STEP vs local STEP (${edit.id}, ${direction}, ${prop})`);
            assert.equal(peer, local, `participant STEP vs local STEP (${edit.id}, ${direction}, ${prop})`);
          }
        }
      });
    }
  }
});
