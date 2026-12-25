/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { canCreateScript, isValidStoredScript, saveScripts, type SavedScript } from './persistence';
import { RefusalError } from '../refusal';
import { browserStorageRefusalError } from '../storage/storage-refusals';
const KEY = 'ifc-lite-scripts';
export interface ScriptImportOwner { scripts: SavedScript[]; raw: string | null }
export function captureScriptImportOwner(): ScriptImportOwner {
  const scripts = useViewerStore.getState().savedScripts;
  const raw = localStorage.getItem(KEY);
  if (raw !== null) {
    let data: unknown;
    try { data = JSON.parse(raw); } catch (error) { console.warn('[Scripts] Saved scripts could not be parsed', error); throw browserStorageRefusalError('storageRefusal.scriptsUnreadable'); }
    const rows = Array.isArray(data) ? data : data && typeof data === 'object' && 'schemaVersion' in data && data.schemaVersion === 1 && 'scripts' in data && Array.isArray(data.scripts) ? data.scripts : null;
    if (!rows || rows.length > 500 || !rows.every(row => isValidStoredScript(row) && row.version === 1)) throw browserStorageRefusalError('storageRefusal.scriptsUnsupported');
    if (JSON.stringify(rows) !== JSON.stringify(scripts)) throw browserStorageRefusalError('storageRefusal.scriptsDiffer');
  } else if (scripts.length) {
    throw browserStorageRefusalError('storageRefusal.scriptsUnsaved');
  }
  return { scripts, raw };
}
export function commitImportedScript(script: SavedScript, owner: ScriptImportOwner): SavedScript {
  const current = useViewerStore.getState();
  if (current.savedScripts !== owner.scripts || localStorage.getItem(KEY) !== owner.raw) throw browserStorageRefusalError('storageRefusal.scriptsChanged');
  if (!canCreateScript(current.savedScripts.length)) throw browserStorageRefusalError('storageRefusal.scriptsLibraryFull');
  const copy = { ...script, id: crypto.randomUUID() };
  const scripts = [...current.savedScripts, copy];
  const result = saveScripts(scripts);
  if (!result.ok) throw new RefusalError({ reason: result.message, message: result.shown });
  // Durable-first append; importing never changes the active/dirty editor or runs code.
  useViewerStore.setState({ savedScripts: scripts });
  return copy;
}
