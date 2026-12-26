// SPDX-License-Identifier: MPL-2.0
// #15337. The overlay displays the latest edit. The STEP writer may have to
// look behind it, including in a room with no journal or after a restore.
import { snapshotAttributeValue } from './snapshot-attribute-value.js';
import type { AttributeMutation, IfcAttributeValue, Mutation } from './types.js';

type Candidate = IfcAttributeValue[] | null | string;
type Stored = (AttributeMutation | Mutation) & { earlierLists?: Candidate[] };

export function earlierLists(row?: Stored): Candidate[] | undefined {
  return row?.earlierLists;
}

/** Capture the pre-edit order for Undo. A positional write supersedes all
 * earlier edits but undoing it must restore the named row's own predecessors. */
export function copyOrder(row?: Stored) {
  return row?.earlierLists ? { earlierLists: snapshotAttributeValue(row.earlierLists) } : {};
}

// Only the writer knows which of these forms the declaration accepts.
// Within a form all values have the same eligibility, so retain at most
// one of each, newest first, and at most one preceding positional edit.
function form(text: string) {
  const s = text.trim();
  if (!s || s === '$') return 'clear';
  if (s === '*' || /^#\d+$/.test(s)) return 'references';
  if (!s.startsWith('(') || !s.endsWith(')')) return;
  const inner = s.slice(1, -1).trim();
  if (!inner) return 'empty';
  if (inner.split(',').every(t => /^#\d+$/.test(t.trim()))) return 'references';
}

export function listOrderBefore(
  previous: AttributeMutation | undefined, positional: IfcAttributeValue | undefined, undo?: Mutation,
) {
  if (undo) return copyOrder(undo);
  if (positional === null || Array.isArray(positional) || positional === '$' || positional === '*') {
    return { earlierLists: [positional === '$' ? null : snapshotAttributeValue(positional)] };
  }
  if (!previous) return {};
  const kind = form(previous.value);
  if (!kind) return copyOrder(previous);
  const older = earlierLists(previous)?.filter(item => typeof item !== 'string' || form(item) !== kind) ?? [];
  return { earlierLists: [previous.value, ...older] };
}
