/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Readers for the line protocols of the verified programs. An unexpected line is an error, never a pass. */

import { RattleExecutionError } from './run.js';

/** Half-open byte range in the validated source. */
export interface SourceSpan {
  start: number;
  end: number;
}

export interface RecordRow {
  id: number;
  keyword: SourceSpan;
  record: SourceSpan;
}

/** `ifc-parse`: every DATA record in order, and the offset of the first unaccepted byte. */
export interface ParseReport {
  rows: RecordRow[];
  errorOffset?: number;
}

export interface LedgerField extends SourceSpan {
  policy: number;
  verdict: number;
}

export interface LedgerRow {
  id: number;
  /** Position in the name-sorted entity table of the schema. */
  entity: number;
  arity: number;
  /** Bit 0: wrong attribute count. Bit 1: abstract entity. */
  status: number;
  fields: LedgerField[];
}

export interface TypeField extends SourceSpan {
  /** The field ledger's verdict for the same field. */
  ledger: number;
  /** False when the value lies outside the declared type, or the field is surplus. */
  ok: boolean;
}

export interface TypeRow {
  id: number;
  /** Position in the name-sorted entity table of the schema. */
  entity: number;
  fields: TypeField[];
}

export type RelationRow =
  | { kind: 'inverse'; rule: number; id: number; count: number; ok: boolean }
  | { kind: 'unique'; rule: number; id: number; first: number; ok: boolean }
  | { kind: 'unset'; rule: number; id: number };

export type PlacementRow =
  | { kind: 'rational' | 'irrational'; id: number }
  | { kind: 'error'; id: number; code: number };

function* lines(program: string, report: Buffer): Generator<{ tag: string; values: number[] }> {
  let start = 0;
  while (start < report.length) {
    const end = report.indexOf(10, start);
    const line = report.toString('latin1', start, end < 0 ? report.length : end);
    if (end < 0 || !/^[A-Z](?: -?\d+)+$/.test(line)) throw new RattleExecutionError(`${program} wrote an unexpected line: ${line.slice(0, 80)}`);
    yield { tag: line[0], values: line.slice(2).split(' ').map(Number) };
    start = end + 1;
  }
}

function unexpected(program: string, tag: string, values: number[]): never {
  throw new RattleExecutionError(`${program} wrote an unexpected line: ${[tag, ...values.slice(0, 8)].join(' ')}`);
}

export function readParseReport(report: Buffer): ParseReport {
  const out: ParseReport = { rows: [] };
  for (const { tag, values } of lines('ifc-parse', report)) {
    if (out.errorOffset !== undefined) unexpected('ifc-parse', tag, values);
    if (tag === 'E' && values.length === 1) out.errorOffset = values[0];
    else if (tag === 'R' && values.length === 5) {
      const [id, keywordStart, keywordEnd, start, end] = values;
      out.rows.push({ id, keyword: { start: keywordStart, end: keywordEnd }, record: { start, end } });
    } else unexpected('ifc-parse', tag, values);
  }
  return out;
}

export function* readLedger(report: Buffer): Generator<LedgerRow> {
  for (const { tag, values } of lines('ledger', report)) {
    if (tag !== 'R' || values.length < 4 || values.length % 4 !== 0 || values[3] > 3) unexpected('ledger', tag, values);
    const [id, entity, arity, status] = values;
    const fields: LedgerField[] = [];
    for (let i = 4; i < values.length; i += 4) {
      fields.push({ start: values[i], end: values[i + 1], policy: values[i + 2], verdict: values[i + 3] });
    }
    yield { id, entity, arity, status, fields };
  }
}

/**
 * The row of `ifc-schema-check` (`ifc-certify` in earlier releases) in place of all WR11 verdicts, when WR11 cannot read a
 * representation list or map. Every other check in the report is still decided.
 */
export const WR11_REFUSAL = 'WERR';

/** `ifc-bind` in `W` mode: one IfcShapeModel.WR11 verdict per shape. */
export function* readShapeReport(report: Buffer): Generator<{ id: number; counts: [number, number, number]; ok: boolean }> {
  for (const { tag, values } of lines('ifc-bind', report)) {
    if (tag !== 'W' || values.length !== 5 || values[4] > 1) unexpected('ifc-bind', tag, values);
    yield { id: values[0], counts: [values[1], values[2], values[3]], ok: values[4] === 1 };
  }
}

export function* readRelations(report: Buffer): Generator<RelationRow> {
  for (const { tag, values } of lines('ifc-rel', report)) {
    const [rule, id, value, ok] = values;
    if (tag === 'N' && values.length === 2) yield { kind: 'unset', rule, id };
    else if (values.length !== 4 || ok > 1) unexpected('ifc-rel', tag, values);
    else if (tag === 'I') yield { kind: 'inverse', rule, id, count: value, ok: ok === 1 };
    else if (tag === 'U') yield { kind: 'unique', rule, id, first: value, ok: ok === 1 };
    else unexpected('ifc-rel', tag, values);
  }
}

/** `ifc-where`: one three-valued verdict for each rule that applies to a record. `undefined` is UNKNOWN. */
export function* readWhereReport(report: Buffer): Generator<{ rule: number; id: number; ok: boolean | undefined }> {
  for (const { tag, values } of lines('ifc-where', report)) {
    const [rule, id, verdict] = values;
    if (tag !== 'V' || values.length !== 3 || verdict < 0 || verdict > 2) unexpected('ifc-where', tag, values);
    yield { rule, id, ok: verdict === 2 ? undefined : verdict === 1 };
  }
}

/** `ifc-type`: the domain verdict of every supplied field. */
export function* readTypeReport(report: Buffer): Generator<TypeRow> {
  for (const { tag, values } of lines('ifc-type', report)) {
    if (tag !== 'R' || values.length < 3 || values.length % 4 !== 3) unexpected('ifc-type', tag, values);
    const fields: TypeField[] = [];
    for (let i = 3; i < values.length; i += 4) {
      if (values[i + 3] !== 0 && values[i + 3] !== 1) unexpected('ifc-type', tag, values);
      fields.push({ start: values[i], end: values[i + 1], ledger: values[i + 2], ok: values[i + 3] === 1 });
    }
    yield { id: values[0], entity: values[1], fields };
  }
}

export function* readPlacements(report: Buffer): Generator<PlacementRow> {
  for (const { tag, values } of lines('ifc-place', report)) {
    if (tag === 'P' && values.length === 15) yield { kind: 'rational', id: values[0] };
    // ifc-schema-check / ifc-certify tags this row Q, because I is its INVERSE row.
    else if ((tag === 'I' || tag === 'Q') && values.length === 20) yield { kind: 'irrational', id: values[0] };
    else if (tag === 'E' && values.length === 2) yield { kind: 'error', id: values[0], code: values[1] };
    else unexpected('ifc-place', tag, values);
  }
}
