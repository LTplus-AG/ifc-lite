/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import type { IfcxFile } from '@ifc-lite/ifcx';
import { CabinetEvaluator, cabinetFile } from '../../param-panel/__tests__/cabinet.js';
import type { DraftHost } from '../host.js';
import type { DraftSource } from '../state.js';

const sources = new WeakMap<object, ReturnType<DraftSource['loadedSource']>>();

export function cabinetSource() {
  const file = JSON.parse(cabinetFile()) as IfcxFile;
  const store = { schemaVersion: 'IFC5' };
  const stack = [{ id: 'base', name: 'cabinet.ifcx', file, nodeCount: file.data.length, byteLength: cabinetFile().length, isMerge: false }];
  sources.set(store, { kind: 'stack', files: [file] });
  const other = { schemaVersion: 'IFC4' };
  const models = new Map([['m', { ifcDataStore: store }], ['other', { ifcDataStore: other }]]);
  const undoStacks = new Map([['m', [{ name: 'pending' }]], ['other', [{ name: 'peer' }]]]);
  const state: ReturnType<DraftSource['getState']> = {
    models, layerStack: stack, layerStackModelId: 'm', loading: false, undoStacks, mutationViews: new Map(), georefMutations: new Map(),
  };
  const listeners = new Set<() => void>();
  let locked = false;
  const source: DraftSource = {
    getState: () => state,
    loadedSource: store => sources.get(store),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    denied: () => locked ? 'workflow-running' : undefined,
  };
  function update(patch: Partial<typeof state> = {}) {
    Object.assign(state, patch);
    for (const listener of listeners) listener();
  }
  return { source, state, store, stack, models, undoStacks, update, listeners, lock(value: boolean) { locked = value; update(); } };
}

const hash = (values: object) => `sha256-${createHash('sha256').update(JSON.stringify(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1)))).digest('hex')}`;

/** Draws a triangle as wide as the cabinet, and refuses one wider than two metres. */
export function cabinetHost(): DraftHost {
  const cabinet = new CabinetEvaluator();
  return {
    id: 'fake@1.0.0',
    evaluator: {
      async evaluate(request) {
        const answer = await cabinet.evaluate(request);
        return answer.status === 'ok' ? { ...answer, sourceHash: hash(JSON.parse(request.valuesJson) as object) } : answer;
      },
    },
    values: async ({ values }) => (Number(values.width ?? 0) > 2
      ? { status: 'failed', code: 'range', message: 'range at #/inputs/width' }
      : { status: 'ok', sourceHash: hash(values), properties: {}, derived: {} }),
    canonical: async () => ({ status: 'failed', message: 'not here' }),
    dispose() {},
  };
}
