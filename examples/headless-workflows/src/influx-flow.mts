/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseCapabilities } from '@ifc-lite/extensions';
import { runFlow, type FlowDocument, type Table } from '@ifc-lite/flow';
import {
  buildRedactionMap, createStandardRegistry, headlessFeatures, interpolateSecrets,
  redactDeep, resolveSecretValues, validateSecretReferences, type FlowHost, type FlowNodeDef,
} from '@ifc-lite/flow-nodes';
import { queryRequest, parseInfluxCsv, selectionContainsToken, type InfluxSelection } from '@ifc-lite/flow-nodes/influx';
export { latestPerSeries } from '@ifc-lite/flow-nodes/influx';

const tablePort = { kind: 'table', access: 'item' } as const;
const scalarPort = { kind: 'scalar', access: 'item' } as const;
export function influxGraph(selection: InfluxSelection): FlowDocument {
  const request = queryRequest(selection);
  return {
    flowVersion: 1, id: 'influxdb-8090-spike', name: 'InfluxDB latest readings to IFC',
    capabilities: ['model.read', `network.fetch:${request.hostname}`, 'secret.read:INFLUX_TOKEN'],
    inputs: [], outputs: [],
    nodes: [
      { id: 'request', type: 'http.request', params: {
        url: request.url, method: 'POST', body: request.body, timeoutMs: 15000, maxBytes: 2 * 1024 * 1024,
        headers: { Authorization: 'Token {{secret:INFLUX_TOKEN}}', 'Content-Type': 'application/json', Accept: 'application/csv' },
      } },
      { id: 'response', type: 'spike.influxResponse' },
      { id: 'latest', type: 'spike.latestSeries' },
      { id: 'spaces', type: 'model.byType', params: { type: 'IfcSpace' } },
      { id: 'sensors', type: 'model.byType', params: { type: 'IfcSensor' } },
      { id: 'targets', type: 'spike.targets' },
      { id: 'join', type: 'table.joinByKey', params: { strategy: 'globalId', column: selection.guidTag } },
    ],
    edges: [
      ...['body', 'ok', 'truncated'].map(port => ({ from: ['request', port] as const, to: ['response', port] as const })),
      { from: ['response', 'text'], to: ['latest', 'text'] },
      { from: ['spaces', 'entities'], to: ['targets', 'spaces'] },
      { from: ['sensors', 'entities'], to: ['targets', 'sensors'] },
      { from: ['targets', 'entities'], to: ['join', 'entities'] },
      { from: ['latest', 'table'], to: ['join', 'table'] },
    ],
  };
}

function spikeNodes(selection: InfluxSelection, token: string): FlowNodeDef[] {
  return [
    {
      type: 'spike.influxResponse', title: 'Validate Influx response', category: 'spike', params: [], capabilities: [],
      inputs: ['body', 'ok', 'truncated'].map(name => ({ name, type: scalarPort })),
      outputs: [{ name: 'text', type: scalarPort }],
      run: (_ctx, inputs) => {
        if (inputs.ok !== true || inputs.truncated !== false) throw new Error('InfluxDB query failed or response was truncated');
        return { text: inputs.body };
      },
    },
    {
      type: 'spike.latestSeries', title: 'Latest per series', category: 'spike', params: [], capabilities: [],
      inputs: [{ name: 'text', type: scalarPort }],
      outputs: [{ name: 'table', type: tablePort }, { name: 'history', type: tablePort }],
      run: (_ctx, inputs) => {
        if (typeof inputs.text !== 'string') throw new Error('Expected InfluxDB CSV text');
        const { history, latest } = parseInfluxCsv(inputs.text, selection, token);
        return { table: latest, history };
      },
    },
    {
      type: 'spike.targets', title: 'Monitoring targets', category: 'spike', params: [], capabilities: [],
      inputs: ['spaces', 'sensors'].map(name => ({ name, type: { kind: 'entity', access: 'list' } as const })),
      outputs: [{ name: 'entities', type: { kind: 'entity', access: 'list' } }],
      run: (_ctx, inputs) => ({ entities: [...inputs.spaces as unknown[], ...inputs.sensors as unknown[]] }),
    },
  ];
}

export async function runInfluxSpike(selection: InfluxSelection, host: FlowHost, env: Readonly<Record<string, string | undefined>>) {
  const graph = influxGraph(selection);
  // This program authors the graph, so it is the host that grants the one
  // secret it hands over; the graph's own `secret.read` is only a request.
  const hostGrants = parseCapabilities(['secret.read:INFLUX_TOKEN']);
  if (!hostGrants.ok) throw new Error('Invalid host secret grant');
  const errors = validateSecretReferences(graph, env, hostGrants.value);
  if (errors.length) throw new Error(errors.map(error => error.message).join('; '));
  const values = resolveSecretValues(graph, env, hostGrants.value);
  if ([...values.values()].some(value => value.length < 6)) throw new Error('Token is too short for reliable output redaction');
  const [token = ''] = values.values();
  if (selectionContainsToken(selection, token)) throw new Error('INFLUX_TOKEN must not appear in selection fields or tags; supply it only through the environment');
  const parsed = parseCapabilities(graph.capabilities);
  if (!parsed.ok) throw new Error('Invalid graph capabilities');
  const registry = createStandardRegistry().registerAll(spikeNodes(selection, token));
  const result = await runFlow(interpolateSecrets(graph, values), {
    host: { ...host, networkGrants: parsed.value }, registry, features: headlessFeatures(values.keys()),
  });
  if (!result.ok) throw new Error(redactDeep(result.reports.filter(report => report.error).map(report => report.error).join('; '), buildRedactionMap(values)));
  function table(node: string, port: string): Table {
    const output = result.outputs.get(node)?.get(port);
    if (output?.kind !== 'item') throw new Error(`Missing ${node}.${port}`);
    return output.value as Table;
  }
  return redactDeep({
    unit: selection.unit, matched: table('join', 'matched'), unmatched: table('join', 'unmatched'),
    ambiguous: table('join', 'ambiguous'), history: table('latest', 'history'),
    nodes: result.reports.map(report => ({ id: report.nodeId, status: report.status })),
  }, buildRedactionMap(values));
}
