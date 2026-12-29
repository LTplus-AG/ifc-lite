/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { composeIfcx } from '../../composition.js';
import { ATTR, IFCLITE_ATTR, type IfcxFile, type IfcxNode } from '../../types.js';
import { PARAM_BAKED, PARAM_REF } from '../inputs-hash.js';
import { applyParamDraftOps, ParamDraftError, type ParamDraftOp } from './draft-ops.js';
import { viewParamDraft } from './draft-view.js';

const file = (data: IfcxNode[]): IfcxFile => ({
  header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'test', timestamp: '2026-01-01T00:00:00Z' },
  imports: [], schemas: {}, data,
});
const frame = (x: number, y: number, z: number) => ({
  transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [x, y, z, 1]],
});
const pin = { definition: 'example.org/test/shelf@1.0.0', digest: 'sha256-' + 'a'.repeat(64) };
const levels: IfcxNode[] = [
  { path: 'project', attributes: { [ATTR.CLASS]: { code: 'IfcProject' } }, children: { Ground: 'ground', First: 'first' } },
  { path: 'ground', attributes: { [ATTR.CLASS]: { code: 'IfcBuildingStorey' }, [ATTR.TRANSFORM]: frame(0, 0, 7) } },
  { path: 'first', attributes: { [ATTR.CLASS]: { code: 'IfcBuildingStorey' } }, children: { Shelf: 'wall' } },
  { path: 'wall', attributes: { [ATTR.CLASS]: { code: 'IfcWall' } } },
  { path: 'type', attributes: { [ATTR.CLASS]: { code: 'IfcFurniture' }, [PARAM_REF]: pin } },
];
const objects: IfcxNode[] = [
  { path: 'ground', children: { Shelf: 'a', Other: 'b' } },
  ...['a', 'b'].map(path => ({
    path, inherits: { furnitureType: 'type' }, children: { Body: 'shape' },
    attributes: { [ATTR.CLASS]: { code: 'IfcFurniture' }, [ATTR.TRANSFORM]: frame(10, 0, 0) },
  })),
  { path: 'shape', attributes: { [PARAM_BAKED]: { outputDigest: 'sha256-' + 'b'.repeat(64) } } },
];
const base = file([...levels, ...objects]);
const room = file([
  { path: 'ground', children: { Shelf: null, Room: 'room' } },
  { path: 'room', children: { Shelf: 'a' }, attributes: {
    [ATTR.CLASS]: { code: 'IfcSpace' },
    [ATTR.TRANSFORM]: { transform: [[0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 1, 0], [100, 0, 0, 1]] },
  } },
]);
const move = { op: 'move', path: 'a', position: [1, 2, 3] } satisfies ParamDraftOp;
const remove = { op: 'delete', path: 'a' } satisfies ParamDraftOp;
const refused = (index: number, code: string) => (error: unknown) =>
  error instanceof ParamDraftError && error.index === index && error.code === code;

// #15899: two individually valid translations can overflow when composed.
const far = { [ATTR.TRANSFORM]: frame(Number.MAX_VALUE, 0, 0) };

it('refuses a storey whose placement overflows in the file frame', () => {
  const stack = [base, file([{ path: 'project', attributes: far }, { path: 'ground', attributes: far }])];
  assert.throws(() => viewParamDraft({ stack }, []), { name: 'ParamWriteError', code: 'unsupported' });
});

it('refuses a move when the object placement overflows in its space', () => {
  const stack = [base, room, file([{ path: 'room', attributes: far }, { path: 'a', attributes: far }])];
  assert.throws(() => applyParamDraftOps({ stack }, [move]), refused(0, 'unsupported'));
});

it('does not treat overflow between two parent spaces as a direct storey placement', () => {
  const stack = [base, room, file([
    { path: 'room', attributes: far, children: { Shelf: 'inner' } },
    { path: 'inner', attributes: far, children: { Shelf: 'a' } },
  ])];
  assert.throws(() => applyParamDraftOps({ stack }, [move]), refused(0, 'unsupported'));
});

it('ifcx-param#95 converts a move in the storey frame back to the space, leaving rotation and siblings alone', () => {
  const stack = [base, room];
  const snapshot = structuredClone(stack);
  const result = applyParamDraftOps({ stack }, [move]);
  assert.deepEqual(result.nodes, [{ path: 'a', attributes: { [ATTR.TRANSFORM]: frame(2, 99, 3) } }]);
  assert.deepEqual(Object.keys(result.schemas), [ATTR.TRANSFORM]);
  const view = viewParamDraft({ stack, draft: result.layer }, ['a']);
  assert.deepEqual(view.objects, [{
    path: 'a', name: 'Shelf', type: 'type', isNew: false, deleted: false, storey: 'ground', position: [1, 2, 3], rotation: 90,
  }]);
  assert.equal(view.file.data.some(node => node.path === 'b'), false);
  assert.equal(view.storeys.find(level => level.path === 'ground')?.transform[3][2], 7);
  assert.deepEqual(stack, snapshot);
});

