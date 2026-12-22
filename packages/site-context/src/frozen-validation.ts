/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readContextGlb } from './glb-decode.js';
import { CHUNK_BIN, CHUNK_JSON, EXTRAS_KEY, GLB_MAGIC, type GltfContainerJson } from './glb-format.js';
import { SiteContextFormatError } from './glb-validation.js';
import { glbMetadataBudget, jsonObject, object, requireCondition as check } from './snapshot-validation-data.js';

export const MAX_FROZEN_BYTES = 128 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_JSON_BYTES = 16 * 1024 * 1024;

/** Bound syntax nesting and structural allocation before JSON.parse; strings are still parsed by JSON.parse. */
function preflightJson(bytes: Uint8Array, maxSeparators = 1_000_000): void {
  let quoted = false; let escaped = false; let depth = 0; let structures = 0; let separators = 0;
  for (const byte of bytes) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (byte === 92) escaped = true;
      else if (byte === 34) quoted = false;
    } else if (byte === 34) quoted = true;
    else if (byte === 123 || byte === 91) {
      depth++; structures++;
      check(depth <= 128 && structures <= 100_000, 'frozen JSON nesting or structure budget exceeded');
    } else if (byte === 125 || byte === 93) depth--;
    else if (byte === 44 || byte === 58) check(++separators <= maxSeparators, 'frozen JSON work budget exceeded');
  }
}

export function ownFrozenBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  check(bytes instanceof Uint8Array && bytes.byteLength >= 20 && bytes.byteLength <= MAX_FROZEN_BYTES, 'frozen GLB must be 20 bytes to 128 MiB');
  return new Uint8Array(bytes);
}

function refuseCredentialUrls(value: unknown): void {
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (typeof current === 'string') {
      for (const match of current.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
        let url: URL;
        try { url = new URL(match[0]); }
        catch (error) { throw new SiteContextFormatError(`invalid URL in frozen declarations: ${String(error)}`); }
        check(!url.username && !url.password, 'frozen declarations cannot contain URL credentials');
        for (const key of url.searchParams.keys()) {
          check(!/^(?:access_token|refresh_token|token|api[-_]?key|key|sig|signature|credential|expires|x-amz-.+|x-goog-.+)$/i.test(key), 'frozen declarations cannot contain credential-bearing or signed URLs');
        }
      }
    } else if (current && typeof current === 'object') {
      for (const [key, child] of Object.entries(current)) {
        check(!/^(?:authorization|cookie|password|access_token|refresh_token|token|api[-_]?key|secret|signature|credential)$/i.test(key), 'frozen declarations cannot contain credential fields');
        pending.push(child);
      }
    }
  }
}

