/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What an IFCX file with ifcx-param data must pass before it is parsed: the intake limits of
 * ifcx-param (`spec/limits.md`, Counting at intake) and no member name twice in one object.
 * `read-file.ts` selects the files. Check file size and encoding first, then scan for structural
 * limits and duplicate members. The parser itself remains responsible for JSON syntax.
 */

import { safeUtf8Decode } from '@ifc-lite/data';

/** The limits by error code, as `spec/vectors/intake.json` writes them. */
export const INTAKE_LIMITS = {
  /** Bytes of the file as read. */
  limitFileBytes: { file: 500_000_000 },
  /** UTF-8 bytes of each embedded document or supplied mesh, unescaped, and of all in the file. */
  limitEmbedded: { each: 4_194_304, file: 67_108_864 },
  /** Points of each baked or embedded mesh, and of all in the file. */
  limitMesh: { node: 1_000_000, file: 50_000_000 },
  /** Members of `data`, members of all `attributes`, and the JSON nesting of the file. */
  limitStructure: { entries: 1_000_000, attributes: 10_000_000, depth: 64 },
  /** JSON nesting of an embedded mesh. */
  limitJsonDepth: { mesh: 600 },
};
export type IntakeLimits = typeof INTAKE_LIMITS;
export type IntakeCode = keyof IntakeLimits | 'fileEncoding' | 'duplicateMember';

/** An IFCX file that is refused for what ifcx-param does not allow. */
export class IfcxIntakeError extends Error {
  readonly name = 'IfcxIntakeError';
  constructor(readonly code: IntakeCode, readonly reason: string, label: string) {
    super(`Invalid ${label}: ${reason} (${code})`);
  }
}

const QUOTE = 0x22, BACKSLASH = 0x5c, COMMA = 0x2c, COLON = 0x3a, LOWER_U = 0x75;
const OPEN_LIST = 0x5b, CLOSE_LIST = 0x5d, OPEN_OBJECT = 0x7b, CLOSE_OBJECT = 0x7d;

/** What an open list or object is to the counts. */
const enum Role { Other, File, Data, Entry, Attributes, Mesh, Points }
/** What the next token is. */
const enum Next { Name, Value, End }

interface Open {
  list: boolean;
  role: Role;
  /** The member being read. */
  key: string;
  names: string[];
  /** The names, once they are too many to look through. A `Set` has an end too, so a full one gets a successor. */
  many: Set<string>[] | null;
}

/** A name seen before, so that its bytes are decoded once. */
interface KnownName { start: number; length: number; text: string }
const KNOWN_NAMES = 4096;
const MANY_NAMES = 16;
const SET_NAMES = 2 ** 23;