it('ifcx-param#95 moves between storeys without overwriting an existing edge and composes the returned layer', () => {
  const stack = [base, room];
  const result = applyParamDraftOps({ stack }, [
    { op: 'move', path: 'a', storey: 'first' },
    { op: 'move', path: 'a', rotation: 180 },
  ]);
  const scene = composeIfcx(file([...base.data, ...room.data, ...result.layer]));
  assert.equal(scene.get('room')?.children.has('Shelf'), false);
  assert.equal(scene.get('first')?.children.get('Shelf')?.path, 'wall');
  assert.equal(scene.get('first')?.children.get('Shelf_2')?.path, 'a');
  const [a] = viewParamDraft({ stack, draft: result.layer }, ['a']).objects;
  assert.deepEqual([a.storey, a.position, a.rotation], ['first', [100, 10, 0], 180]);
});

it('ifcx-param#95 uses the full state for a delta, and preserves unrelated draft opinions and null masks', () => {
  const stack = [base];
  const draft: IfcxNode[] = [{ path: 'a', attributes: { comment: 'pending', hidden: null } }, { path: 'wall', attributes: { note: 'keep' } }];
  const fromLayer = applyParamDraftOps({ stack, draft }, [move]);
  const fromState = applyParamDraftOps({ stack, state: file([...base.data, ...draft]) }, [move]);
  assert.deepEqual(fromState.nodes, fromLayer.nodes);
  assert.deepEqual(fromState.layer, []);
  assert.equal(fromLayer.layer.length, 2);
  assert.deepEqual(fromLayer.layer.find(node => node.path === 'wall'), draft[1]);
  assert.deepEqual(fromLayer.layer.find(node => node.path === 'a')?.attributes, {
    ...draft[0].attributes, [ATTR.TRANSFORM]: frame(1, 2, 3),
  });
  assert.throws(() => applyParamDraftOps({ stack, state: base, draft }, [move]), refused(0, 'invalid'));
});

it('ifcx-param#95 deleting one occurrence preserves a shared bake after recomposition', () => {
  const result = applyParamDraftOps({ stack: [base] }, [remove]);
  assert.deepEqual(result.nodes, [{ path: 'a', attributes: { [IFCLITE_ATTR.DELETED]: true }, children: { Body: null } }]);
  const scene = composeIfcx(file([...base.data, ...result.layer]));
  assert.equal(scene.has('a'), false);
  assert.equal(scene.get('b')?.children.get('Body')?.path, 'shape');
  assert.ok(scene.get('shape')?.attributes.has(PARAM_BAKED));
  assert.deepEqual(result.removed, []);
});

it('ifcx-param#95 a draft-only bake is removed only with its last occurrence', () => {
  const stack = [file(levels)];
  const first = applyParamDraftOps({ stack, draft: objects }, [remove]);
  assert.deepEqual(first.removed, ['a']);
  const last = applyParamDraftOps({ stack, draft: first.layer }, [{ op: 'delete', path: 'b' }]);
  assert.deepEqual(last.removed.sort(), ['b', 'shape']);
  assert.deepEqual(last.layer, []);
});

it('ifcx-param#95 refuses a stale batch on entry and before returning changes, and discards an invalid batch', () => {
  const stack = [base];
  const snapshot = structuredClone(stack);
  assert.throws(() => applyParamDraftOps({ stack, isCurrent: () => false }, [remove]), refused(0, 'stale'));
  let current = true;
  const isCurrent = () => { const wasCurrent = current; current = false; return wasCurrent; };
  assert.throws(() => applyParamDraftOps({ stack, isCurrent }, [move]), refused(0, 'stale'));
  assert.throws(() => applyParamDraftOps({ stack }, [move, remove, move]), refused(2, 'notFound'));
  assert.deepEqual(stack, snapshot);
});

