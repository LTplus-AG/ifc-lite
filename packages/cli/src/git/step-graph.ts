/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lossless STEP record & graph utilities for Git diff and three-way merge:
 * string/comment-aware reference scanning and rewriting, canonical `#id`-free
 * subgraph hashing, styled-item indexing, forward closure, and sequential
 * `#1..#N` renumbering.
 */

import { createHash } from 'node:crypto';
import {
  decodeStepStringLiteral,
  splitStepTopLevel,
  stepStringLiteralEnd,
} from '@ifc-lite/encoding';
import type { ParsedStep, StepRecord } from '@ifc-lite/export';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import { GitIfcLimitError, MAX_STEP_GRAPH_NODES } from './errors.js';

const ATTR_NAMES_CACHE = new Map<string, readonly string[]>();

/** Cached wrapper around `getAttributeNamesAcrossSchemas` so inner loops over 50k+ records stay O(1). */
export function cachedAttributeNames(ifcType: string): readonly string[] {
  let names = ATTR_NAMES_CACHE.get(ifcType);
  if (names === undefined) {
    names = getAttributeNamesAcrossSchemas(ifcType);
    ATTR_NAMES_CACHE.set(ifcType, names);
  }
  return names;
}

export interface MutableStepRecord {
  id: number;
  type: string;
  body: string;
}

/** Records that point at a visited record and therefore belong to its content. */
export interface AttachmentIndex {
  get(id: number): readonly number[] | undefined;
  /** Record id -> signatures of the lists (such as layers) it is a member of. */
  readonly memberSignatures?: ReadonlyMap<number, readonly string[]>;
}

/** Skip a STEP block comment starting at `start`, returning the index past `*\/` (or `text.length`). */
function skipComment(text: string, start: number): number {
  const end = text.indexOf('*/', start + 2);
  return end < 0 ? text.length : end + 2;
}

/** Extract all `#digits` references outside STEP string literals and comments. */
export function refsInStepText(text: string): number[] {
  const refs: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'") {
      const end = stepStringLiteralEnd(text, i);
      i = (end < 0 ? text.length : end) - 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = skipComment(text, i) - 1;
      continue;
    }
    if (ch === '#' && text[i + 1] >= '0' && text[i + 1] <= '9') {
      let j = i + 1;
      while (j < text.length && text[j] >= '0' && text[j] <= '9') j++;
      refs.push(Number(text.slice(i + 1, j)));
      i = j - 1;
    }
  }
  return refs;
}

/** Rewrite every `#digits` reference outside STEP string literals and comments. */
export function rewriteStepRefs(text: string, mapRef: (oldId: number) => string): string {
  let out = '';
  let segmentStart = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'") {
      const end = stepStringLiteralEnd(text, i);
      i = (end < 0 ? text.length : end) - 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = skipComment(text, i) - 1;
      continue;
    }
    if (ch === '#' && text[i + 1] >= '0' && text[i + 1] <= '9') {
      let j = i + 1;
      while (j < text.length && text[j] >= '0' && text[j] <= '9') j++;
      out += text.slice(segmentStart, i) + mapRef(Number(text.slice(i + 1, j)));
      segmentStart = j;
      i = j - 1;
    }
  }
  return segmentStart === 0 ? text : out + text.slice(segmentStart);
}

/** Strip surrounding STEP whitespace and block comments from a slot token. */
export function stripSlotTrivia(slot: string): string {
  let start = 0;
  let end = slot.length;
  while (start < end) {
    if (slot[start] === '/' && slot[start + 1] === '*') {
      start = skipComment(slot, start);
    } else if (/\s/.test(slot[start])) {
      start++;
    } else {
      break;
    }
  }
  while (end > start && /\s/.test(slot[end - 1])) end--;
  return slot.slice(start, end);
}

/** Parse a single-reference slot `#123` -> `123`, or `null` for `$` / non-refs. */
export function slotRefId(slot: string): number | null {
  const trimmed = stripSlotTrivia(slot);
  const match = /^#(\d+)$/.exec(trimmed);
  return match ? Number(match[1]) : null;
}

/** Parse a parenthesized reference list `(#1,#2)` -> `[1, 2]`, or `null` if not a ref list. */
export function slotRefList(slot: string): number[] | null {
  const trimmed = stripSlotTrivia(slot);
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return null;
  const inner = stripSlotTrivia(trimmed.slice(1, -1));
  if (inner === '') return [];
  const items = splitStepTopLevel(inner);
  const ids: number[] = [];
  for (const item of items) {
    const id = slotRefId(item);
    if (id === null) return null;
    ids.push(id);
  }
  return ids;
}

