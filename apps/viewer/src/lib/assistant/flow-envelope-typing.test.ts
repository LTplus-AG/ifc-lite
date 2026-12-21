/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFlowPatch } from './flow-patch';
import { parseFlowCreate } from './flow-create-envelope';

const patchJson = (operations: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, kind: 'flow.patch', operations, ...extra });

const createJson = (nodes: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, kind: 'flow.create', name: 'Typed Graph', nodes, edges: [], ...extra });

test('#13379 parseFlowPatch narrows updateNode patches and rejects mistyped or out-of-vocabulary values', () => {
  const longLabel = 'L'.repeat(250);
  const longTrackingKey = 'K'.repeat(250);
  const valid = parseFlowPatch(patchJson([
    { op: 'updateNode', node: 'n1', patch: { label: 'Walls', lacing: 'longest', tracking: 'replace', trackingKey: 'walls/a' } },
    { op: 'updateNode', node: 'n2', patch: { label: '' } },
    { op: 'updateNode', node: 'n3', patch: { label: longLabel, trackingKey: longTrackingKey } },
    { op: 'addNode', alias: 'a1', type: 'core.number', pos: [10, 20] },
    { op: 'moveNode', node: 'a1', pos: [-5, 15] },
    { op: 'setParam', node: 'a1', param: 'value', value: 42 },
    { op: 'unsetParam', node: 'a1', param: 'value' },
    { op: 'connect', from: ['a1', 'value'], to: ['n1', 'in'] },
    { op: 'disconnect', to: ['n1', 'in'] },
    { op: 'removeNode', node: 'a1' },
    { op: 'rename', name: 'Updated' },
  ]));
  assert.equal('diagnosis' in valid, false);
  assert.deepEqual(valid.operations[0], {
    op: 'updateNode',
    node: 'n1',
    patch: { label: 'Walls', lacing: 'longest', tracking: 'replace', trackingKey: 'walls/a' },
  });
  assert.deepEqual(valid.operations[1], {
    op: 'updateNode',
    node: 'n2',
    patch: { label: '' },
  });
  assert.deepEqual(valid.operations[2], {
    op: 'updateNode',
    node: 'n3',
    patch: { label: longLabel, trackingKey: longTrackingKey },
  });

  const invalidPatches: unknown[] = [
    {},
    { lacing: 'bogus' },
    { lacing: 'toString' },
    { lacing: 123 },
    { tracking: 'explode' },
    { tracking: 'constructor' },
    { tracking: false },
    { label: 42 },
    { label: null },
    { trackingKey: '' },
    { trackingKey: 99 },
    { unknownKey: 'nope' },
  ];
  for (const patch of invalidPatches) {
    assert.throws(
      () => parseFlowPatch(patchJson([{ op: 'updateNode', node: 'n1', patch }])),
      /Invalid Flow operation: updateNode/,
      JSON.stringify(patch),
    );
  }
});

test('#13379 parseFlowCreate narrows node vocabularies and Player input kinds while preserving optional-key absence', () => {
  const minimal = parseFlowCreate(createJson([{ id: 'n1', type: 'core.number' }]));
  assert.deepEqual(minimal, {
    version: 1,
    kind: 'flow.create',
    name: 'Typed Graph',
    nodes: [{ id: 'n1', type: 'core.number' }],
    edges: [],
  });
  assert.equal('description' in minimal, false);
  assert.equal('outputs' in minimal, false);
  assert.equal('inputs' in minimal, false);
  assert.equal('params' in minimal.nodes[0], false);

  const full = parseFlowCreate(createJson(
    [{ id: 'n1', type: 'model.byType', params: { type: 'IfcWall' }, label: 'Walls', pos: [0, 10], lacing: 'cross', tracking: 'disabled', trackingKey: 'k1' }],
    {
      description: 'Query walls',
      outputs: [{ nodeId: 'n1', port: 'entities', label: 'Walls' }],
      inputs: [
        { nodeId: 'n1', param: 'type', label: 'IFC Type', kind: 'enum', options: ['IfcWall', 'IfcSlab'] },
        {
          nodeId: 'n1',
          param: 'files',
          label: 'Models',
          kind: 'files',
          fileSlots: [{ id: 'slot1', label: 'IFC', accept: '.ifc', multiple: false, required: true }],
        },
      ],
    },
  ));
  assert.equal(full.description, 'Query walls');
  assert.equal(full.nodes[0].lacing, 'cross');
  assert.equal(full.nodes[0].tracking, 'disabled');
  assert.equal(full.inputs?.length, 2);
  assert.equal(full.inputs?.[0].kind, 'enum');
  assert.equal('fileSlots' in full.inputs![0], false);
  assert.equal('options' in full.inputs![1], false);

  for (const badKind of ['invented', 'toString', 'constructor', 42, '']) {
    assert.throws(
      () => parseFlowCreate(createJson(
        [{ id: 'n1', type: 'model.byType' }],
        { inputs: [{ nodeId: 'n1', param: 'type', label: 'Type', kind: badKind }] },
      )),
      /Invalid bounded Flow Player input/,
      JSON.stringify(badKind),
    );
  }
  assert.throws(
    () => parseFlowCreate(createJson([{ id: 'n1', type: 'core.number', lacing: 'toString' }])),
    /Invalid Flow create node/,
  );
  assert.throws(
    () => parseFlowCreate(createJson([{ id: 'n1', type: 'core.number', tracking: 'constructor' }])),
    /Invalid Flow create node/,
  );
});
