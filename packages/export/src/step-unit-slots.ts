/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decodeStepStringLiteral, stepRecordWidthRefusal, stepStringLiteralEnd } from '@ifc-lite/encoding';
import type { EntityRef } from '@ifc-lite/parser';
import {
  splitStepListBody,
  splitTopLevelStepArguments,
  unwrapStepListSlot,
  type StepRecordSlots,
} from './step-argument-parser.js';
import { frameArgs, stepRecordFrame } from './step-record-frame.js';
import { isStepBlank, MAX_SOURCE_STEP_ID, numberEnd, parseStepNumber, skipStepTrivia } from './step-slot-grammar.js';

const UTF8 = new TextDecoder();
const MAX_TYPED_DEPTH = 256;
const I32_MIN = -2147483648;
const I32_MAX = 2147483647;
const I64_MIN_F64 = -9223372036854775808;
const I64_MAX_F64 = 9223372036854775808;

export type RecordDecoder = (id: number) => StepRecordSlots | null;

export function createRecordDecoder(source: Uint8Array, byId: Map<number, EntityRef>): RecordDecoder {
  return (id: number) => {
    const ref = byId.get(id);
    if (!ref) return null;
    const text = UTF8.decode(source.subarray(ref.byteOffset, ref.byteOffset + ref.byteLength));
    const frame = stepRecordFrame(text);
    if (frame === null || stepRecordWidthRefusal(text, frame.head.open + 1) !== undefined) return null;
    const slots = splitTopLevelStepArguments(frameArgs(text, frame));
    if (slots === null || slots.some(isStepBlank)) return null;
    return {
      prefix: text.slice(0, frame.head.open + 1),
      type: text.slice(frame.head.typeStart, frame.head.typeEnd).toUpperCase(),
      slots,
      suffix: text.slice(frame.close),
    };
  };
}

function isStepNameChar(k: number): boolean {
  return (k >= 0x41 && k <= 0x5a) || (k >= 0x61 && k <= 0x7a) || (k >= 0x30 && k <= 0x39) || k === 0x5f;
}

/** Unwrap up to `MAX_TYPED_DEPTH` (256) typed wrappers, matching Rust's tokenizer depth bound. */
export function unwrapTypedSlot(raw: string): string | undefined {
  let current = raw;
  for (let depth = 0; depth <= MAX_TYPED_DEPTH; depth++) {
    const start = skipStepTrivia(current, 0);
    if (start < 0 || start >= current.length) return undefined;
    const c = current.charCodeAt(start);
    const isNameStart = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
    if (!isNameStart) return current;
    if (depth === MAX_TYPED_DEPTH) return undefined;
    let end = start + 1;
    while (end < current.length && isStepNameChar(current.charCodeAt(end))) end++;
    const open = skipStepTrivia(current, end);
    if (open < 0 || current.charCodeAt(open) !== 0x28 /* ( */) return undefined;
    const list = unwrapStepListSlot(current.slice(open));
    if (list === null) return undefined;
    const items = splitStepListBody(list.body);
    if (items.length !== 1) return undefined;
    current = items[0];
  }
  return undefined;
}

/** Bare `#<digits>` entity reference only (never a bare integer or typed value), matching Rust `as_entity_ref`. */
export function readEntityRef(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const start = skipStepTrivia(raw, 0);
  if (start < 0 || raw.charCodeAt(start) !== 0x23 /* # */) return undefined;
  let end = start + 1;
  while (end < raw.length && raw.charCodeAt(end) >= 0x30 && raw.charCodeAt(end) <= 0x39) end++;
  if (end === start + 1 || skipStepTrivia(raw, end) !== raw.length) return undefined;
  const id = Number(raw.slice(start + 1, end));
  return id <= MAX_SOURCE_STEP_ID ? id : undefined;
}

export function isDerivedSlot(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const start = skipStepTrivia(raw, 0);
  return start >= 0 && raw.charCodeAt(start) === 0x2a /* * */ && skipStepTrivia(raw, start + 1) === raw.length;
}

export function isNullOrDerivedSlot(raw: string | undefined): boolean {
  if (raw === undefined) return true;
  const start = skipStepTrivia(raw, 0);
  if (start < 0 || start >= raw.length) return false;
  const c = raw.charCodeAt(start);
  return (c === 0x24 /* $ */ || c === 0x2a /* * */) && skipStepTrivia(raw, start + 1) === raw.length;
}

export function readBareEnum(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const start = skipStepTrivia(raw, 0);
  if (start < 0 || raw.charCodeAt(start) !== 0x2e /* . */) return undefined;
  let end = start + 1;
  while (end < raw.length && raw.charCodeAt(end) !== 0x2e) end++;
  if (end === start + 1 || end >= raw.length || skipStepTrivia(raw, end + 1) !== raw.length) return undefined;
  return raw.slice(start + 1, end).toUpperCase();
}

export function readEnum(raw: string | undefined): string | undefined {
  return raw === undefined ? undefined : readBareEnum(unwrapTypedSlot(raw));
}

export function readDerivedExponent(raw: string | undefined): number {
  const leaf = raw === undefined ? undefined : unwrapTypedSlot(raw);
  if (leaf === undefined) return 1;
  const start = skipStepTrivia(leaf, 0);
  const end = start < 0 ? -1 : numberEnd(leaf, start);
  if (end < 0 || skipStepTrivia(leaf, end) !== leaf.length) return 1;
  const token = leaf.slice(start, end);
  if (!/[.eE]/.test(token)) {
    const value = BigInt(token);
    if (value <= BigInt(I32_MIN)) return I32_MIN;
    if (value >= BigInt(I32_MAX)) return I32_MAX;
    return Number(value);
  }
  const f = Number(token);
  if (!Number.isFinite(f) || Math.trunc(f) !== f || f < I64_MIN_F64 || f >= I64_MAX_F64) return 1;
  return Math.max(I32_MIN, Math.min(I32_MAX, f));
}

export function readFloat(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const leaf = unwrapTypedSlot(raw);
  if (leaf === undefined) return undefined;
  const num = parseStepNumber(leaf);
  return Number.isNaN(num) ? undefined : num;
}

export function readString(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const leaf = unwrapTypedSlot(raw);
  if (leaf === undefined) return undefined;
  const start = skipStepTrivia(leaf, 0);
  if (start < 0 || leaf.charCodeAt(start) !== 0x27 /* ' */) return undefined;
  const end = stepStringLiteralEnd(leaf, start);
  if (end < 0 || skipStepTrivia(leaf, end) !== leaf.length) return undefined;
  return decodeStepStringLiteral(leaf.slice(start + 1, end - 1));
}

export function readEntityRefList(raw: string | undefined): number[] | null {
  if (raw === undefined) return null;
  const list = unwrapStepListSlot(raw);
  if (list === null) return null;
  const refs: number[] = [];
  for (const item of splitStepListBody(list.body)) {
    const id = readEntityRef(item);
    if (id !== undefined) refs.push(id);
  }
  return refs;
}