/** Format a list of express IDs as a STEP SET/LIST literal `(#1,#2)`. */
export function formatRefList(ids: readonly number[]): string {
  return `(${ids.map((id) => `#${id}`).join(',')})`;
}

/** Decode a STEP string literal slot `'...'` to its Unicode string, or `null` if not a string literal. */
export function decodeSlotString(slot: string): string | null {
  const trimmed = stripSlotTrivia(slot);
  if (!trimmed.startsWith("'") || !trimmed.endsWith("'") || trimmed.length < 2) return null;
  if (stepStringLiteralEnd(trimmed, 0) !== trimmed.length) return null;
  return decodeStepStringLiteral(trimmed.slice(1, -1));
}

/** Normalize whitespace outside STEP string literals/comments so formatting-only diffs fold. */
export function normalizeStepToken(token: string): string {
  let out = '';
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === "'") {
      const end = stepStringLiteralEnd(token, i);
      const stop = end < 0 ? token.length : end;
      out += token.slice(i, stop);
      i = stop - 1;
      continue;
    }
    if (ch === '/' && token[i + 1] === '*') {
      i = skipComment(token, i) - 1;
      continue;
    }
    if (/\s/.test(ch)) continue;
    out += ch;
  }
  return out;
}

/** Split a STEP record's body into its top-level argument slots. */
export function parseStepRecordSlots(record: Pick<StepRecord, 'body'>): string[] {
  if (stripSlotTrivia(record.body) === '') return [];
  return splitStepTopLevel(record.body);
}

/**
 * Index `IFCSTYLEDITEM` records by the geometry item express ID they style
 * (slot 0 = `Item`). Enables both canonical geometry hashing and subgraph
 * copying to preserve visual presentation styles.
 */
export function buildStyledItemIndex(parsed: ParsedStep): Map<number, number[]> {
  const index = new Map<number, number[]>();
  for (const record of parsed.instances.values()) {
    if (record.type !== 'IFCSTYLEDITEM') continue;
    const slots = parseStepRecordSlots(record);
    if (slots.length === 0) continue;
    const itemId = slotRefId(slots[0]);
    if (itemId === null) continue;
    const list = index.get(itemId);
    if (list) list.push(record.id);
    else index.set(itemId, [record.id]);
  }
  return index;
}

/**
 * Compute a deterministic, `#id`-independent SHA-256 hash of a STEP reference
 * subgraph rooted at `rootIds`.
 *
 * - Assigns canonical local labels (`@0`, `@1`, ...) in deterministic DFS order.
 * - Any referenced ID present in `anchors` (other than a starting root) emits
 *   `@anchor:<key>` instead of traversing into shared parent/sibling objects.
 * - Includes sorted canonical hashes of the records `attachments` holds for a
 *   visited record, and the lists (layers) it is a member of.
 * - Enforces an explicit node budget (`maxNodes`) so cycles or large DAGs never
 *   hang or overflow the call stack.
 */
export function canonicalSubgraphHash(
  rootIds: readonly number[],
  parsed: ParsedStep,
  anchors: ReadonlyMap<number, string>,
  attachments: AttachmentIndex,
  maxNodes = MAX_STEP_GRAPH_NODES,
  pinned?: readonly [id: number, label: string],
): string {
  const rootSet = new Set(rootIds);
  const localLabel = new Map<number, string>();
  const queue: number[] = [];
  const emitted: string[] = [];
  const visitedGeomIds: number[] = [];
  let nextLocal = 0;

  const labelFor = (id: number): string => {
    if (!rootSet.has(id)) {
      const anchor = pinned?.[0] === id ? pinned[1] : anchors.get(id);
      if (anchor !== undefined) return `@anchor:${anchor}`;
    }
    let label = localLabel.get(id);
    if (label !== undefined) return label;
    if (!parsed.instances.has(id)) return `@missing:${id}`;
    if (nextLocal >= maxNodes) {
      throw new GitIfcLimitError(
        'graph-budget',
        `STEP reference graph exceeded ${maxNodes} nodes while hashing subgraph.`,
      );
    }
    label = `@${nextLocal++}`;
    localLabel.set(id, label);
    queue.push(id);
    return label;
  };

  const rootLabels = rootIds.map((id) => labelFor(id));
  emitted.push(`ROOTS(${rootLabels.join(',')})`);

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    const record = parsed.instances.get(id);
    if (!record) continue;
    visitedGeomIds.push(id);
    const rewrittenBody = rewriteStepRefs(normalizeStepToken(record.body), labelFor);
    emitted.push(`${localLabel.get(id)}=${record.type}(${rewrittenBody})`);
  }

  // Add what is attached to the visited records, sorted deterministically.
  const nested: AttachmentIndex = { get: () => undefined, memberSignatures: attachments.memberSignatures };
  const styleSignatures: string[] = [];
  for (const itemId of visitedGeomIds) {
    const targetLabel = localLabel.get(itemId) ?? `@${itemId}`;
    for (const list of attachments.memberSignatures?.get(itemId) ?? []) styleSignatures.push(`${targetLabel}:${list}`);
    for (const styleId of attachments.get(itemId) ?? []) {
      // An attachment inside the visited graph is already part of the hash.
      if (localLabel.has(styleId)) continue;
      const styleHash = canonicalSubgraphHash(
        [styleId],
        parsed,
        anchors,
        nested,
        maxNodes,
        [itemId, targetLabel],
      );
      styleSignatures.push(`${targetLabel}:${styleHash}`);
    }
  }
  if (styleSignatures.length > 0) {
    styleSignatures.sort();
    emitted.push(`STYLES(${styleSignatures.join(',')})`);
  }

  return `sha256:${createHash('sha256').update(emitted.join('\n')).digest('hex')}`;
}

