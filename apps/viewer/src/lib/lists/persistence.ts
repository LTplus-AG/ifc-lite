/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Persistence for list definitions via localStorage
 */

import { trackExportCompleted } from '@/lib/analytics';
import { type ListDefinition } from '@ifc-lite/lists';
import { downloadFile, sanitizeFilename } from '../export/download.js';

import { reconcileLibraryRows, LibraryRowsConflict } from '../storage/reconcile-library-rows.js';
import { readLocalLibrary, saveLocalLibrary, localLibraryWriteRefusal } from '../storage/local-library-source.js';
import { saveFailure, saveFailureOf, type SaveResult } from '../storage/save-result.js';
import { decodeSavedList, encodeSavedList } from './saved-list-codec.js';

const STORAGE_KEY = 'ifc-lite-lists';

export function readListLibrarySource() {
  return readLocalLibrary(STORAGE_KEY, value => decodeSavedList(value));
}

export function loadListDefinitions(): ListDefinition[] {
  return readListLibrarySource().rows;
}

export function saveListDefinitionsResult(definitions: ListDefinition[], baseline?: readonly ListDefinition[]): Exclude<SaveResult, { ok: true }> | { ok: true; rows: ListDefinition[] } {
  const source = readListLibrarySource();
  const refusal = localLibraryWriteRefusal(source, 'lists');
  if (refusal) return refusal;
  try {
    const rows = baseline ? reconcileLibraryRows(source.rows, baseline, definitions, row => encodeSavedList(decodeSavedList(encodeSavedList(row)))) : definitions;
    const saved = saveLocalLibrary(STORAGE_KEY, rows.map(encodeSavedList), source, 'lists');
    return saved.ok ? { ok: true, rows } : saved;
  } catch (error) {
    if (error instanceof LibraryRowsConflict) return saveFailure('unavailable', 'notices.save.conflict');
    console.warn('[Lists] Failed to serialize list definitions', error);
    return saveFailureOf('serialize', 'notices.save.failed', 'lists');
  }
}

export function saveListDefinitions(definitions: ListDefinition[]): boolean {
  return saveListDefinitionsResult(definitions).ok;
}

export function exportListDefinition(definition: ListDefinition): void {
  const json = JSON.stringify(encodeSavedList(definition), null, 2);
  const name = sanitizeFilename(definition.name, { fallback: 'list' });
  downloadFile(json, `${name}.list.json`, 'application/json');
  trackExportCompleted({ format: 'json', surface: 'list_results' });
}

/** Native JSON import semantics, shared by file picker and operation adapter. */
export function parseListDefinitionFile(text: string): ListDefinition {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Invalid list definition file');
  const migrated = decodeSavedList(raw, Date.now());
  return { ...migrated, id: crypto.randomUUID() };
}

export function importListDefinition(file: File): Promise<ListDefinition> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        resolve(parseListDefinitionFile(reader.result as string));
      } catch {
        reject(new Error('Failed to parse list definition file'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsText(file);
  });
}
