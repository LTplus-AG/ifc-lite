/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcError } from '../errors.js';
import type { Source } from '../types/model.js';

const ADDRESS = /^[a-z][a-z0-9+.-]+:/i;

function lastPart(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** The file name in an address, without what follows after `?` or `#`. */
function addressName(address: string): string {
  const path = lastPart(address.replace(/[?#].*$/s, ''));
  try {
    return decodeURIComponent(path);
  } catch {
    return path; // swallow-ok: a stray percent sign is no reason not to open the file
  }
}

/** Whatever goes wrong while reading is the same for the caller: the file isn't there. The cause stays attached. */
async function reading(what: string, read: () => Promise<ArrayBuffer | Uint8Array>, signal?: AbortSignal): Promise<Uint8Array> {
  try {
    const bytes = await read();
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error instanceof IfcError) throw error;
    throw new IfcError('not-found', `${what} can't be read.`, { cause: error });
  }
}

function fetchBytes(address: URL | string, signal?: AbortSignal): Promise<Uint8Array> {
  return reading(addressName(String(address)), async () => {
    const answer = await fetch(address, { signal });
    if (!answer.ok) throw new IfcError('not-found', `${addressName(String(address))} can't be read: the server answered with ${answer.status}.`);
    return answer.arrayBuffer();
  }, signal);
}

function readPath(path: string | URL, signal?: AbortSignal): Promise<Uint8Array> {
  return reading(lastPart(String(path)), async () => {
    const { readFile } = await import('node:fs/promises');
    return readFile(path, { signal });
  }, signal);
}

/** The bytes of one source, and a name for it. Bytes that the caller hands in still belong to the caller: copy before keeping them. */
export async function readSource(source: Source, signal?: AbortSignal): Promise<{ name: string; bytes: Uint8Array }> {
  if (source instanceof Uint8Array) return { name: 'model', bytes: source };
  if (source instanceof Blob) {
    const name = 'name' in source && typeof source.name === 'string' ? source.name : 'model';
    return { name, bytes: await reading(name, () => source.arrayBuffer(), signal) };
  }
  const inNode = typeof process !== 'undefined' && process.versions?.node !== undefined;
  // One letter and a colon is a drive on Windows, not an address.
  if (typeof source === 'string' && inNode && !ADDRESS.test(source)) return { name: lastPart(source), bytes: await readPath(source, signal) };
  const text = String(source);
  const fromDisk = inNode && /^file:/i.test(text);
  return { name: addressName(text), bytes: fromDisk ? await readPath(new URL(text), signal) : await fetchBytes(source, signal) };
}
