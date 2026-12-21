/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdir, rm, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { freezeContextSnapshot, verifyFrozenContextSnapshot, type FrozenContextManifest } from '@ifc-lite/site-context';
import { readBoundedContextFile } from './site-context-file.js';
import { printJson } from '../output.js';

export async function freezeContextFile(input: string, directory: string, json: boolean): Promise<void> {
  const bytes = await readBoundedContextFile(input, 128 * 1024 * 1024, '--freeze');
  const manifest = await writeFrozenContextPackage(bytes, directory);
  const report = { directory, contentId: manifest.contentId, scope: 'rendered-snapshot', rawTransformationReproducible: false };
  if (json) printJson(report);
  else process.stdout.write(`Frozen rendered snapshot ${manifest.contentId} in ${directory}\n`);
}

/** The manifest is the atomic commit marker. Interrupted writes remain unreadable packages. */
export async function writeFrozenContextPackage(bytes: Uint8Array, directory: string): Promise<FrozenContextManifest> {
  const manifest = await freezeContextSnapshot(bytes);
  // A new directory is the publication unit; never replace an existing package.
  await mkdir(directory);
  try {
    const text = JSON.stringify(manifest, null, 2) + '\n';
    await writeFile(join(directory, 'snapshot.glb'), bytes, { flag: 'wx' });
    await writeFile(join(directory, '.manifest.pending'), text, { flag: 'wx' });
    const [storedBytes, storedManifest] = await Promise.all([
      readBoundedContextFile(join(directory, 'snapshot.glb'), 128 * 1024 * 1024, 'prepared frozen snapshot'),
      readBoundedContextFile(join(directory, '.manifest.pending'), 1024 * 1024, 'prepared frozen manifest'),
    ]);
    await verifyFrozenContextSnapshot(storedBytes, storedManifest.toString('utf8'));
    await rename(join(directory, '.manifest.pending'), join(directory, 'manifest.json'));
  } catch (error) {
    await rm(directory, { recursive: true });
    throw error;
  }
  return manifest;
}

export async function verifyFrozenContextFile(directory: string, json: boolean): Promise<void> {
  const [bytes, manifestBytes] = await Promise.all([
    readBoundedContextFile(join(directory, 'snapshot.glb'), 128 * 1024 * 1024, '--verify-frozen'),
    readBoundedContextFile(join(directory, 'manifest.json'), 1024 * 1024, '--verify-frozen manifest'),
  ]);
  const snapshot = await verifyFrozenContextSnapshot(bytes, new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes));
  const report = { valid: true, directory, frame: snapshot.frame, sources: snapshot.sources.length, layers: snapshot.layers.map(layer => ({ kind: layer.kind, complete: layer.complete, coverage: layer.coverage.status })) };
  if (json) printJson(report);
  else process.stdout.write(`Verified frozen rendered snapshot in ${directory}\n`);
}
