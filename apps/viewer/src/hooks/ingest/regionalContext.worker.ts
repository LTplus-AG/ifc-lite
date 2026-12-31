/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { encodeContextSnapshotGlb, fetchThreeDBagBuilding, prepareBasemapContext } from '@ifc-lite/site-context';
import { decodeFootprintContext } from './footprintContextDecode';
import { decodeElevationContext } from './elevationContextDecode';
import { decodeThreeDBagArea } from './threeDBagAreaDecode';
import { decodeCityModelSource } from './cityModelDecode';
import type { RegionalContextRequest, RegionalContextReply } from './regionalContextClient';

const scope = self as typeof self & {
  onmessage: ((event: MessageEvent<RegionalContextRequest>) => void) | null;
  postMessage(message: RegionalContextReply, transfer?: Transferable[]): void;
};

scope.onmessage = async ({ data }): Promise<void> => {
  try {
    if (data.provider === 'prepared-footprints') {
      const snapshot = await decodeFootprintContext(data.bounds, data.targetCrs, undefined, data.massing, data.groundGrid);
      const bytes = await encodeContextSnapshotGlb(snapshot);
      const buffer = bytes.slice().buffer;
      scope.postMessage({ ok: true, name: 'prepared-footprints.context.glb', bytes: buffer }, [buffer]);
      return;
    }
    if (data.provider === 'basemap') await prepareBasemapContext();
    if (data.provider === 'copernicus-pilot') {
      const snapshot = await decodeElevationContext(data.bounds);
      const bytes = await encodeContextSnapshotGlb(snapshot);
      const buffer = bytes.slice().buffer;
      scope.postMessage({ ok: true, name: 'copernicus-pilot.context.glb', bytes: buffer }, [buffer]);
      return;
    }
    if ('layer' in data) {
      const { decodeRegionalArea } = await import('./regionalAreaDecode');
      const snapshot = await decodeRegionalArea(data);
      const buffer = (await encodeContextSnapshotGlb(snapshot)).slice().buffer;
      scope.postMessage({ ok: true, name: `${data.provider}-${data.layer}.context.glb`, bytes: buffer }, [buffer]);
      return;
    }
    if (data.provider === '3dbag-area') {
      const snapshot = await decodeThreeDBagArea(data.bounds, data.requireAll ? { requireAll: true } : undefined);
      const buffer = (await encodeContextSnapshotGlb(snapshot)).slice().buffer;
      scope.postMessage({ ok: true, name: '3dbag-area.context.glb', bytes: buffer }, [buffer]);
      return;
    }
    if (data.provider !== '3dbag') throw new Error('Unsupported regional context provider');
    const result = await fetchThreeDBagBuilding({ bagId: data.bagId });
    const snapshot = await decodeCityModelSource(result.bytes, result.source.name, result.source);
    const encoded = await encodeContextSnapshotGlb(snapshot);
    const buffer = encoded.buffer instanceof ArrayBuffer && encoded.byteOffset === 0 && encoded.byteLength === encoded.buffer.byteLength
      ? encoded.buffer : new Uint8Array(encoded).buffer;
    scope.postMessage({ ok: true, name: `${data.bagId}.context.glb`, bytes: buffer }, [buffer]);
  } catch (error) {
    scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
