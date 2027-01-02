/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lossless reader for one STEP (ISO 10303-21) DATA record. Unlike the
 * parser's attribute extractor it keeps every token kind a validator needs:
 * references, INTEGER vs REAL, enumerations, typed values, `$` and `*`.
 */

import { decodeStepStringLiteral, isStepPageQuoteOperand, stepRecordWidthRefusal, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { BinaryValue, DERIVED, EnumValue, Ref, StepInteger, StepReal, Typed, UNKNOWN, type Aggregate, type Value } from './values.js';

export class StepRecordError extends Error {
  constructor(message: string, readonly offset: number) {
    super(message);
    this.name = 'StepRecordError';
  }
}

export interface StepRecord {
  id: number;
  type: string;
  attributes: Value[];
}

export type TypeNameResolver = (upper: string) => string;

const isDigit = (c: number) => c >= 48 && c <= 57;
const isWord = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || isDigit(c) || c === 95;

class Cursor {
  i = 0;
  constructor(readonly s: string, readonly resolve: TypeNameResolver) {}

  skip(): void {
    const s = this.s;
    for (;;) {
      const c = s.charCodeAt(this.i);
      if (c <= 32 && this.i < s.length) { this.i++; continue; }
      if (c === 47 && s.charCodeAt(this.i + 1) === 42) {
        const end = s.indexOf('*/', this.i + 2);
        if (end < 0) this.fail('unterminated comment');
        this.i = end + 2;
        continue;
      }
      return;
    }
  }

  fail(message: string): never {
    throw new StepRecordError(message, this.i);
  }

  word(): string {
    const start = this.i;
    while (this.i < this.s.length && isWord(this.s.charCodeAt(this.i))) this.i++;
    if (this.i === start) this.fail('expected keyword');
    return this.s.slice(start, this.i);
  }

  list(): Aggregate {
    this.i++;
    const out: Aggregate = [];
    this.skip();
    if (this.s.charCodeAt(this.i) === 41) { this.i++; return out; }
    for (;;) {
      out.push(this.value());
      this.skip();
      const c = this.s.charCodeAt(this.i);
      this.i++;
      if (c === 41) return out;
      if (c !== 44) this.fail("expected ',' or ')'");
    }
  }

  string(): string {
    const end = stepStringLiteralEnd(this.s, this.i);
    if (end < 0) this.fail('unterminated string');
    const inner = this.s.slice(this.i + 1, end - 1);
    this.i = end;
    return inner.includes('\\') || inner.includes("''") ? decodeStepStringLiteral(inner) : inner;
  }

  number(): number | StepInteger | StepReal {
    const s = this.s;
    const start = this.i;
    if (s[this.i] === '-' || s[this.i] === '+') this.i++;
    while (isDigit(s.charCodeAt(this.i))) this.i++;
    let real = false;
    if (s[this.i] === '.') {
      real = true;
      this.i++;
      while (isDigit(s.charCodeAt(this.i))) this.i++;
    }
    if (s[this.i] === 'E' || s[this.i] === 'e') {
      if (!real) this.fail('REAL exponent requires a decimal point');
      this.i++;
      if (s[this.i] === '-' || s[this.i] === '+') this.i++;
      while (isDigit(s.charCodeAt(this.i))) this.i++;
    }
    const text = s.slice(start, this.i);
    const n = Number(text);
    if (!Number.isFinite(n) || text === '-' || text === '+') this.fail(`invalid number '${text}'`);
    if (!real) return new StepInteger(n);
    return Number.isInteger(n) ? new StepReal(n) : n;
  }

  value(): Value {
    this.skip();
    const s = this.s;
    const c = s.charCodeAt(this.i);
    if (c === 36) { this.i++; return undefined; }
    if (c === 42) { this.i++; return DERIVED; }
    if (c === 35) {
      this.i++;
      const start = this.i;
      while (isDigit(s.charCodeAt(this.i))) this.i++;
      if (start === this.i) this.fail('expected reference id');
      return new Ref(Number(s.slice(start, this.i)));
    }
    if (c === 39) return this.string();
    if (c === 34) {
      const end = s.indexOf('"', this.i + 1);
      if (end < 0) this.fail('unterminated binary');
      const hex = s.slice(this.i + 1, end);
      this.i = end + 1;
      return new BinaryValue(hex);
    }
    if (c === 40) return this.list();
    if (c === 46) {
      const end = s.indexOf('.', this.i + 1);
      if (end < 0) this.fail('unterminated enumeration');
      const name = s.slice(this.i + 1, end).toUpperCase();
      this.i = end + 1;
      if (name === 'T') return true;
      if (name === 'F') return false;
      if (name === 'U') return UNKNOWN;
      return new EnumValue(name);
    }
    if (isDigit(c) || c === 45 || c === 43) return this.number();
    const keyword = this.word();
    this.skip();
    if (s.charCodeAt(this.i) !== 40) this.fail(`expected '(' after ${keyword}`);
    this.i++;
    const inner = this.value();
    this.skip();
    if (s.charCodeAt(this.i) !== 41) this.fail(`expected ')' closing ${keyword}`);
    this.i++;
    return new Typed(this.resolve(keyword.toUpperCase()), inner);
  }
}

const identity: TypeNameResolver = (upper) => upper;

/** Decode `#id=TYPE(attr,...);` (the trailing `;` is optional). */
export function readStepRecord(text: string, resolve: TypeNameResolver = identity): StepRecord {
  const c = new Cursor(text, resolve);
  c.skip();
  if (text.charCodeAt(c.i) !== 35) c.fail("expected '#'");
  c.i++;
  const token = c.word();
  if (!/^\d+$/.test(token)) c.fail('expected decimal instance id');
  const id = Number(token);
  c.skip();
  if (text.charCodeAt(c.i) !== 61) c.fail("expected '='");
  c.i++;
  c.skip();
  const type = c.word().toUpperCase();
  c.skip();
  if (text.charCodeAt(c.i) !== 40) c.fail("expected '('");
  const refusal = stepRecordWidthRefusal(text, c.i + 1);
  if (refusal !== undefined) c.fail(refusal);
  const attributes = c.list();
  c.skip();
  if (text[c.i] === ';') { c.i++; c.skip(); }
  if (c.i !== text.length) c.fail('unexpected trailing tokens after record attributes');
  return { id, type, attributes };
}

/** STEP statements end at a semicolon outside a string, binary literal or comment. */
function* statements(source: string | Iterable<string>): Generator<{ text: string; terminated: boolean; eofError?: string }> {
  let quote = '';
  let comment = false;
  let previous = '';
  // The end of the text before this chunk: a `\S\` directive may straddle the boundary.
  let carried = '';
  const parts: string[] = [];
  function takeStatement(): string {
    const cursor = new Cursor(parts.join(''), identity);
    parts.length = 0;
    cursor.skip();
    return cursor.s.slice(cursor.i);
  }
  for (const chunk of typeof source === 'string' ? [source] : source) {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (comment) {
        if (previous === '*' && ch === '/') {
          comment = false;
          previous = '';
          continue;
        }
      } else if (quote) {
        // Doubled quotes close and immediately reopen the same string. The
        // apostrophe after a `\S\` directive is its operand and closes nothing.
        if (ch === quote) {
          const operand = quote === "'" && (i < 3
            ? isStepPageQuoteOperand(carried + chunk.slice(0, i), carried.length + i)
            : isStepPageQuoteOperand(chunk, i));
          if (!operand) quote = '';
        }
      } else if (previous === '/' && ch === '*') {
        comment = true;
        previous = '';
        continue;
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === ';') {
        parts.push(chunk.slice(start, i + 1));
        yield { text: takeStatement(), terminated: true };
        start = i + 1;
      }
      previous = ch;
    }
    if (start < chunk.length) parts.push(chunk.slice(start));
    carried = (carried + chunk.slice(-3)).slice(-3);
  }
  let tail: string;
  try {
    tail = takeStatement();
  } catch (error) {
    // A complete leading comment is trivia. An unfinished one has no statement
    // or record id to attach to, including when scanning past the file trailer.
    if (!(error instanceof StepRecordError)) throw error;
    yield { text: '', terminated: false, eofError: error.message };
    return;
  }
  if (tail) {
    const literal = comment ? 'comment' : quote === "'" ? 'string' : quote === '"' ? 'binary' : undefined;
    yield { text: tail, terminated: false, eofError: literal && `unterminated ${literal}` };
  }
}

