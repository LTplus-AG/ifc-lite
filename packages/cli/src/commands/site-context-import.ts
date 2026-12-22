/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFile } from 'node:fs/promises';
import { assertDistinctContextOutput, readBoundedContextFile, writeDistinctContextOutput } from './site-context-file.js';
import { createHash } from 'node:crypto';
import { contextSnapshotFromCityModel, encodeContextSnapshotGlb, type CityModelData, SiteContextFormatError } from '@ifc-lite/site-context';
import { printJson } from '../output.js';

/** Offline source preparation uses the identical Rust parser as the browser worker. */
export async function importCityModel(input: string, output: string, json: boolean): Promise<void> {
  await assertDistinctContextOutput(input, output);
  const bytes = await readBoundedContextFile(input, 64 * 1024 * 1024, '--import-city-model');
  const wasm = await import('@ifc-lite/wasm');
  const binary = new URL('./ifc-lite_bg.wasm', import.meta.resolve('@ifc-lite/wasm'));
  wasm.initSync({ module: await readFile(binary) });
  await wasm.initExtras();
  const api = new wasm.IfcAPI();
  let document: CityModelData;
  const format = /\.gml$/i.test(input) ? 'CityGML' : 'CityJSON';
  try { document = JSON.parse(format === 'CityGML' ? api.parseCityGmlBytes(bytes) : api.parseCityJsonBytes(bytes)); }
  catch (error) { throw new SiteContextFormatError(error instanceof Error ? error.message : String(error)); }
  finally { api.free(); }
  const sourceId = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const snapshot = await contextSnapshotFromCityModel(document, { id: sourceId, name: input, format });
  const glb = await encodeContextSnapshotGlb(snapshot);
  await writeDistinctContextOutput(input, output, glb);
  const report = { input, output, format, version: document.version, complete: document.complete,
    objects: document.features.length, diagnostics: document.diagnostics, frame: snapshot.frame, bytes: glb.byteLength };
  if (json) printJson(report);
  else process.stdout.write(`Imported ${report.objects} ${format} objects into ${output}; complete=${report.complete}\n`);
}
