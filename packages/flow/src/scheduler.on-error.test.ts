/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { FLOW_VERSION, type FlowDocument } from './document.js';
import { NodeRegistry } from './registry.js';
import { runFlow, type RunLogEntry } from './scheduler.js';

class CodedError extends Error { constructor(readonly code: string) { super(`refused: ${code}`); } }

const registry = new NodeRegistry<null>().registerAll([
  { type: 'test.values', title: 'Values', category: 'test', inputs: [], outputs: [{ name: 'values', type: { kind: 'scalar', access: 'list' } }], params: [], capabilities: [], run: () => ({ values: [1, 2] }) },
  { type: 'test.fail', title: 'Fail', category: 'test', inputs: [], outputs: [{ name: 'out', type: { kind: 'scalar', access: 'item' } }], params: [], capabilities: [], run: () => { throw new CodedError('whole'); } },
  { type: 'test.lane', title: 'Lane', category: 'test', inputs: [{ name: 'n', type: { kind: 'scalar', access: 'item' } }], outputs: [{ name: 'out', type: { kind: 'scalar', access: 'item' } }], params: [], capabilities: [],
    run: (_ctx, inputs) => { if (inputs.n === 2) throw new CodedError('lane'); return { out: inputs.n as number }; } },
]);

const doc = (partial: Pick<FlowDocument, 'nodes' | 'edges'>): FlowDocument =>
  ({ flowVersion: FLOW_VERSION, id: 'g', name: 'G', capabilities: [], inputs: [], outputs: [], ...partial });

async function errorsOf(document: FlowDocument, signal?: AbortSignal) {
  const seen: { entry: RunLogEntry; error: unknown }[] = [];
  const result = await runFlow(document, { host: null, registry, signal, onError: (entry, error) => seen.push({ entry, error }) });
  return { seen, result };
}

describe('RunOptions.onError', () => {
  it('hands over what a node threw, with the entry the log holds', async () => {
    const { seen, result } = await errorsOf(doc({ nodes: [{ id: 'f', type: 'test.fail' }], edges: [] }));
    expect(seen).toHaveLength(1);
    expect((seen[0].error as CodedError).code).toBe('whole');
    expect(seen[0].entry).toBe(result.log[0]);
    expect(result.reports[0].error).toBe('refused: whole');
  });

  it('hands over what one lane threw', async () => {
    const { seen, result } = await errorsOf(doc({ nodes: [{ id: 'v', type: 'test.values' }, { id: 'l', type: 'test.lane' }], edges: [{ from: ['v', 'values'], to: ['l', 'n'] }] }));
    expect(seen.map(({ entry, error }) => [entry.nodeId, (error as CodedError).code])).toEqual([['l', 'lane']]);
    expect(result.log).toContain(seen[0].entry);
  });

  it('hands over why the run was aborted, and says nothing about an error the engine words itself', async () => {
    const reason = new CodedError('stopped');
    const aborted = await errorsOf(doc({ nodes: [{ id: 'f', type: 'test.fail' }], edges: [] }), AbortSignal.abort(reason));
    expect(aborted.seen.map(({ entry, error }) => [entry.message, error])).toEqual([['aborted', reason]]);
    const unknown = await errorsOf(doc({ nodes: [{ id: 'x', type: 'test.none' }], edges: [] }));
    expect(unknown.result.log.map((entry) => entry.message)).toEqual(['unknown node type "test.none"']);
    expect(unknown.seen).toEqual([]);
  });
});