/** A complete section delimiter outside quoted values and comments ends the header prefix. */
export function headerBoundaryReached(text: string): boolean {
  for (const { text: statement, terminated } of statements(text)) {
    if (terminated && /^(?:ENDSEC|DATA)\b/i.test(statement)) return true;
  }
  return false;
}

function* sectionRecords(text: string | Iterable<string>, section: 'HEADER' | 'DATA', onMalformed?: (message: string) => void): Generator<string> {
  let open: string | undefined;
  let exchange = false;
  let ended = false;
  let bare = section === 'DATA';
  for (const { text: statement, terminated, eofError } of statements(text)) {
    if (!terminated) {
      if (!ended && statement.startsWith('#') && (open === section || bare)) {
        yield statement;
        // A malformed record already gets its own diagnostic on decode. Only a
        // readable record needs an additional finding for its missing semicolon.
        if (onMalformed) {
          try {
            readStepRecord(statement);
          } catch (error) {
            if (!(error instanceof StepRecordError)) throw error;
            return;
          }
          onMalformed('unterminated DATA statement');
        }
      } else {
        onMalformed?.(eofError ?? `unterminated ${open ?? 'STEP'} statement`);
      }
      return;
    }
    if (ended) continue;
    if (statement.startsWith('#')) {
      if (open === section || bare) yield statement;
      continue;
    }
    bare = false;
    const keyword = /^[A-Z0-9_-]+/i.exec(statement)?.[0].toUpperCase();
    if (keyword === 'ENDSEC') {
      if (open === 'HEADER' && section === 'HEADER') return;
      open = undefined;
    } else if (keyword === 'END-ISO-10303-21') {
      if (open) onMalformed?.(`missing ENDSEC for ${open} before END-ISO-10303-21`);
      open = undefined;
      exchange = false;
      ended = true;
    } else if (keyword === 'ISO-10303-21') {
      exchange = true;
    } else if (keyword === 'DATA' || keyword === 'HEADER' || keyword === 'ANCHOR' || keyword === 'REFERENCE') {
      if (open) onMalformed?.(`missing ENDSEC for ${open} before ${keyword}`);
      open = keyword;
    } else if (open === section) {
      yield statement;
    }
  }
  if (open) onMalformed?.(`missing ENDSEC for ${open} at EOF`);
  else if (exchange) onMalformed?.('missing END-ISO-10303-21 at EOF');
}

