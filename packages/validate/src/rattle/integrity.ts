/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Explains why the verified programs refuse a file: syntax, repeated ids, dangling references or unknown entities. */

import { Ref, Typed, type Value } from '../runtime/values.js';
import type { RattleFinding, SourceIndex } from './source-index.js';
import { RattleExecutionError } from './run.js';

/** `ifc-check` exit statuses. */
const SYNTAX = 1, DUPLICATE_ID = 2, DANGLING = 3;

function* references(value: Value): Generator<number> {
  // The verified parser bounds argument nesting at 128 levels.
  if (value instanceof Ref) yield value.id;
  else if (value instanceof Typed) yield* references(value.value);
  else if (Array.isArray(value)) for (const item of value) yield* references(item);
}

export function refusalFindings(index: SourceIndex, status: number, errorOffset: number | undefined, out: RattleFinding[]): void {
  const before = out.length;
  if ((status === SYNTAX) !== (errorOffset !== undefined)) throw new RattleExecutionError('ifc-check and ifc-parse disagree about the file syntax');
  if (errorOffset !== undefined) {
    out.push({
      category: 'schema', rule: 'record-syntax', check: 'integrity', span: { start: errorOffset, end: errorOffset },
      message: `The file is not valid IFC-SPF at byte ${errorOffset}; ${index.rows.length} record(s) before it were accepted`,
    });
    return;
  }
  if (status === DUPLICATE_ID) {
    const seen = new Set<number>();
    for (const row of index.rows) {
      if (seen.has(row.id)) {
        out.push({ category: 'schema', rule: 'duplicate-id', instance: row.id, check: 'integrity', span: row.record, message: `Duplicate STEP instance #${row.id}` });
      }
      seen.add(row.id);
    }
  }
  if (status === DANGLING) {
    const ids = new Set(index.rows.map(row => row.id));
    for (const row of index.rows) {
      for (const target of new Set(references(index.attributes(row.id)))) {
        if (ids.has(target)) continue;
        const entity = index.entityOf(row);
        out.push({
          category: 'schema', rule: 'reference-integrity', instance: row.id, ...(entity ? { entity: entity.name } : {}),
          check: 'integrity', span: row.record, message: `#${row.id} refers to #${target}, which the file does not define`,
        });
      }
    }
  }
  if (status !== 0 && out.length === before) {
    out.push({
      category: 'schema', rule: status === DANGLING ? 'reference-integrity' : 'duplicate-id', check: 'integrity',
      message: status === DANGLING ? 'A reference has no target in the file' : 'An instance id occurs more than once',
    });
  }
  for (const row of index.rows) {
    if (index.entityOf(row)) continue;
    out.push({
      category: 'schema', rule: 'unknown-entity', instance: row.id, check: 'integrity', span: row.record,
      message: `${index.text(row.keyword)} is not an entity of ${index.schema.name}`,
    });
  }
}
