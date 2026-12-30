/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Source records by instance id, located by the verified parser and named with the generated schema. */

import type { ValidationFinding } from '../engine/findings.js';
import type { SchemaRuntime, ResolvedEntity } from '../runtime/schema-runtime.js';
import { readStepRecord, StepRecordError } from '../runtime/step-reader.js';
import type { Value } from '../runtime/values.js';
import type { RecordRow, SourceSpan } from './protocol.js';
import { RattleExecutionError } from './run.js';

/** The verified program that decided a finding. */
export type RattleCheck = 'integrity' | 'field-ledger' | 'shape-wr11' | 'inverse' | 'unique' | 'single-project' | 'placement'
  | 'entity-where' | 'attribute-type';

export interface RattleFinding extends ValidationFinding {
  check: RattleCheck;
  /** Byte range in the validated source: the attribute for a field finding, otherwise the whole record. */
  span?: SourceSpan;
}

export class SourceIndex {
  private readonly records = new Map<number, RecordRow>();

  constructor(readonly source: Buffer, readonly rows: readonly RecordRow[], readonly schema: SchemaRuntime) {
    for (const row of rows) if (!this.records.has(row.id)) this.records.set(row.id, row);
  }

  text(span: SourceSpan): string {
    return this.source.toString('latin1', span.start, span.end);
  }

  record(id: number): RecordRow {
    const row = this.records.get(id);
    if (!row) throw new RattleExecutionError(`A verified report names #${id}, which ifc-parse did not list`);
    return row;
  }

  entityOf(row: RecordRow): ResolvedEntity | undefined {
    return this.schema.entity(this.text(row.keyword));
  }

  entity(id: number): ResolvedEntity {
    const row = this.record(id);
    const entity = this.entityOf(row);
    if (!entity) throw new RattleExecutionError(`A verified report accepts ${this.text(row.keyword)}, which ${this.schema.name} does not declare`);
    return entity;
  }

  /** Attribute values, used to name the cause of a verdict and never to reach one. */
  attributes(id: number): Value[] {
    const row = this.records.get(id);
    if (!row) return [];
    try {
      return readStepRecord(this.text(row.record)).attributes;
    } catch (error) {
      if (!(error instanceof StepRecordError)) throw error;
      return [];
    }
  }
}