it('ifcx-param#95 refuses invalid moves, non-occurrences, ambiguous placement and deletion of authored children', () => {
  const stack = [base];
  const edit = (patch: IfcxNode[], op: ParamDraftOp) => applyParamDraftOps({ stack, draft: patch }, [op]);
  assert.throws(() => edit([], { ...move, rotation: Infinity }), refused(0, 'invalid'));
  assert.throws(() => edit([], { ...move, position: [1, NaN, 3] }), refused(0, 'invalid'));
  assert.throws(() => edit([], { ...move, storey: 'wall' }), refused(0, 'notStorey'));
  for (const path of ['type', 'wall']) assert.throws(() => edit([], { ...remove, path }), refused(0, 'notParametric'));
  assert.throws(() => edit([{ path: 'a', attributes: { [PARAM_REF]: { ...pin, digest: 'broken' } } }], move), refused(0, 'notParametric'));
  assert.throws(() => edit([{ path: 'first', children: { Also: 'a' } }], move), refused(0, 'unsupported'));
  assert.throws(() => edit([{ path: 'a', children: { Other: 'wall' } }], remove), refused(0, 'unsupported'));
  assert.throws(() => edit([{ path: 'type', children: { Shared: 'wall' } }], remove), refused(0, 'unsupported'));
  assert.throws(() => edit([{ path: 'ground', children: { Shelf: null } }, { path: 'a', children: { Self: 'a' } }], move), refused(0, 'unsupported'));
  assert.throws(() => edit([{ path: 'project', attributes: { [IFCLITE_ATTR.DELETED]: true } }], move), refused(0, 'notFound'));
  assert.throws(() => edit([{ path: 'a', attributes: { [ATTR.TRANSFORM]: { transform: [] } } }], move), refused(0, 'unsupported'));
});

// #15899: the parent is finite, but its determinant can overflow during inversion.
function scaledRoom(scale: number) {
  const scaled = (s: number) => ({
    [ATTR.TRANSFORM]: { transform: [[s, 0, 0, 0], [0, s, 0, 0], [0, 0, s, 0], [0, 0, 0, 1]] },
  });
  return [base, room, file([
    { path: 'room', attributes: scaled(scale) },
    // Cancel the scale so the occurrence is upright and a rotation reaches the inverse.
    { path: 'a', attributes: scaled(1 / scale) },
  ])];
}

it('refuses a position instead of storing the origin when the parent determinant overflows', () => {
  const stack = scaledRoom(2 ** 400);
  assert.throws(() => applyParamDraftOps({ stack }, [move]), refused(0, 'unsupported'));
});

it('refuses a rotation instead of storing zero axes when the parent determinant overflows', () => {
  const stack = scaledRoom(2 ** 400);
  assert.equal(viewParamDraft({ stack }, ['a']).objects[0].rotation, 0);
  assert.throws(() => applyParamDraftOps({ stack }, [{ op: 'move', path: 'a', rotation: 90 }]), refused(0, 'unsupported'));
});

it('keeps the requested position and rotation for a large but invertible parent', () => {
  const stack = scaledRoom(2 ** 300);
  const result = applyParamDraftOps({ stack }, [{ ...move, rotation: 90 }]);
  const [object] = viewParamDraft({ stack, draft: result.layer }, ['a']).objects;
  assert.deepEqual([object.position, object.rotation], [[1, 2, 3], 90]);
});

