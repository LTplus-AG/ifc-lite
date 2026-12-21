/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Strict `flow.create` envelope; registry checks live in `flow-create.ts` (#6919). */

import type { FlowInput, Lacing, TrackingMode } from '@ifc-lite/flow';
import { isBoundedFlowJson } from './flow-patch';
import { parseBoundedPlayerInputs } from './flow-create-inputs';
import {
  hasOnlyKeys,
  isBoundedText,
  isFlowPosition,
  isLacing,
  isPlainRecord,
  isTrackingMode,
} from './flow-envelope-guards';

export interface FlowCreateRequest {
  version: 1; kind: 'flow.create'; name: string; description?: string;
  nodes: Array<{ id: string; type: string; params?: Record<string, unknown>; label?: string; pos?: [number, number];
    lacing?: Lacing; tracking?: TrackingMode; trackingKey?: string }>;
  edges: Array<{ from: [string, string]; to: [string, string] }>;
  outputs?: Array<{ nodeId: string; port: string; label: string }>;
  inputs?: readonly FlowInput[];
}
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const pair = (v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && v.every((x) => isBoundedText(x, 200));

/** A complete envelope only: never promote a partial response or prose. */
export function parseFlowCreate(input: string): FlowCreateRequest {
  if (input.length > 48_000) throw new Error('Flow create proposal exceeds the text limit');
  const trimmed = input.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(trimmed);
  const raw: unknown = JSON.parse(fenced ? fenced[1] : trimmed);
  if (!isBoundedFlowJson(raw) || !isPlainRecord(raw) || !hasOnlyKeys(raw, ['version', 'kind', 'name', 'description', 'nodes', 'edges', 'outputs', 'inputs'], ['version', 'kind', 'name', 'nodes', 'edges'])
    || raw.version !== 1 || raw.kind !== 'flow.create' || !isBoundedText(raw.name, 120) || (raw.description !== undefined && typeof raw.description !== 'string')
    || (typeof raw.description === 'string' && raw.description.length > 2000)
    || !Array.isArray(raw.nodes) || !raw.nodes.length || raw.nodes.length > 60 || !Array.isArray(raw.edges) || raw.edges.length > 120
    || (raw.outputs !== undefined && (!Array.isArray(raw.outputs) || raw.outputs.length > 20))) throw new Error('Invalid bounded Flow create envelope');

  const nodes: FlowCreateRequest['nodes'] = [];
  for (const node of raw.nodes) {
    if (!isPlainRecord(node) || !hasOnlyKeys(node, ['id', 'type', 'params', 'label', 'pos', 'lacing', 'tracking', 'trackingKey'], ['id', 'type'])
      || typeof node.id !== 'string' || !ID.test(node.id) || !isBoundedText(node.type, 200)
      || (node.params !== undefined && !isPlainRecord(node.params))
      || (node.label !== undefined && !isBoundedText(node.label, 120))
      || (node.trackingKey !== undefined && !isBoundedText(node.trackingKey, 200))
      || (node.lacing !== undefined && !isLacing(node.lacing))
      || (node.tracking !== undefined && !isTrackingMode(node.tracking))
      || (node.pos !== undefined && !isFlowPosition(node.pos))) {
      throw new Error(`Invalid Flow create node: ${isPlainRecord(node) ? String(node.id) : '?'}`);
    }
    nodes.push({
      id: node.id,
      type: node.type,
      ...(node.params !== undefined ? { params: node.params } : {}),
      ...(node.label !== undefined ? { label: node.label } : {}),
      ...(node.pos !== undefined ? { pos: [node.pos[0], node.pos[1]] } : {}),
      ...(node.lacing !== undefined ? { lacing: node.lacing } : {}),
      ...(node.tracking !== undefined ? { tracking: node.tracking } : {}),
      ...(node.trackingKey !== undefined ? { trackingKey: node.trackingKey } : {}),
    });
  }

  const edges: FlowCreateRequest['edges'] = [];
  for (const edge of raw.edges) {
    if (!isPlainRecord(edge) || !hasOnlyKeys(edge, ['from', 'to'], ['from', 'to']) || !pair(edge.from) || !pair(edge.to)) {
      throw new Error('Invalid Flow create edge');
    }
    edges.push({ from: [edge.from[0], edge.from[1]], to: [edge.to[0], edge.to[1]] });
  }

  let outputs: FlowCreateRequest['outputs'];
  if (raw.outputs !== undefined) {
    outputs = [];
    for (const output of raw.outputs) {
      if (!isPlainRecord(output) || !hasOnlyKeys(output, ['nodeId', 'port', 'label'], ['nodeId', 'port', 'label'])
        || !isBoundedText(output.nodeId, 200) || !isBoundedText(output.port, 200) || !isBoundedText(output.label, 120)) {
        throw new Error('Invalid Flow create output');
      }
      outputs.push({ nodeId: output.nodeId, port: output.port, label: output.label });
    }
  }

  const inputs = raw.inputs !== undefined ? parseBoundedPlayerInputs(raw.inputs) : undefined;
  return {
    version: 1,
    kind: 'flow.create',
    name: raw.name,
    ...(raw.description !== undefined ? { description: raw.description } : {}),
    nodes,
    edges,
    ...(outputs !== undefined ? { outputs } : {}),
    ...(inputs !== undefined ? { inputs } : {}),
  };
}
