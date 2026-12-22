/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { FlowNode } from '@ifc-lite/flow';
import {
  hasExactKeys,
  isFlowPosition,
  isNonEmptyString,
  isPlainRecord,
  parseNodeUpdatePatch,
} from './flow-envelope-guards';

export type FlowPatchOperation =
  | { op: 'addNode'; alias: string; type: string; pos: [number, number] }
  | { op: 'removeNode'; node: string }
  | { op: 'moveNode'; node: string; pos: [number, number] }
  | { op: 'setParam'; node: string; param: string; value: unknown }
  | { op: 'unsetParam'; node: string; param: string }
  | { op: 'updateNode'; node: string; patch: Partial<Pick<FlowNode, 'label' | 'lacing' | 'tracking' | 'trackingKey'>> }
  | { op: 'connect'; from: [string, string]; to: [string, string] }
  | { op: 'disconnect'; to: [string, string] }
  | { op: 'rename'; name: string };
/** Debug proposals cite the failing nodes of the captured run; review checks them against native diagnostics. */
export interface FlowPatchDiagnosis { nodes: string[]; explanation: string }
export interface FlowPatch { version: 1; kind: 'flow.patch'; operations: FlowPatchOperation[]; diagnosis?: FlowPatchDiagnosis }
const string = (value: unknown): value is string => isNonEmptyString(value, 200);
const pair = (value: unknown): value is [string, string] => Array.isArray(value) && value.length === 2 && value.every(string);

/** Bound every JSON value before passing it to native graph validation. */
export function isBoundedFlowJson(value: unknown): boolean {
  const pending = [{ value, depth: 0 }];
  let work = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++work > 2500 || item.depth > 8) return false;
    if (typeof item.value === 'number' && !Number.isFinite(item.value)) return false;
    if (['function', 'symbol', 'bigint'].includes(typeof item.value)) return false;
    if (typeof item.value === 'string' && item.value.length > 8000) return false;
    if (item.value && typeof item.value === 'object') {
      if (!Array.isArray(item.value) && Object.getPrototypeOf(item.value) !== Object.prototype) return false;
      for (const [key, child] of Object.entries(item.value)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) return false;
        pending.push({ value: child, depth: item.depth + 1 });
      }
    }
  }
  return true;
}

function parseDiagnosis(value: unknown): FlowPatchDiagnosis | null {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['nodes', 'explanation']) || !Array.isArray(value.nodes)
    || value.nodes.length === 0 || value.nodes.length > 20 || !value.nodes.every(string)
    || typeof value.explanation !== 'string' || value.explanation.trim().length === 0 || value.explanation.length > 2000) {
    return null;
  }
  return { nodes: [...value.nodes], explanation: value.explanation };
}

function parseOperation(value: Record<string, unknown>): FlowPatchOperation | null {
  switch (value.op) {
    case 'addNode':
      if (!hasExactKeys(value, ['op', 'alias', 'type', 'pos']) || !string(value.alias) || !string(value.type) || !isFlowPosition(value.pos)) return null;
      return { op: 'addNode', alias: value.alias, type: value.type, pos: [value.pos[0], value.pos[1]] };
    case 'removeNode':
      if (!hasExactKeys(value, ['op', 'node']) || !string(value.node)) return null;
      return { op: 'removeNode', node: value.node };
    case 'moveNode':
      if (!hasExactKeys(value, ['op', 'node', 'pos']) || !string(value.node) || !isFlowPosition(value.pos)) return null;
      return { op: 'moveNode', node: value.node, pos: [value.pos[0], value.pos[1]] };
    case 'setParam':
      if (!hasExactKeys(value, ['op', 'node', 'param', 'value']) || !string(value.node) || !string(value.param)) return null;
      return { op: 'setParam', node: value.node, param: value.param, value: value.value };
    case 'unsetParam':
      if (!hasExactKeys(value, ['op', 'node', 'param']) || !string(value.node) || !string(value.param)) return null;
      return { op: 'unsetParam', node: value.node, param: value.param };
    case 'connect':
      if (!hasExactKeys(value, ['op', 'from', 'to']) || !pair(value.from) || !pair(value.to)) return null;
      return { op: 'connect', from: [value.from[0], value.from[1]], to: [value.to[0], value.to[1]] };
    case 'disconnect':
      if (!hasExactKeys(value, ['op', 'to']) || !pair(value.to)) return null;
      return { op: 'disconnect', to: [value.to[0], value.to[1]] };
    case 'rename':
      if (!hasExactKeys(value, ['op', 'name']) || !string(value.name)) return null;
      return { op: 'rename', name: value.name };
    case 'updateNode': {
      if (!hasExactKeys(value, ['op', 'node', 'patch']) || !string(value.node)) return null;
      const patch = parseNodeUpdatePatch(value.patch);
      return patch ? { op: 'updateNode', node: value.node, patch } : null;
    }
    default:
      return null;
  }
}

/** A complete envelope only: never promote a partial response or executable code. */
export function parseFlowPatch(text: string): FlowPatch {
  if (text.length > 48_000) throw new Error('Flow patch exceeds the text limit');
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(trimmed);
  const raw: unknown = JSON.parse(fenced ? fenced[1] : trimmed);
  if (!isBoundedFlowJson(raw) || !isPlainRecord(raw)
    || !(hasExactKeys(raw, ['version', 'kind', 'operations']) || hasExactKeys(raw, ['version', 'kind', 'operations', 'diagnosis']))
    || raw.version !== 1 || raw.kind !== 'flow.patch' || !Array.isArray(raw.operations)
    || !raw.operations.length || raw.operations.length > 50) throw new Error('Invalid bounded Flow patch envelope');
  let diagnosis: FlowPatchDiagnosis | undefined;
  if (raw.diagnosis !== undefined) {
    const parsed = parseDiagnosis(raw.diagnosis);
    if (!parsed) throw new Error('Invalid Flow patch diagnosis');
    diagnosis = parsed;
  }
  const operations: FlowPatchOperation[] = [];
  for (const value of raw.operations) {
    if (!isPlainRecord(value)) throw new Error('Invalid Flow operation');
    const operation = parseOperation(value);
    if (!operation) throw new Error(`Invalid Flow operation: ${String(value.op)}`);
    operations.push(operation);
  }
  return diagnosis
    ? { version: 1, kind: 'flow.patch', operations, diagnosis }
    : { version: 1, kind: 'flow.patch', operations };
}
