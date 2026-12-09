// SPDX-License-Identifier: MPL-2.0

import { byteView, indexStep, recordTokens, StepReadError } from './records.mjs';
import { compareRenumbered } from './graph.mjs';
export { compareIfcx } from './ifcx-compare.mjs';

const equal = (left, right) => left.length === right.length && left.every((value, i) => value === right[i]);

function mismatch(left, right) {
  const index = left.findIndex((token, i) => token !== right[i]);
  const a = left[index];
  const b = right[index];
  if (!a || !b || left.length !== right.length) return 'attribute structure changed';
  if (a.startsWith('#') || b.startsWith('#')) return 'reference changed';
  if (a.startsWith("'") || b.startsWith("'")) return 'string bytes changed';
  if (/^[IR]:/.test(a) || /^[IR]:/.test(b)) return 'numeric value or kind changed';
  if (a === '$' || b === '$' || a === '*' || b === '*') return 'omitted or derived value changed';
  if (a.startsWith('.') || b.startsWith('.')) return 'enumeration changed';
  return 'entity or attribute token changed';
}

function compareRecords(left, right, allowRenumbering) {
  if (left.duplicateIds.size || right.duplicateIds.size) {
    return { status: 'inconclusive', cause: 'duplicate instance IDs' };
  }
  if (left.records.size !== right.records.size) {
    return { status: 'fail', cause: 'entity count changed', before: left.records.size, after: right.records.size };
  }
  let different;
  for (const [id, span] of left.records) {
    const other = right.records.get(id);
    if (!other) {
      different = { status: 'fail', cause: 'instance ID changed', id };
      break;
    }
    if (left.text.slice(span.body, span.end) === right.text.slice(other.body, other.end)) {
      recordTokens(left, span);
      continue;
    }
    const a = recordTokens(left, span);
    const b = recordTokens(right, other);
    if (!equal(a, b)) {
      different = { status: 'fail', cause: mismatch(a, b), id };
      break;
    }
  }
  if (!different) return { status: 'pass', correspondence: 'stable IDs' };
  if (!allowRenumbering) return different;
  const graph = compareRenumbered(left, right);
  return graph.status === 'fail' ? different : graph;
}

/**
 * Compare IFC DATA and the exact FILE_SCHEMA, with header metadata reported
 * independently. Whitespace, comments and BOMs count only for byte identity. Aggregate order is significant, including EXPRESS SETs.
 * This conservative rule catches order churn and avoids guessing slot types.
 */
export function compareStep(before, after, { allowRenumbering = true } = {}) {
  try {
    const left = indexStep(byteView(before));
    const bytesIdentical = before.byteLength === after.byteLength && Buffer.compare(before, after) === 0;
    if (bytesIdentical) {
      if (left.duplicateIds.size) {
        return { status: 'inconclusive', cause: 'duplicate instance IDs', bytesIdentical: true, headerEqual: true };
      }
      for (const span of left.records.values()) recordTokens(left, span);
      return { status: 'pass', bytesIdentical: true, headerEqual: true, correspondence: 'identical bytes' };
    }
    const right = indexStep(byteView(after));
    const headerEqual = equal(left.headers, right.headers);
    const result = left.schema === right.schema
      ? compareRecords(left, right, allowRenumbering)
      : { status: 'fail', cause: 'FILE_SCHEMA changed' };
    return { ...result, bytesIdentical: false, headerEqual };
  } catch (error) {
    if (!(error instanceof StepReadError)) throw error;
    return { status: 'inconclusive', cause: 'unsupported or malformed STEP framing', detail: error.message };
  }
}
