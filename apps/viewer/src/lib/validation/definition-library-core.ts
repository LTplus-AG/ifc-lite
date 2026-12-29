/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IDSDocument } from '@ifc-lite/ids';
import type { RuleSetFile } from '@ifc-lite/rules';
import { startupRefusal } from '../startup-refusals.js';
import { RefusalError, refusalFrom, type Refusal } from '../refusal.js';

export type DefinitionKind = 'rules' | 'ids';
export type ValidationDefinition =
  | { id: string; kind: 'rules'; file: RuleSetFile }
  | { id: string; kind: 'ids'; xml: string; document: IDSDocument };
export interface DefinitionLibrary {
  version: 1;
  entries: ValidationDefinition[];
  active: Record<DefinitionKind, string | null>;
}
export interface DefinitionLibraryRead {
  library: DefinitionLibrary;
  error: Refusal | null;
  writable: boolean;
  hydrating?: true;
}
export const MAX_DEFINITIONS = 100;
export const MAX_DEFINITION_BYTES = 8 * 1024 * 1024;
export const DEFINITION_LIBRARY_KEY = 'ifc-lite:validation:definition-library';

export function emptyDefinitionLibrary(): DefinitionLibrary {
  return { version: 1, entries: [], active: { rules: null, ids: null } };
}
export function activeDefinition(library: DefinitionLibrary, kind: DefinitionKind): ValidationDefinition | undefined {
  return library.entries.find(entry => entry.kind === kind && entry.id === library.active[kind]);
}
export function definitionTitle(entry: ValidationDefinition): string {
  return entry.kind === 'rules' ? entry.file.name : entry.document.info.title;
}

/** Persist source definitions, never derived validation results. IDS XML is
 * retained exactly; every restored projection uses its original parser. */
export function encodeDefinitionLibrary(library: DefinitionLibrary): string {
  if (library.entries.length > MAX_DEFINITIONS) throw new RefusalError(startupRefusal('library.full', { max: MAX_DEFINITIONS }));
  const text = JSON.stringify({ ...library, entries: library.entries.map(entry =>
    entry.kind === 'ids' ? { id: entry.id, kind: entry.kind, xml: entry.xml } : entry) });
  if (new TextEncoder().encode(text).byteLength > MAX_DEFINITION_BYTES) throw new RefusalError(startupRefusal('library.tooLarge', { max: MAX_DEFINITION_BYTES / 1024 / 1024 }));
  return text;
}

export function checkDefinitionLibrary(library: DefinitionLibrary): Refusal | null {
  try { encodeDefinitionLibrary(library); return null; }
  catch (error) { return error instanceof Error ? refusalFrom(error) : startupRefusal('library.unserializable'); }
}

export interface DefinitionLibraryCodec {
  load: () => DefinitionLibraryRead;
  save: (library: DefinitionLibrary, writable: boolean) => Refusal | null;
}

let registeredCodec: DefinitionLibraryCodec | null = null;

export function registerDefinitionLibraryCodec(codec: DefinitionLibraryCodec): void {
  registeredCodec = codec;
}

export function getDefinitionLibraryCodec(): DefinitionLibraryCodec | null {
  return registeredCodec;
}