/** Verify that the current codec has no unhashed dependencies or silently ignored visual assets. */
export function assertFrozenContainer(bytes: Uint8Array): void {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  check(header.getUint32(0, true) === GLB_MAGIC && header.getUint32(4, true) === 2 && header.getUint32(8, true) === bytes.byteLength, 'invalid frozen GLB header');
  let chunks = 0;
  for (let offset = 12; offset < bytes.byteLength;) {
    check(offset + 8 <= bytes.byteLength && ++chunks <= 2, 'unsupported frozen GLB chunk layout');
    const length = header.getUint32(offset, true); const type = header.getUint32(offset + 4, true);
    check(length % 4 === 0 && offset + 8 + length <= bytes.byteLength, 'frozen GLB chunk exceeds input');
    check(type === CHUNK_BIN || type === CHUNK_JSON, 'frozen snapshots support JSON and BIN chunks only');
    if (type === CHUNK_JSON) {
      check(length <= MAX_JSON_BYTES, 'frozen GLB JSON exceeds 16 MiB');
      preflightJson(bytes.subarray(offset + 8, offset + 8 + length));
    }
    offset += 8 + length;
  }
  readContextGlb(bytes, value => {
    const json = object(value, 'frozen GLB');
    // Charges the whole glTF, also its nodes, meshes, accessors and buffer views. A unit is at
    // least one byte of the JSON, so MAX_JSON_BYTES is reached first.
    jsonObject(json, 'frozen GLB', { ...glbMetadataBudget([{ features: json.nodes }]), of: 'frozen GLB JSON' });
    for (const key of ['images', 'textures', 'samplers', 'extensionsUsed']) {
      const values = json[key];
      check(values === undefined || (Array.isArray(values) && values.length === 0), 'frozen snapshots do not support images, textures or optional glTF extensions');
    }
    for (const buffer of Array.isArray(json.buffers) ? json.buffers : []) check(!Object.hasOwn(object(buffer, 'buffer'), 'uri'), 'frozen snapshots cannot reference external or data-URI buffers');
    const stack: unknown[] = Array.isArray(json.materials) ? [...json.materials] : [];
    while (stack.length) {
      const value = stack.pop();
      if (!value || typeof value !== 'object') continue;
      for (const [key, child] of Object.entries(value)) {
        check(!/texture$/i.test(key), 'frozen snapshots do not support textured materials');
        stack.push(child);
      }
    }
    const meta = object(object(object(json.asset, 'asset').extras, 'asset extras')[EXTRAS_KEY], 'snapshot metadata');
    check(meta.formatVersion === 2, 'freezing requires revision-2 source rights; legacy source permissions are unknown');
    check(Array.isArray(meta.sources) && meta.sources.length > 0 && meta.sources.length <= 10_000, 'frozen snapshot requires bounded declared sources');
    for (const value of meta.sources) {
      const source = object(value, 'source'); const rights = object(source.rights, 'source rights');
      for (const use of ['export', 'offline', 'cache']) check(rights[use] === 'allow', `source ${String(source.id)} does not explicitly allow ${use}`);
    }
    refuseCredentialUrls(json);
    return value as GltfContainerJson;
  });
}

/** A conservative serialized-size bound avoids allocating an oversized manifest string. */
export function assertManifestBudget(value: unknown): void {
  jsonObject(value, 'frozen manifest', { remaining: 1_000_000, of: 'frozen manifest' });
  const stack: unknown[] = [value]; let remaining = MAX_MANIFEST_BYTES;
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === 'string') remaining -= item.length * 6 + 2;
    else if (typeof item === 'number') remaining -= 32;
    else if (item === null || typeof item === 'boolean') remaining -= 5;
    else if (Array.isArray(item)) { remaining -= item.length + 2; for (const child of item) stack.push(child); }
    else {
      const entries = Object.entries(object(item, 'manifest object'));
      remaining -= 2;
      for (const [key, child] of entries) { remaining -= key.length * 6 + 4; stack.push(child); }
    }
    check(remaining >= 0, 'frozen manifest exceeds its conservative 1 MiB serialization budget');
  }
}

export function readFrozenManifest(text: string): Record<string, unknown> {
  check(typeof text === 'string' && text.length <= MAX_MANIFEST_BYTES, 'frozen manifest exceeds 1 MiB');
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
    check(bytes <= MAX_MANIFEST_BYTES, 'frozen manifest exceeds 1 MiB UTF-8');
  }
  const encoded = new TextEncoder().encode(text);
  preflightJson(encoded, 100_000);
  let value: unknown;
  try { value = JSON.parse(text); }
  catch (error) { throw new SiteContextFormatError(`invalid frozen manifest JSON: ${String(error)}`); }
  const manifest = object(value, 'frozen manifest');
  assertManifestBudget(manifest);
  return manifest;
}

/** Exact values, array order and Unicode are retained; object insertion order has no semantic effect. */
export function equalDeclarations(left: unknown, right: unknown): boolean {
  const pairs: Array<[unknown, unknown]> = [[left, right]]; let remaining = 1_000_000;
  while (pairs.length) {
    check(--remaining >= 0, 'frozen declaration comparison budget exceeded');
    const [a, b] = pairs.pop()!;
    if (a === b) continue;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const x = Object.entries(a); const y = Object.entries(b);
    if (x.length !== y.length) return false;
    for (const [key, value] of x) {
      if (!Object.hasOwn(b, key)) return false;
      pairs.push([value, Reflect.get(b, key)]);
    }
  }
  return true;
}