export function headerRecords(text: string): Map<string, Array<Value[] | undefined>> {
  const records = new Map<string, Array<Value[] | undefined>>();
  for (const statement of sectionRecords(text, 'HEADER')) {
    const type = /^\w+/.exec(statement)?.[0].toUpperCase();
    if (!type) continue;
    let attributes: Value[] | undefined;
    try {
      attributes = readStepRecord(`#0=${statement}`).attributes;
    } catch (error) {
      if (!(error instanceof StepRecordError)) throw error;
      // Keep the occurrence so a later, readable record cannot hide it.
    }
    const occurrences = records.get(type);
    if (occurrences) occurrences.push(attributes);
    else records.set(type, [attributes]);
  }
  return records;
}

export function* splitStepRecords(text: string | Iterable<string>, onMalformed?: (message: string) => void): Generator<{ id: number; type: string; text: string }> {
  for (const record of sectionRecords(text, 'DATA', onMalformed)) {
    const m = /^#(\d+)\s*=\s*([A-Za-z0-9_]+)/.exec(record);
    if (m) {
      yield { id: Number(m[1]), type: m[2].toUpperCase(), text: record };
      continue;
    }
    // The fast path also misses legal comments between the instance id and its type.
    try {
      const parsed = readStepRecord(record);
      yield { id: parsed.id, type: parsed.type, text: record };
    } catch (error) {
      if (!(error instanceof StepRecordError)) throw error;
      const id = /^#(\d+)(?=\s|=|\/\*|$)/.exec(record);
      if (id) yield { id: Number(id[1]), type: '', text: record };
      else onMalformed?.(error.message);
    }
  }
}
