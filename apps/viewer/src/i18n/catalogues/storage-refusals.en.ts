/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why a large file cannot be streamed or a script not imported, for reasons of browser storage (#14777).
 *  Loads with that code: `lib/storage/storage-refusals.ts` registers it. */
export const storageRefusalsEn = {
  'storageRefusal.noWebGpu': 'WebGPU is unavailable for local streaming',
  'storageRefusal.fileChanged': 'The local IFC file changed. Rebuilding the streaming index.',
  'storageRefusal.incompleteTile': 'Incomplete IFC tile {tile} ({references} missing references, {missing} missing products, {failed} failed products)',
  'storageRefusal.tileRefused': 'GPU upload refused for IFC tile {tile}',
  'storageRefusal.scriptsUnreadable': 'Existing saved scripts are unreadable. Export your session scripts before repairing browser storage.',
  'storageRefusal.scriptsUnsupported': 'Existing saved scripts are incomplete or use an unsupported storage format. Export session scripts before repairing storage.',
  'storageRefusal.scriptsDiffer': 'Saved scripts in this tab differ from browser storage. Export session scripts, then reload before importing.',
  'storageRefusal.scriptsUnsaved': 'Session scripts are not saved in browser storage. Save or export them before importing.',
  'storageRefusal.scriptsChanged': 'Saved scripts changed while this file was being read. Review the current library and retry.',
  'storageRefusal.scriptsLibraryFull': 'The saved script library is full.',
} as const;
