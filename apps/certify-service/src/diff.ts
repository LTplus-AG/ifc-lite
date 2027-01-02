/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Pairs the findings of the verified programs with those of `ifcopenshell.validate --rules --json`. */

import type { ReceiptFinding } from '@ifc-lite/certify-receipt';

export interface ReferenceFinding {
  rule: string;
  message: string;
  instance?: number;
  entity?: string;
}

export interface DiffRow {
  rule: string;
  instance?: number;
  entity?: string;
  /** Message of each side, when that side reports the problem. */
  verified?: string;
  reference?: string;
}

export interface Diff {
  matched: number;
  onlyVerified: number;
  onlyReference: number;
  /** Differences first, then matches, up to the limit. */
  rows: DiffRow[];
  truncated: boolean;
}

const last = (name: string | undefined): string => (name ?? '').split('.').at(-1)!.toLowerCase();
const idAfter = (marker: string, message: string): number | undefined => {
  const match = new RegExp(`${marker}:\\s+#(\\d+)=`).exec(message);
  return match ? Number(match[1]) : undefined;
};

/** `rule` is a label to show. `key` is what both sides are compared by. */
interface Keyed {
  key: string;
  row: DiffRow;
}

/** UNIQUE rules concern two instances and the tools name them in either order. */
const pair = (a: number | undefined, b: number | undefined): string => [a, b].filter(id => id !== undefined).sort((x, y) => x! - y!).join(',');

export function verifiedKey({ category, rule, instance, attribute, message }: ReceiptFinding): string {
  if (category === 'global_rule') return `global:${rule.split('.')[0].toLowerCase()}`;
  if (category === 'unique_rule') return `${rule.toLowerCase()}|${pair(instance, Number(/#(\d+)/.exec(message)?.[1]) || undefined)}`;
  if (category === 'schema' && attribute) return `${rule === 'invalid-derived-marker' ? 'invalid-type' : rule}:${last(attribute)}|${instance ?? ''}`;
  return `${rule.toLowerCase()}|${instance ?? ''}`;
}

interface Statement {
  level?: unknown;
  type?: unknown;
  message?: unknown;
  instance?: unknown;
  attribute?: unknown;
}

function referenceRule(type: string, attribute: string, message: string): string {
  if (type.endsWith('_rule') && type !== 'global_rule') return attribute.toLowerCase();
  if (type === 'global_rule') return `global:${attribute.split('.')[0].toLowerCase()}`;
  if (message.startsWith('Attribute not optional')) return `not-optional:${last(attribute)}`;
  if (message.startsWith('Attribute is derived in subtype')) return `derived-in-subtype:${last(attribute)}`;
  if (message.startsWith('With inverse:')) return `inverse-cardinality:${last(attribute)}`;
  if (message.startsWith('With attribute:') || message.startsWith('Invalid attribute value')) return `invalid-type:${last(attribute)}`;
  if (message.includes('IfcGloballyUniqueId base64')) return 'guid-format';
  if (/^Entity \w+ is abstract/.test(message)) return 'abstract';
  if (/^Expected \d+ attribute values/.test(message)) return 'attribute-count';
  return message.split('\n')[0].slice(0, 80).toLowerCase();
}

function reference(statement: Statement): Keyed | undefined {
  if (statement.level !== 'error') return undefined;
  const message = String(statement.message ?? '');
  const text = typeof statement.instance === 'string' ? statement.instance : '';
  const [, id, entity] = /^#(\d+)\s*=\s*(\w+)/.exec(text) ?? [];
  const attribute = typeof statement.attribute === 'string' ? statement.attribute : '';
  const type = typeof statement.type === 'string' ? statement.type : 'schema';
  const unique = /Rule (Ifc\w+\.UR\d+)/.exec(message)?.[1];
  const instance = id ? Number(id) : idAfter('On instance', message);
  const row: DiffRow = {
    rule: unique ?? (attribute || type), reference: message.split('\n\nOn instance:')[0].slice(0, 400).toWellFormed(),
    ...(instance !== undefined ? { instance } : {}), ...(entity ? { entity } : {}),
  };
  if (unique) return { key: `${unique.toLowerCase()}|${pair(instance, idAfter('Violated by', message))}`, row };
  const rule = referenceRule(type, attribute, message);
  return { key: rule.startsWith('global:') ? rule : `${rule}|${instance ?? ''}`, row };
}

/** One JSON object per line. Lines of other text are the tool's own remarks. */
export function parseReference(stdout: string): Keyed[] {
  const out: Keyed[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue;
    const found = reference(JSON.parse(line) as Statement);
    if (found) out.push(found);
  }
  return out;
}

export function diffFindings(verified: readonly ReceiptFinding[], other: readonly Keyed[], limit = 2000): Diff {
  const pending = new Map<string, DiffRow[]>();
  for (const { key, row } of other) {
    const list = pending.get(key);
    if (list) list.push(row);
    else pending.set(key, [row]);
  }
  const matches: DiffRow[] = [];
  const differences: DiffRow[] = [];
  for (const finding of verified) {
    const found = pending.get(verifiedKey(finding))?.shift();
    const { rule, instance, entity, message } = finding;
    const label = finding.category === 'schema' && finding.attribute ? `${rule} ${finding.attribute}` : rule;
    const row: DiffRow = { rule: label, ...(instance !== undefined ? { instance } : {}), ...(entity !== undefined ? { entity } : {}), verified: message };
    if (found) matches.push({ ...row, reference: found.reference });
    else differences.push(row);
  }
  const onlyVerified = differences.length;
  differences.push(...[...pending.values()].flat());
  const rows = [...differences, ...matches];
  return {
    matched: matches.length, onlyVerified, onlyReference: differences.length - onlyVerified,
    rows: rows.slice(0, limit), truncated: rows.length > limit,
  };
}
