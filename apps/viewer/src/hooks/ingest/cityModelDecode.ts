/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import init, { IfcAPI, initExtras, version } from '@ifc-lite/wasm';
import { contextSnapshotFromCityModel, type CityModelData, type CityModelSource, type ContextSnapshot } from '@ifc-lite/site-context';

let initialized: Promise<unknown> | undefined;

/** Shared local/provider worker decode. One Rust owner; owned API handle is always released. */
export async function decodeCityModelSource(
  bytes: Uint8Array,
  name: string,
  source: Partial<CityModelSource> = {},
): Promise<ContextSnapshot> {
  if (bytes.byteLength > 64 * 1024 * 1024) throw new Error('City model input exceeds the 64 MiB snapshot import limit');
  await (initialized ??= Promise.all([init(), initExtras()]));
  const api = new IfcAPI();
  let model: CityModelData;
  const format = /\.gml$/i.test(name) ? 'CityGML' : 'CityJSON';
  try {
    model = JSON.parse(format === 'CityGML' ? api.parseCityGmlBytes(bytes) : api.parseCityJsonBytes(bytes));
  } finally {
    api.free();
  }
  const digestBytes = bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', digestBytes));
  const inputDigest = `sha256:${[...digest].map(n => n.toString(16).padStart(2, '0')).join('')}`;
  return contextSnapshotFromCityModel(model, {
    ...source, id: source.id ?? inputDigest, name, format,
    provenance: { ...source.provenance, inputDigest, decoderVersion: version() },
  });
}
