/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Remedies for a batch the gate refused: resubmit it with one of the gate's
 * ranked candidates in place of the offending literal, or (for an undeclared
 * custom property set) with a deliberate declaration in front. The result is
 * a NEW batch that goes through the gate again; nothing here bypasses it.
 */

import { uuidv7, type GateIssue, type StudioOp } from '@ifc-lite/ids-authoring';
import { declarePsetOp } from './ops';

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface ParsedPayloadPath {
  opIndex: number;
  segments: Array<string | number>;
}

/** `ops[2].payload.facet.baseName` → `{ opIndex: 2, segments: ['facet', 'baseName'] }`. */
function parsePayloadPath(path: string): ParsedPayloadPath | null {
  const match = /^ops\[(\d+)\]\.payload((?:\.[A-Za-z_$][\w$]*|\[\d+\])+)$/.exec(path);
  if (!match) return null;
  const segments = [...match[2].matchAll(/\.([A-Za-z_$][\w$]*)|\[(\d+)\]/g)].map((m) => (m[1] ?? Number(m[2])));
  if (segments.some((segment) => typeof segment === 'string' && FORBIDDEN_PATH_KEYS.has(segment))) {
    return null;
  }
  return { opIndex: Number(match[1]), segments };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readOwnChild(container: unknown, key: string | number): unknown {
  if (Array.isArray(container)) {
    return typeof key === 'number' && key >= 0 && key < container.length && Object.hasOwn(container, key)
      ? container[key]
      : undefined;
  }
  if (isRecord(container) && typeof key === 'string' && Object.hasOwn(container, key)) {
    return container[key];
  }
  return undefined;
}

/** Fresh op ids: a resubmitted batch is a new batch. */
function renew(ops: readonly StudioOp[]): StudioOp[] {
  return ops.map((op) => ({ ...op, opId: uuidv7() }));
}

/**
 * The batch with `candidate` written where the issue points: into an
 * `equals` draft's value, or over a plain string inside `op.payload`. `null`
 * when the issue does not point at a substitutable literal.
 */
export function withCandidate(ops: readonly StudioOp[], issue: GateIssue, candidate: string): StudioOp[] | null {
  const parsed = parsePayloadPath(issue.path);
  if (!parsed) return null;
  const copy = structuredClone(ops);
  const targetOp = copy[parsed.opIndex];
  if (!targetOp) return null;
  let parent: unknown = targetOp.payload;
  for (const key of parsed.segments.slice(0, -1)) {
    const next = readOwnChild(parent, key);
    if (next === undefined) return null;
    parent = next;
  }
  const last = parsed.segments[parsed.segments.length - 1];
  const target = readOwnChild(parent, last);
  if (isRecord(target) && target.kind === 'equals') target.value = candidate;
  else if (typeof target === 'string' && isRecord(parent) && typeof last === 'string') parent[last] = candidate;
  else return null;
  return renew(copy);
}

/** For GATE-CUST-001 (an undeclared custom set): declare it, then the same batch. */
export function withCustomDeclaration(ops: readonly StudioOp[], issue: GateIssue): StudioOp[] | null {
  if (issue.code !== 'GATE-CUST-001' || !issue.value) return null;
  return [declarePsetOp(issue.value), ...renew(ops)];
}
