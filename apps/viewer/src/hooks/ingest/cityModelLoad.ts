/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { isFeatureEnabled } from '@/lib/features';
import { startLoadSourceIdentity } from '@/lib/model-placement/loaded-source-identity';
import { regionalContextRequest } from './regionalContextDescriptor.js';
import { prepareRegionalContextFile } from './regionalContextClient.js';
import { readCityModelInWorker } from './cityModelClient.js';
import { loadSiteContextModel, type SiteContextLoadOptions } from './siteContextLoad.js';

type Options = Omit<SiteContextLoadOptions, 'buffer' | 'document'> & { file: File; signal: AbortSignal; contentKind: 'cityjson' | 'citygml' | 'context-source' };

export interface ContextModelBranchOptions extends Options {
  onIdentity: (sourceFingerprint: string, placementIdentity: Promise<string | undefined>) => void;
}

/** Fingerprint, bind placement identity, and run the canonical context format load branch. */
export async function runContextModelBranch(options: ContextModelBranchOptions): Promise<void> {
  const fingerprint = await computeSourceFingerprintFromBlob(options.file);
  if (options.isStale()) return;
  const sourceIdentity = `${options.file.name}:${fingerprint.hex}`;
  options.onIdentity(sourceIdentity, startLoadSourceIdentity(options.modelId, options.file, () => options.isStale()));
  await loadCityModel(options);
}

/** Format-specific decode followed by the same context admission/finalization owner. */
export async function loadCityModel(options: Options): Promise<void> {
  if (options.contentKind === 'context-source') {
    if (!isFeatureEnabled('privacy.third-party')) {
      throw new Error('Third-party site context services are disabled by privacy settings.');
    }
    if (options.file.size > 16_384) throw new Error('Context source descriptor exceeds 16 KiB');
    const request = regionalContextRequest(JSON.parse(await options.file.text()));
    options.setProgress({ phase: 'Reading regional context', percent: 10 });
    const prepared = await prepareRegionalContextFile(request, options.signal);
    if (options.isStale()) return;
    await loadSiteContextModel({ ...options, buffer: await prepared.arrayBuffer(), encodeCategorySource: true });
    return;
  }
  options.setProgress({ phase: /\.gml$/i.test(options.file.name) ? 'Reading CityGML' : 'Reading CityJSON', percent: 10 });
  const { snapshot, source } = await readCityModelInWorker(options.file, options.signal);
  if (options.isStale()) return;
  await loadSiteContextModel({ ...options, buffer: source, encodeCategorySource: true, document: { ...snapshot.frame, layers: snapshot.layers, snapshot } });
}