class Intake {
  private readonly open: Open[] = [];
  private depth = 0;
  private next: Next = Next.Value;
  private readonly known: (KnownName | undefined)[];
  private entries = 0;
  private attributes = 0;
  private embeddedBytes = 0;
  /** Of the mesh being read, and of the meshes before it. */
  private meshPoints = 0;
  private filePoints = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly limits: IntakeLimits,
    private readonly label: string,
    /** The bytes are an embedded mesh: only its points count, for the caller to judge. */
    private readonly embedded = false,
  ) {
    // A file may have a million embedded meshes, most of them with few names.
    this.known = embedded ? [] : new Array(KNOWN_NAMES);
  }

  /** Returns the points of an embedded mesh. */
  run(): number {
    const { bytes } = this;
    let i = 0;
    while (i < bytes.length) {
      switch (bytes[i]) {
        case 0x20: case 0x0a: case 0x0d: case 0x09: i++; break;
        case QUOTE:
          i = this.next === Next.Name ? this.name(i + 1) : this.string(i + 1);
          if (i === 0) return this.meshPoints; // no closing quote
          this.next = Next.End;
          break;
        case OPEN_LIST: this.enter(true); i++; break;
        case OPEN_OBJECT: this.enter(false); i++; break;
        case CLOSE_LIST: case CLOSE_OBJECT:
          if (this.depth === 0) return this.meshPoints;
          this.leave(); i++; break;
        case COMMA:
          if (this.depth === 0) return this.meshPoints;
          this.next = this.open[this.depth - 1].list ? Next.Value : Next.Name; i++; break;
        case COLON: this.next = Next.Value; i++; break;
        default: // a number, `true`, `false` or `null`
          if (this.next === Next.Value) { this.value(); this.next = Next.End; }
          i++;
          while (bytes[i] >= 0x2d && bytes[i] <= 0x39) i++; // `-`, `.`, `/` and digits
      }
    }
    return this.meshPoints;
  }

  private value(): void {
    if (this.depth === 0) return;
    const { role } = this.open[this.depth - 1];
    if (role === Role.Data) {
      this.entries++;
      this.atMost('limitStructure', this.entries, this.limits.limitStructure.entries, '`data` has', 'entries');
    } else if (role === Role.Points) {
      this.meshPoints++;
      if (!this.embedded) this.checkPoints(this.meshPoints);
    }
  }

  private enter(list: boolean): void {
    if (this.next === Next.Value) this.value();
    const top = this.depth > 0 ? this.open[this.depth - 1] : undefined;
    let role = Role.Other;
    if (!top) {
      if (!list) role = this.embedded ? Role.Mesh : Role.File;
    } else if (list) {
      if (top.role === Role.File && top.key === 'data') role = Role.Data;
      else if (top.role === Role.Mesh && top.key === 'points') role = Role.Points;
    } else if (top.role === Role.Data) role = Role.Entry;
    else if (top.role === Role.Entry && top.key === 'attributes') role = Role.Attributes;
    else if (top.role === Role.Attributes && top.key === 'usd::usdgeom::mesh') role = Role.Mesh;

    // One record for each level, used again: a file opens many more objects than it has levels.
    const open = this.open[this.depth] ??= { list, role, key: '', names: [], many: null };
    open.list = list;
    open.role = role;
    open.names.length = 0;
    open.many = null;
    this.depth++;
    if (!this.embedded) {
      this.atMost('limitStructure', this.depth, this.limits.limitStructure.depth, 'its JSON has', 'levels');
    }
    this.next = list ? Next.Value : Next.Name;
  }

  private leave(): void {
    this.depth--;
    if (this.open[this.depth].role === Role.Mesh && !this.embedded) {
      this.filePoints += this.meshPoints;
      this.meshPoints = 0;
    }
    this.next = Next.End;
  }

  /** A member name whose bytes start at `start`. Returns where to go on, or 0 at the end. */
  private name(start: number): number {
    const { bytes } = this;
    let end = start, hash = 0x811c9dc5, escaped = false;
    for (; end < bytes.length; end++) {
      let b = bytes[end];
      if (b === QUOTE) break;
      if (b === BACKSLASH) { escaped = true; b = bytes[++end]; }
      hash = Math.imul(hash ^ b, 0x01000193);
    }
    if (end >= bytes.length) return 0;
    const key = this.nameText(start, end, (hash ^ (hash >>> 15)) & (KNOWN_NAMES - 1), escaped);
    const top = this.open[this.depth - 1];
    top.key = key;
    if (this.embedded) return end + 1;

    if (top.many ? top.many.some((names) => names.has(key)) : top.names.includes(key)) {
      this.refuse('duplicateMember', `an object has two members of the same name, at byte ${start - 1}`);
    }
    if (top.many) {
      if (top.many[top.many.length - 1].size === SET_NAMES) top.many.push(new Set());
      top.many[top.many.length - 1].add(key);
    } else if (top.names.push(key) > MANY_NAMES) top.many = [new Set(top.names)];
    if (top.role === Role.Attributes) {
      this.attributes++;
      const { attributes } = this.limits.limitStructure;
      this.atMost('limitStructure', this.attributes, attributes, 'its entries have', 'attributes');
    }
    return end + 1;
  }

  private nameText(start: number, end: number, slot: number, escaped: boolean): string {
    const { bytes, known } = this;
    const length = end - start;
    const seen = known[slot];
    if (seen?.length === length) {
      let k = 0;
      while (k < length && bytes[seen.start + k] === bytes[start + k]) k++;
      if (k === length) return seen.text;
    }
    const text = this.text(start, end, escaped);
    known[slot] = { start, length, text };
    return text;
  }

  /** The string between two quotes, as `JSON.parse` reads it from the decoded file. */
  private text(start: number, end: number, escaped: boolean): string {
    // With its quotes, so that the decoder takes no U+FEFF at the start for a byte order mark.
    const quoted = safeUtf8Decode(this.bytes, start - 1, end + 1);
    if (escaped) {
      try { return JSON.parse(quoted) as string; } catch { /* swallow-ok: the JSON parser reports the malformed string */ }
    }
    return quoted.slice(1, -1);
  }

  /** A string value whose bytes start at `start`. Returns where to go on, or 0 at the end. */
  private string(start: number): number {
    if (this.next === Next.Value) this.value();
    const { bytes } = this;
    let end = start;
    for (;;) {
      end = bytes.indexOf(QUOTE, end);
      if (end < 0) return 0;
      let before = end;
      while (before > start && bytes[before - 1] === BACKSLASH) before--;
      if ((end - before) % 2 === 0) break; // no backslash is left over to escape the quote
      end++;
    }
    const top = this.depth > 0 ? this.open[this.depth - 1] : undefined;
    if (top?.role === Role.Attributes) {
      if (top.key === 'ifcxparam::definition') this.embeddedText(start, end);
      else if (top.key === 'ifcxparam::mesh') this.embeddedMesh(start, end);
    }
    return end + 1;
  }

  /** Counts an embedded text before it is decoded. */
  private embeddedText(start: number, end: number): void {
    const { each, file } = this.limits.limitEmbedded;
    const length = unescapedLength(this.bytes.subarray(start, end));
    this.atMost('limitEmbedded', length, each, 'an embedded document has', 'bytes');
    this.embeddedBytes += length;
    this.atMost('limitEmbedded', this.embeddedBytes, file, 'its embedded documents have', 'bytes');
  }

  private embeddedMesh(start: number, end: number): void {
    this.embeddedText(start, end);
    const text = this.text(start, end, true);
    this.atMost('limitJsonDepth', nesting(text), this.limits.limitJsonDepth.mesh, 'an embedded mesh has', 'levels');
    // A text that is no JSON has no points, and whoever reads the mesh refuses it.
    try { JSON.parse(text); } catch { return; }
    const points = new Intake(new TextEncoder().encode(text), this.limits, this.label, true).run();
    this.checkPoints(points);
    this.filePoints += points;
  }

  private checkPoints(points: number): void {
    const { node, file } = this.limits.limitMesh;
    this.atMost('limitMesh', points, node, 'a mesh has', 'points');
    this.atMost('limitMesh', this.filePoints + points, file, 'its meshes have', 'points');
  }

  private atMost(code: IntakeCode, count: number, limit: number, what: string, unit: string): void {
    if (count > limit) this.refuse(code, `${what} more than ${limit.toLocaleString('en-US')} ${unit}`);
  }

  private refuse(code: IntakeCode, reason: string): never {
    throw new IfcxIntakeError(code, reason, this.label);
  }
}

