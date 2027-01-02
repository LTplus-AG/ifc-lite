/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reading IFCX files with the intake rules of ifcx-param. The rules are for parametric objects: they
 * apply to a file that holds ifcx-param data, and to every file that is composed with one. A file
 * without such data is parsed as if there were no rules.
 */

import { safeUtf8Decode } from '@ifc-lite/data';
import { parseIfcxJson } from './integer-json.js';
import { checkIfcxIntake } from './intake.js';
import type { LayerStack } from './layer-stack.js';
import type { IfcxFile } from './types.js';

/** An IFCX file as it was read. */
export interface IfcxSource {
  content: Uint8Array | string;
  /** Names the file in an error, as in `Invalid <label>: ...`. */
  label: string;
}

const PREFIX = 'ifcxparam::';
// A literal prefix in a comment or value also puts later overlays under the rules.
// Keep the original decision without rescanning old buffers for every overlay.
const literalPrefix = new WeakSet<IfcxFile>();
const PREFIX_BYTES = new TextEncoder().encode(PREFIX);
/** How far the search moves on for the byte under the last place of the prefix (Horspool). */
const SHIFTS = new Uint8Array(256).fill(PREFIX_BYTES.length);
for (let i = 0; i < PREFIX_BYTES.length - 1; i++) SHIFTS[PREFIX_BYTES[i]] = PREFIX_BYTES.length - 1 - i;

/** Whether the prefix of the ifcx-param attributes stands anywhere in the content, as written. */
function mentionsParam(content: Uint8Array | string): boolean {
  if (typeof content === 'string') return content.includes(PREFIX);
  const last = PREFIX_BYTES.length - 1;
  for (let at = last; at < content.length; at += SHIFTS[content[at]]) {
    let k = 0;
    while (k <= last && content[at - k] === PREFIX_BYTES[last - k]) k++;
    if (k > last) return true;
  }
  return false;
}

/** Whether a parsed file has an ifcx-param attribute, however its name was written. */
function holdsParam(file: unknown): boolean {
  const data = (file as Partial<IfcxFile> | null)?.data;
  if (!Array.isArray(data)) return false;
  return data.some((node) => {
    const attributes: unknown = node?.attributes;
    if (typeof attributes !== 'object' || attributes === null) return false;
    for (const key in attributes) if (key.startsWith(PREFIX)) return true;
    return false;
  });
}

function check({ content, label }: IfcxSource): void {
  checkIfcxIntake(content, label);
}

/**
 * Parse the IFCX files that are composed together, or a single one, with `parse`, which has to return
 * the file it parsed. If one of them holds ifcx-param data, each has to pass the intake rules, or an
 * `IfcxIntakeError` is thrown. A file that only has the text `ifcxparam::` in it counts too.
 */
export function readIfcxStack<S extends IfcxSource, T extends { data?: unknown }>(
  sources: readonly S[], parse: (source: S, index: number) => T,
): T[] {
  const checked = sources.some(({ content }) => mentionsParam(content));
  if (checked) sources.forEach(check);
  const files = sources.map(parse);
  // A name can be written with escapes, which only parsing resolves.
  if (!checked && files.some(holdsParam)) sources.forEach(check);
  return files;
}

/** Parse the bytes of one file and check its header. */
export function parseIfcxSource({ content, label }: { content: Uint8Array; label: string }): IfcxFile {
  let file: IfcxFile;
  // SAB-safe in case the upload entry path streamed the file directly into
  // a SharedArrayBuffer.
  const text = safeUtf8Decode(content);
  try {
    file = parseIfcxJson(text) as IfcxFile;
  } catch (e) {
    throw new Error(`Invalid ${label}: JSON parse error - ${e}`);
  }
  if (!file.header?.ifcxVersion?.toLowerCase().includes('ifcx')) {
    throw new Error(`Invalid ${label}: missing or invalid header.ifcxVersion`);
  }
  if (text.includes(PREFIX)) literalPrefix.add(file);
  return file;
}

/** Parse a file that goes on top of a parsed stack. The rules apply to both if either holds ifcx-param data. */
export function readIfcxOverlay(stack: LayerStack, overlay: { content: Uint8Array; label: string }): IfcxFile {
  const layers = stack.getLayers();
  // The layers of such a stack passed the rules when they were read.
  const checked = layers.some(({ file }) => literalPrefix.has(file) || holdsParam(file));
  if (checked) {
    check(overlay);
    return parseIfcxSource(overlay);
  }
  const [file] = readIfcxStack([overlay], parseIfcxSource);
  if (literalPrefix.has(file) || holdsParam(file)) {
    for (const { buffer, name } of layers) check({ content: new Uint8Array(buffer), label: `IFCX file "${name}"` });
  }
  return file;
}