it('ifcx-param#95 recognises rounded turns, and preserves a mirror without assigning it an angle', () => {
  const stack = [base];
  const withRows = (x: number[], y: number[]): IfcxNode[] => [
    { path: 'a', attributes: { [ATTR.TRANSFORM]: { transform: [x, y, [0, 0, 1, 0], [1, 0, 0, 1]] } } },
  ];
  const rounded = withRows([0.866025, 0.5, 0, 0], [-0.5, 0.866025, 0, 0]);
  const [a] = viewParamDraft({ stack, draft: rounded }, ['a']).objects;
  assert.ok(a.rotation !== undefined && Math.abs(a.rotation - 30) < 0.001);
  const draft = withRows([-1, 0, 0, 0], [0, 1, 0, 0]);
  const moved = applyParamDraftOps({ stack, draft }, [move]);
  assert.deepEqual(moved.nodes[0].attributes?.[ATTR.TRANSFORM], { transform: [[-1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [1, 2, 3, 1]] });
  assert.throws(() => applyParamDraftOps({ stack, draft }, [{ ...move, rotation: 0 }]), refused(0, 'unsupported'));
});

it('ifcx-param#95 a preview includes the material of a nested slot and its image', () => {
  const draft = [
    { path: 'a', attributes: { slot: { values: { nested: { values: { finish: { ref: 'oak' } } } } } } },
    { path: 'oak', attributes: { display: { image: { ref: 'image' } } } },
    { path: 'image', attributes: { data: 'pixels' } },
  ];
  const { file: preview } = viewParamDraft({ stack: [base], draft }, ['a']);
  assert.deepEqual(preview.data.map(node => node.path).filter(path => ['oak', 'image'].includes(path)).sort(), ['image', 'oak']);
  assert.deepEqual(preview.data.find(node => node.path === 'oak')?.attributes?.display, { image: { ref: 'image' } });
  assert.equal(preview.data.find(node => node.path === 'image')?.attributes?.data, 'pixels');
});

it('ifcx-param#95 a delete cannot tombstone a wall reached by a child path outside the edited branch', () => {
  const stack = [base, file([{ path: 'a', children: { Other: 'first/Shelf' } }])];
  const snapshot = structuredClone(stack);
  const scene = composeIfcx(file(stack.flatMap(layer => layer.data)));
  assert.equal(scene.get('a')?.children.get('Other')?.path, 'wall');
  assert.throws(() => applyParamDraftOps({ stack }, [move, remove]), refused(1, 'unsupported'));
  assert.deepEqual(stack, snapshot);
  assert.equal(composeIfcx(file(stack.flatMap(layer => layer.data))).get('first')?.children.get('Shelf')?.path, 'wall');
});

it('ifcx-param#95 a move through an inherited space placement reaches the requested storey point', () => {
  const stack = [base, file([
    room.data[0],
    { path: 'template', attributes: room.data[1].attributes },
    { path: 'room', inherits: { placement: 'template' }, children: { Shelf: 'a' } },
  ])];
  const { layer } = applyParamDraftOps({ stack }, [move]);
  const scene = composeIfcx(file([...stack.flatMap(source => source.data), ...layer]));
  assert.deepEqual(scene.get('a')?.attributes.get(ATTR.TRANSFORM), frame(2, 99, 3));
  const preview = viewParamDraft({ stack, draft: layer }, ['a']);
  assert.deepEqual(preview.objects[0].position, [1, 2, 3]);
  assert.deepEqual(composeIfcx(preview.file).get('room')?.attributes.get(ATTR.TRANSFORM), room.data[1].attributes?.[ATTR.TRANSFORM]);
});

it('ifcx-param#95 reparenting allocates a new edge when a template already supplies the requested name', () => {
  const stack = [file([...levels.filter(node => node.path !== 'first'), ...objects,
    { path: 'template', children: { Shelf: 'wall' } },
    { path: 'first', attributes: { [ATTR.CLASS]: { code: 'IfcBuildingStorey' } }, inherits: { template: 'template' } },
  ])];
  const { layer } = applyParamDraftOps({ stack }, [{ op: 'move', path: 'a', storey: 'first' }]);
  const scene = composeIfcx(file([...stack[0].data, ...layer]));
  assert.equal(scene.get('first')?.children.get('Shelf')?.path, 'wall');
  assert.equal(scene.get('first')?.children.get('Shelf_2')?.path, 'a');
  assert.equal(scene.get('ground')?.children.has('Shelf'), false);
});

// #15899 A cached subtree still contributes its full height to a later parent.
for (const edge of ['children', 'inherits'] as const) {
  it(`ifcx-param#95 enforces the 256-node limit for ${edge} in either file order`, () => {
    const chain: IfcxNode[] = Array.from({ length: 256 }, (_, i) => ({
      path: `link${i}`, ...(i < 255 ? { [edge]: { Next: `link${i + 1}` } } : {}),
    }));
    const extra = { path: 'parent', [edge]: { Next: 'link0' } };
    for (const data of [chain, [...chain].reverse()]) {
      assert.deepEqual(applyParamDraftOps({ stack: [base, room, file(data)] }, [move]).nodes,
        [{ path: 'a', attributes: { [ATTR.TRANSFORM]: frame(2, 99, 3) } }]);
    }
    for (const data of [[extra, ...chain], [...chain].reverse().concat(extra)]) {
      assert.throws(() => applyParamDraftOps({ stack: [base, room, file(data)] }, [move]), refused(0, 'unsupported'));
    }
  });
}

it('ifcx-param#95 refuses to strand a shared bake reached through the edge being removed', () => {
  const stack = [base, file([{ path: 'b', children: { Body: 'ground/Shelf/Body' } }])];
  const before = structuredClone(stack);
  const scene = composeIfcx(file(stack.flatMap(layer => layer.data)));
  assert.equal(scene.get('b')?.children.get('Body')?.path, 'shape');
  for (const op of [remove, { ...move, storey: 'first' }]) {
    assert.throws(() => applyParamDraftOps({ stack }, [move, op]), refused(1, 'unsupported'));
    assert.deepEqual(stack, before);
  }
  // A position change keeps the alias valid.
  const result = applyParamDraftOps({ stack }, [move]);
  const moved = composeIfcx(file([...base.data, ...stack[1].data, ...result.layer]));
  assert.equal(moved.get('b')?.children.get('Body')?.path, 'shape');
});

it('ifcx-param#95 protects a template inherited through the old placement', () => {
  const stack = [base, file([{ path: 'wall', inherits: { template: 'ground/Shelf/Body' } }])];
  const scene = composeIfcx(file(stack.flatMap(layer => layer.data)));
  assert.equal(scene.get('wall')?.inherits?.template, 'shape');
  assert.throws(() => applyParamDraftOps({ stack }, [{ ...move, storey: 'first' }]), refused(0, 'unsupported'));
});