/**
 * Iterative work-budgeted forward closure from `seeds`, stopping before
 * `stopIds` and pulling in `IFCSTYLEDITEM` records attached to visited items.
 */
export function collectForwardClosure(
  seeds: Iterable<number>,
  records: ReadonlyMap<number, Pick<StepRecord, 'id' | 'type' | 'body'>>,
  options: {
    stopIds?: ReadonlySet<number>;
    styledIndex?: ReadonlyMap<number, readonly number[]>;
    maxNodes?: number;
  } = {},
): Set<number> {
  const maxNodes = options.maxNodes ?? MAX_STEP_GRAPH_NODES;
  const visited = new Set<number>();
  const stack: number[] = [];

  for (const seed of seeds) {
    if (!visited.has(seed) && records.has(seed)) {
      visited.add(seed);
      stack.push(seed);
    }
  }

  while (stack.length > 0) {
    const id = stack.pop()!;
    const record = records.get(id);
    if (!record) continue;
    for (const ref of refsInStepText(record.body)) {
      if (visited.has(ref) || options.stopIds?.has(ref) || !records.has(ref)) continue;
      if (visited.size >= maxNodes) {
        throw new GitIfcLimitError(
          'graph-budget',
          `STEP closure walk exceeded ${maxNodes} records.`,
        );
      }
      visited.add(ref);
      stack.push(ref);
    }
    const styled = options.styledIndex?.get(id);
    if (styled) {
      for (const styleId of styled) {
        if (visited.has(styleId) || options.stopIds?.has(styleId) || !records.has(styleId)) continue;
        if (visited.size >= maxNodes) {
          throw new GitIfcLimitError(
            'graph-budget',
            `STEP closure walk exceeded ${maxNodes} records.`,
          );
        }
        visited.add(styleId);
        stack.push(styleId);
      }
    }
  }

  return visited;
}

/**
 * Renumber a set of STEP records cleanly to consecutive IDs `#1..#N` (skipping
 * any pre-existing dangling reference IDs so they never collide with real
 * records), rewrite all `#id` references outside strings/comments, and emit a
 * valid ISO-10303-21 STEP file.
 */
export function renumberRecordsSequential(
  header: string,
  records: readonly MutableStepRecord[],
): { text: string; idMap: Map<number, number>; danglingReferences: number[] } {
  const sorted = [...records].sort((a, b) => a.id - b.id);
  const declared = new Set<number>(sorted.map((r) => r.id));
  const danglingSet = new Set<number>();
  for (const record of sorted) {
    for (const ref of refsInStepText(record.body)) {
      if (!declared.has(ref)) danglingSet.add(ref);
    }
  }
  const danglingReferences = [...danglingSet].sort((a, b) => a - b);

  const idMap = new Map<number, number>();
  let nextId = 1;
  for (const record of sorted) {
    while (danglingSet.has(nextId)) nextId++;
    idMap.set(record.id, nextId++);
  }

  const normalizedHeader = header.endsWith('\n') ? header : `${header}\n`;
  const lines = sorted.map((record) => {
    const newId = idMap.get(record.id)!;
    const rewrittenBody = rewriteStepRefs(record.body, (oldId) => `#${idMap.get(oldId) ?? oldId}`);
    return `#${newId}= ${record.type}(${rewrittenBody});`;
  });

  const body = lines.length > 0 ? `${lines.join('\n')}\n` : '';
  return {
    text: `${normalizedHeader}${body}ENDSEC;\nEND-ISO-10303-21;\n`,
    idMap,
    danglingReferences,
  };
}