/** The UTF-8 bytes of a JSON string's text. A lone surrogate counts as U+FFFD, three bytes. */
function unescapedLength(raw: Uint8Array): number {
  let { length } = raw;
  for (let i = raw.indexOf(BACKSLASH); i >= 0; i = raw.indexOf(BACKSLASH, i)) {
    if (raw[i + 1] !== LOWER_U) { length--; i += 2; continue; }
    const unit = hex4(raw, i + 2);
    const pair = unit >= 0xd800 && unit < 0xdc00 && raw[i + 6] === BACKSLASH && raw[i + 7] === LOWER_U
      && hex4(raw, i + 8) >>> 10 === 0xdc00 >>> 10;
    if (pair) { length -= 12 - 4; i += 12; continue; }
    length -= 6 - (unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3);
    i += 6;
  }
  return length;
}

function hex4(bytes: Uint8Array, at: number): number {
  return Number.parseInt(String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]), 16);
}

/** The nesting of a text, JSON or not: brackets outside strings, a closing one counting down. */
function nesting(text: string): number {
  let depth = 0, most = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (quoted) {
      if (c === BACKSLASH) i++;
      else if (c === QUOTE) quoted = false;
    } else if (c === QUOTE) quoted = true;
    else if (c === OPEN_LIST || c === OPEN_OBJECT) most = Math.max(most, ++depth);
    else if (c === CLOSE_LIST || c === CLOSE_OBJECT) depth--;
  }
  return most;
}

// Encoding takes precedence over structural errors, even at the very end of the file.
// Stream through bounded buffers so validation never retains another file-sized string.
function checkEncoding(bytes: Uint8Array, label: string): void {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    throw new IfcxIntakeError('fileEncoding', 'the file starts with a byte order mark', label);
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunkSize = 64 * 1024;
  // Some browsers reject SharedArrayBuffer-backed views in TextDecoder.
  const scratch = bytes.buffer instanceof ArrayBuffer ? null : new Uint8Array(Math.min(bytes.length, chunkSize));
  try {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.subarray(offset, offset + chunkSize);
      if (scratch) scratch.set(chunk);
      decoder.decode(scratch ? scratch.subarray(0, chunk.length) : chunk, { stream: true });
    }
    decoder.decode();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new IfcxIntakeError('fileEncoding', 'the file is not valid UTF-8', label);
  }
}

/** Check raw bytes, or already decoded text whose original encoding only its caller can verify. */
export function checkIfcxIntake(content: Uint8Array | string, label = 'IFCX file', limits: IntakeLimits = INTAKE_LIMITS): void {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const limit = limits.limitFileBytes.file;
  if (bytes.length > limit) {
    throw new IfcxIntakeError('limitFileBytes', `the file has more than ${limit.toLocaleString('en-US')} bytes`, label);
  }
  if (typeof content !== 'string') checkEncoding(bytes, label);
  new Intake(bytes, limits, label).run();
}
