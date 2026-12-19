/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a diagnostic of the ifcx-param evaluator belongs in the JSON text.
 * An error inside expression text carries a JSON Pointer to the string and
 * offsets in its DECODED value, so an escape (`\"`, `\u00e9`) moves every
 * position after it. Any other diagnostic carries a field path only.
 */

import type { Entry } from 'ifcx-param';
import { decodeString, type JsonNode } from './json-scan.js';

export interface TextRange { from: number; to: number }

type Located = Pick<Entry, 'diagnostic' | 'pointer' | 'start' | 'end'>;

/** What a path leads to: the node, and the range that marks it. */
interface Target { node: JsonNode; mark: TextRange; exact: boolean }

export function locateEntry(text: string, root: JsonNode, entry: Located): TextRange {
  if (entry.pointer !== undefined && entry.start !== undefined) {
    const { node, exact } = follow(root, entry.pointer);
    if (exact && node.kind === 'string') return spanInString(text, node, entry.start, entry.end ?? entry.start);
  }
  const path = entry.diagnostic.path ?? '#';
  const hash = path.indexOf('#');
  // `site#/inputs/x`: the path is in a definition this one uses, so mark the use.
  // The evaluator cuts a long path, so the `#` can be missing; only a site starts without one.
  if (hash !== 0) return markOf(useSite(text, root, hash < 0 ? path : path.slice(0, hash)) ?? root);
  return follow(root, path.slice(1)).mark;
}

/** The deepest existing node on a JSON Pointer. */
function follow(root: JsonNode, pointer: string): Target {
  let target: Target = { node: root, mark: markOf(root), exact: true };
  for (const token of pointer.split('/').slice(1)) {
    const next = child(target.node, token.replaceAll('~1', '/').replaceAll('~0', '~'));
    if (!next) return { ...target, exact: false };
    target = next;
  }
  return target;
}

function child(node: JsonNode, name: string): Target | undefined {
  if (node.kind === 'object') {
    const member = node.members.get(name);
    if (!member) return undefined;
    const container = member.value.kind === 'object' || member.value.kind === 'array';
    return { node: member.value, exact: true, mark: { from: member.keyFrom, to: container ? member.keyTo : member.value.to } };
  }
  if (node.kind !== 'array' || !/^(?:0|[1-9]\d*)$/.test(name)) return undefined;
  const item = node.items[Number(name)];
  return item && { node: item, mark: markOf(item), exact: true };
}

/** An object or array is marked by its opening bracket: marking all of it hides where it starts. */
function markOf(node: JsonNode): TextRange {
  return { from: node.from, to: node.kind === 'object' || node.kind === 'array' ? node.from + 1 : node.to };
}

/** The one `use` op a site names, by the outermost id without its repeat keys. */
function useSite(text: string, root: JsonNode, site: string): JsonNode | undefined {
  const id = site.split(/[:/]/, 1)[0];
  const found: JsonNode[] = [];
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node.kind === 'array') for (const item of node.items) stack.push(item);
    if (node.kind !== 'object') continue;
    if (stringMember(text, node, 'op') === 'use' && stringMember(text, node, 'id') === id) found.push(node);
    for (const member of node.members.values()) stack.push(member.value);
  }
  return found.length === 1 ? found[0] : undefined;
}

function stringMember(text: string, node: JsonNode & { kind: 'object' }, name: string): string | undefined {
  const value = node.members.get(name)?.value;
  return value?.kind === 'string' ? decodeString(text, value.from, value.to) : undefined;
}

/** Offsets in the decoded string to offsets in the text, kept between the quotes. */
function spanInString(text: string, node: JsonNode, start: number, end: number): TextRange {
  const close = node.to - 1;
  let at = node.from + 1;
  let unit = 0;
  const advanceTo = (offset: number) => {
    for (; unit < offset && at < close; unit += 1) at += text[at] !== '\\' ? 1 : text[at + 1] === 'u' ? 6 : 2;
    return at;
  };
  const from = advanceTo(start);
  return { from, to: advanceTo(Math.max(start, end)) };
}
