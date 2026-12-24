/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14908: a released mesh, read from its record after its model was turned, against the same mesh kept in memory. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { rebaseOriginByRtcDelta } from '@ifc-lite/geometry/rtc-rebase';
import { ModelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { ZERO_ROTATION, type ModelRotation } from '@/lib/model-placement/rotation';
import { fromRenderTranslation, subtractTranslation } from '@/lib/model-placement/translation';
import { mergeReleased } from './store-mesh-readback';
import { turnRecord } from './turned-records';

const A: ModelRotation = { angle: 0.65, pivot: [13.7, -4.9, 0] }, B: ModelRotation = { angle: -1.1, pivot: [-3.2, 8.4, 0] };
const zero = { x: 0, y: 0, z: 0 }, SHIFT = { x: 10, y: 2, z: -30 };
/** `x`: where its vertices stand. A turn moves the centre of a mesh into its origin if they stand beyond 1 km. */
const geometry = (x: number, origin?: [number, number, number]) => ({
  meshes: [{ expressId: 1, positions: new Float32Array([x, 1, 0, x + 3, 1, 0, x + 3, 2, 1]), normals: new Float32Array([1, 0, 0, 0, 0, 1, 0.6, 0, 0.8]),
    indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], ...(origin && { origin }) } as MeshData],
  coordinateInfo: { originShift: zero, shiftedBounds: { min: zero, max: zero } } } as unknown as GeometryResult);
const world = (mesh: MeshData) => Array.from(mesh.positions, (v, i) => v + (mesh.origin?.[i % 3] ?? 0));

/** A model of one mesh in memory, and the same one that is stored and released on the way. */
class Pair {
  private readonly models: { value: GeometryResult; baker: ModelRotationBaker }[];
  private shift = { ...zero };
  private at: ModelRotation = ZERO_ROTATION;
  private stored?: () => MeshData;
  constructor(make: () => GeometryResult) { this.models = [make(), make()].map((value) => ({ value, baker: new ModelRotationBaker() })); }

  turn(rotation: ModelRotation) {
    this.at = rotation;
    const pivot = subtractTranslation(rotation.pivot, fromRenderTranslation(this.shift));
    for (const { value, baker } of this.models) baker.reconcile(new Map([['m', { geometry: value, rotation: { ...rotation, pivot } }]]));
  }
  /** What `convergeFederationRtcFrame` does to a mesh. */
  rebase() {
    this.shift = { x: this.shift.x + SHIFT.x, y: this.shift.y + SHIFT.y, z: this.shift.z + SHIFT.z };
    for (const { value: { meshes: [mesh] }, baker } of this.models) { mesh.origin = rebaseOriginByRtcDelta(mesh.origin, SHIFT); baker.rebaseFrame('m', SHIFT); }
  }
  unbake() { for (const { value, baker } of this.models) baker.unbake(() => value); }
  again() { this.turn(this.at); }
  release() {
    const { value: { meshes: [mesh] }, baker } = this.models[1], turn = baker.turnOf('m');
    const record: MeshData = { ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() }, before = [...record.positions, ...record.normals];
    const place = turn ? { heading: turn.heading, origin: turn.origins.get(mesh) } : { heading: null, origin: record.origin };
    mesh.positions = new Float32Array(0);
    mesh.normals = new Float32Array(0);
    this.stored = () => {
      const read = turnRecord(mergeReleased(mesh, record), record, place, baker.placeOf('m', mesh));
      assert.deepEqual([...record.positions, ...record.normals], before, 'the record belongs to the reader');
      return read;
    };
  }
  check() {
    const read = this.stored!(), kept = this.models[0].value.meshes[0];
    const near = (a: readonly number[], b: readonly number[]) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.002), `${a} is not ${b}`);
    near(world(read), world(kept));
    near([...read.normals], [...kept.normals]);
  }
}

const MESHES: Record<string, () => GeometryResult> = {
  'without an origin': () => geometry(2),
  'with an origin': () => geometry(2, [418.6, 7.4, -253.2]),
  'far from zero, without an origin': () => geometry(5000),
  'with vertices far from its origin': () => geometry(2500, [418.6, 7.4, -253.2]),
};
/** What happens to the model before and after the release. After every step the released mesh is compared. */
const BEFORE: Record<string, (pair: Pair) => void> = {
  'as it was loaded': () => {},
  'turned': (pair) => pair.turn(A),
  'turned and moved to another anchor': (pair) => { pair.turn(A); pair.rebase(); },
};
const AFTER: Record<string, ((pair: Pair) => void)[]> = {
  'nothing': [],
  'turns': [(pair) => pair.turn(B), (pair) => pair.turn(A), (pair) => pair.turn(ZERO_ROTATION)],
  'another anchor, then turns': [(pair) => pair.rebase(), (pair) => pair.turn(B), (pair) => pair.turn(A), (pair) => pair.turn(ZERO_ROTATION)],
  'a turn, another anchor and a turn': [(pair) => pair.turn(B), (pair) => pair.rebase(), (pair) => pair.turn(A)],
  'an alignment': [(pair) => pair.unbake(), (pair) => pair.again()],
};
for (const [what, make] of Object.entries(MESHES)) for (const [before, prepare] of Object.entries(BEFORE)) for (const [after, steps] of Object.entries(AFTER)) {
  it(`a mesh ${what}, released ${before}, then ${after}: stands where it stands in memory`, () => {
    const pair = new Pair(make);
    prepare(pair);
    pair.release();
    pair.check();
    for (const step of steps) { step(pair); pair.check(); }
  });
}

it('a vertex turned about (5, 0) and released, then moved to an anchor 10 m further, stands at (-5, 5)', () => {
  const mesh = (values: Partial<MeshData>) => ({ expressId: 1, normals: new Float32Array(3), indices: new Uint32Array(3), color: [1, 1, 1, 1], ...values }) as MeshData;
  const heading = { angle: Math.PI / 2, px: 5, pz: 0 }, record = mesh({ positions: new Float32Array([5, 0, 5]) }); // (0, 0) before the turn
  const read = turnRecord(mesh({ positions: record.positions, origin: [-10, 0, 0] }), record,
    { heading, origin: undefined }, { heading: { ...heading, px: -5 }, origin: [-10, 0, 0] });
  assert.deepEqual(world(read).map((v) => Math.round(v * 1000) / 1000 + 0), [-5, 0, 5]);
});
