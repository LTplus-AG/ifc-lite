/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A JSON reader that keeps where each value is in the text, which `JSON.parse`
 * does not. It refuses what the ifcx-param evaluator refuses (a repeated member
 * name, an unpaired surrogate escape, nesting past 600), because the evaluator
 * reports those at the document root and a person needs the place.
 */

export interface JsonMember { keyFrom: number; keyTo: number; value: JsonNode }

/** `from` and `to` are UTF-16 offsets in the text; a string's include its quotes. */
export type JsonNode =
  | { kind: 'object'; from: number; to: number; members: Map<string, JsonMember> }
  | { kind: 'array'; from: number; to: number; items: JsonNode[] }
  | { kind: 'string' | 'scalar'; from: number; to: number };

export type JsonProblemCode =
  | 'end' | 'member' | 'colon' | 'comma' | 'value' | 'trailing' | 'control' | 'escape' | 'number' | 'duplicate' | 'depth';

export interface JsonProblem { code: JsonProblemCode; from: number; to: number }

export type JsonScan = { ok: true; root: JsonNode } | { ok: false; problem: JsonProblem };

/** The evaluator's `limitJsonDepth`; it also bounds the recursion here. */
export const MAX_DEPTH = 600;

class ScanError extends Error {
  constructor(readonly problem: JsonProblem) { super(problem.code); }
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERAL = /true|false|null/y;
const SPACE = /[ \t\n\r]*/y;
/** Everything from the space up, except the quote and the backslash. */
const PLAIN = /[ !#-[\]-\uffff]*/y;
const ESCAPE = /\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/y;

function matchEnd(pattern: RegExp, text: string, at: number): number {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : -1;
}

class Scanner {
  private at = 0;
  constructor(private readonly text: string) {}

  document(): JsonNode {
    this.space();
    const root = this.value(0);
    this.space();
    if (this.at < this.text.length) this.fail('trailing');
    return root;
  }

  /** At the end of the text every problem is the same one: something is missing. */
  private fail(code: JsonProblemCode, from = this.at, to = from + 1): never {
    throw new ScanError(from >= this.text.length
      ? { code: 'end', from: this.text.length, to: this.text.length }
      : { code, from, to });
  }

  private space(): void { this.at = matchEnd(SPACE, this.text, this.at); }

  private take(char: string): boolean {
    if (this.text[this.at] !== char) return false;
    this.at += 1;
    return true;
  }

  private value(depth: number): JsonNode {
    const from = this.at;
    const char = this.text[from];
    if (char === '{' || char === '[') {
      if (depth >= MAX_DEPTH) this.fail('depth');
      this.at += 1;
      return char === '{' ? this.object(from, depth + 1) : this.array(from, depth + 1);
    }
    if (char === '"') {
      this.string();
      return { kind: 'string', from, to: this.at };
    }
    const literal = matchEnd(LITERAL, this.text, from);
    const end = literal >= 0 ? literal : matchEnd(NUMBER, this.text, from);
    if (end < 0) this.fail('value');
    if (literal < 0 && !Number.isFinite(Number(this.text.slice(from, end)))) this.fail('number', from, end);
    this.at = end;
    return { kind: 'scalar', from, to: end };
  }

  private object(from: number, depth: number): JsonNode {
    const members = new Map<string, JsonMember>();
    this.space();
    if (this.take('}')) return { kind: 'object', from, to: this.at, members };
    for (;;) {
      this.space();
      const keyFrom = this.at;
      if (this.text[keyFrom] !== '"') this.fail('member');
      this.string();
      const keyTo = this.at;
      const key = decodeString(this.text, keyFrom, keyTo);
      if (members.has(key)) this.fail('duplicate', keyFrom, keyTo);
      this.space();
      if (!this.take(':')) this.fail('colon');
      this.space();
      members.set(key, { keyFrom, keyTo, value: this.value(depth) });
      this.space();
      if (this.take('}')) return { kind: 'object', from, to: this.at, members };
      if (!this.take(',')) this.fail('comma');
    }
  }

  private array(from: number, depth: number): JsonNode {
    const items: JsonNode[] = [];
    this.space();
    if (this.take(']')) return { kind: 'array', from, to: this.at, items };
    for (;;) {
      this.space();
      items.push(this.value(depth));
      this.space();
      if (this.take(']')) return { kind: 'array', from, to: this.at, items };
      if (!this.take(',')) this.fail('comma');
    }
  }

  /** Moves past a string, checking its escapes. */
  private string(): void {
    this.at += 1;
    for (;;) {
      this.at = matchEnd(PLAIN, this.text, this.at);
      if (this.take('"')) return;
      if (this.text[this.at] !== '\\') this.fail('control');
      const from = this.at;
      this.at = this.escape(from);
      const unit = escapedUnit(this.text, from);
      if (unit === undefined || unit < 0xd800 || unit > 0xdfff) continue;
      // A surrogate escape is half a character: only a high one followed by a low one is whole.
      const low = unit < 0xdc00 && this.text[this.at] === '\\' ? escapedUnit(this.text, this.at) : undefined;
      if (low === undefined || low < 0xdc00 || low > 0xdfff) this.fail('escape', from, this.at);
      this.at = this.escape(this.at);
    }
  }

  private escape(from: number): number {
    const end = matchEnd(ESCAPE, this.text, from);
    if (end < 0) this.fail('escape', from + 1 < this.text.length ? from : this.text.length, from + 2);
    return end;
  }
}

/** The code unit a `\uXXXX` escape at `at` writes, or undefined for any other escape. */
function escapedUnit(text: string, at: number): number | undefined {
  if (text[at + 1] !== 'u') return undefined;
  const hex = text.slice(at + 2, at + 6);
  return /^[0-9a-fA-F]{4}$/.test(hex) ? Number.parseInt(hex, 16) : undefined;
}

/** The value of the string literal at `from`..`to`, which the scan already checked. */
export function decodeString(text: string, from: number, to: number): string {
  return JSON.parse(text.slice(from, to)) as string;
}

export function scanJson(text: string): JsonScan {
  try {
    return { ok: true, root: new Scanner(text).document() };
  } catch (error) {
    if (error instanceof ScanError) return { ok: false, problem: error.problem };
    throw error;
  }
}
