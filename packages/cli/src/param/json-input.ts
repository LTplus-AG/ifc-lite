/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reading a JSON file from someone else: bounded in size and nesting, and no member twice. */

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { plain } from './finding.js';

/** The command cannot start with what it was given. Nothing is written. */
export class InputError extends Error {}

/** `limitEmbedded` and `limitJsonDepth` of ifcx-param, for a definition, a data package and the small files. */
export const MAX_DOCUMENT_BYTES = 4_194_304;
export const MAX_DOCUMENT_DEPTH = 600;

/** Lists and objects in one file: a catalogue of the greatest size has fewer, unless they are empty. */
export const MAX_CONTAINERS = 4_000_000;

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An own member, so that a name such as `constructor` in a file finds nothing. */
export function own<T>(table: Readonly<Record<string, T>> | undefined, name: string): T | undefined {
  return table !== undefined && Object.hasOwn(table, name) ? table[name] : undefined;
}

/** The bytes of a regular file, read up to the limit and not trusted to keep the size it states. */
export function readBounded(path: string, maxBytes: number): Uint8Array {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (error) {
    throw new InputError(`${path}: ${(error as Error).message}`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new InputError(`${path} is not a file`);
    const tooLarge = () => new InputError(`${path} is larger than ${maxBytes} bytes`);
    if (stat.size > maxBytes) throw tooLarge();
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let length = 0;
    for (;;) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) return buffer.subarray(0, length);
      length += read;
      if (length > stat.size) throw length > maxBytes ? tooLarge() : new InputError(`${path} changed while it was read`);
    }
  } finally {
    closeSync(fd);
  }
}

/** JSON text as a value. `JSON.parse` would keep the last of two members with one name without a word. */
export function parseJson(bytes: Uint8Array, name: string, maxDepth = MAX_DOCUMENT_DEPTH): unknown {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // swallow-ok: reported as the input error below
    throw new InputError(`${name} is not UTF-8 text`);
  }
  scan(text, name, maxDepth);
  try {
    return JSON.parse(text, (_key: string, value: unknown) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new InputError(`${name} contains a non-finite number`);
      return value;
    });
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`${name} is not JSON: ${plain((error as Error).message)}`);
  }
}

/** Nesting and repeated members, in one pass without recursion. Any other fault is left to `JSON.parse`. */
function scan(text: string, name: string, maxDepth: number): void {
  const open: (Set<string> | null)[] = [];
  let atName = false;
  let containers = 0;
  for (let i = 0; i < text.length; i++) {
    switch (text.charCodeAt(i)) {
      case 0x22: {
        const start = i++;
        let escaped = false;
        for (let c = text.charCodeAt(i); i < text.length && c !== 0x22; c = text.charCodeAt(i)) {
          if (c === 0x5c) escaped = true;
          i += c === 0x5c ? 2 : 1;
        }
        if (!atName) break;
        atName = false;
        const member = escaped ? unescaped(text.slice(start, i + 1), name) : text.slice(start + 1, i);
        const names = open.at(-1);
        if (names?.has(member)) throw new InputError(`${name} has the member ${plain(JSON.stringify(member.slice(0, 80)))} twice in one object, at character ${start}`);
        names?.add(member);
        break;
      }
      case 0x7b: // {
      case 0x5b: // [
        atName = text.charCodeAt(i) === 0x7b;
        open.push(atName ? new Set() : null);
        if (++containers > MAX_CONTAINERS) throw new InputError(`${name} holds more than ${MAX_CONTAINERS} lists and objects`);
        if (open.length > maxDepth) throw new InputError(`${name} is nested deeper than ${maxDepth} levels`);
        break;
      case 0x7d: // }
      case 0x5d: // ]
        open.pop();
        atName = false;
        break;
      case 0x2c: // ,
        atName = open.length > 0 && open.at(-1) !== null;
        break;
      default:
    }
  }
}

function unescaped(quoted: string, name: string): string {
  try {
    return JSON.parse(quoted) as string;
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`${name} is not JSON: ${plain((error as Error).message)}`);
  }
}

export function readJson(path: string, maxBytes = MAX_DOCUMENT_BYTES, maxDepth = MAX_DOCUMENT_DEPTH): { value: unknown; bytes: Uint8Array } {
  const bytes = readBounded(path, maxBytes);
  return { value: parseJson(bytes, path, maxDepth), bytes };
}
