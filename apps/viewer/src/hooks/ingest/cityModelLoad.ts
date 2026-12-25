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
import { loadPhase } from '@/lib/file-opening-text';

type Options = Omit<SiteContextLoadOptions, 'buffer' | 'document'> & { file: File; signal: AbortSignal; contentKind: 'cityjson' | 'citygml' | 'context-source' };

export interface ContextModelBranchOptions extends Options {
  onIdentity: (sourceFingerprint: string, placementIdentity: Promise<string | undefined>) => void;
}

/** Fingerprint, bind placement identity, and run the canonical context format load branch. */
export async function runContextModelBranch(options: ContextModelBranchOptions): Promise<void> {
  const { arrival } = options;
  const stale = () => options.isStale() || Boolean(arrival && !arrival.isCurrent());
  if (stale()) {
    if (arrival && !arrival.isCurrent() && !options.isStale()) options.settleLoadUi();
    return;
  }
  const fingerprint = await computeSourceFingerprintFromBlob(options.file);
  if (stale()) {
    if (arrival && !arrival.isCurrent() && !options.isStale()) options.settleLoadUi();
    return;
  }
  const sourceIdentity = `${options.file.name}:${fingerprint.hex}`;
  options.onIdentity(sourceIdentity, startLoadSourceIdentity(options.modelId, options.file, stale));
  await loadCityModel(options);
}

/** Format-specific decode followed by the same context admission/finalization owner. */
export async function loadCityModel(options: Options): Promise<void> {
  if (options.contentKind === 'context-source') {
    if (!isFeatureEnabled('privacy.third-party')) {
      throw new Error('Third-party site context services are disabled by privacy settings.');
    }
    if (options.file.size > 16_384) throw new Error('Context source descriptor exceeds 16 KiB');
    await loadRegionalFile(
      options,
      async (signal, stale) => {
        const raw = await options.file.text();
        if (stale()) return null;
        const request = regionalContextRequest(JSON.parse(raw));
        options.setProgress({ ...loadPhase('regionalContext'), percent: 10 });
        return prepareRegionalContextFile(request, signal);
      },
      (buffer, isStale) => loadSiteContextModel({ ...options, isStale, buffer, encodeCategorySource: true }),
    );
    return;
  }
  options.setProgress({ ...loadPhase(/\.gml$/i.test(options.file.name) ? 'cityGml' : 'cityJson'), percent: 10 });
  const { snapshot, source } = await readCityModelInWorker(options.file, options.signal);
  if (options.isStale()) return;
  await loadSiteContextModel({ ...options, buffer: source, encodeCategorySource: true, document: { ...snapshot.frame, layers: snapshot.layers, snapshot } });
}

// The site request can be cancelled while the enclosing model loader still owns the spinner.
export async function loadRegionalFile(
  options: Pick<Options, 'arrival' | 'signal' | 'isStale' | 'settleLoadUi'>,
  prepare: (signal: AbortSignal, stale: () => boolean) => Promise<File | null>,
  admit: (buffer: ArrayBuffer, stale: () => boolean) => Promise<void>,
): Promise<void> {
  const { arrival } = options;
  const signal = arrival ? AbortSignal.any([options.signal, arrival.run.signal]) : options.signal;
  const stale = () => options.isStale() || Boolean(arrival && !arrival.isCurrent());
  try {
    if (stale()) return;
    const file = await prepare(signal, stale);
    if (!file || stale()) return;
    const buffer = await file.arrayBuffer();
    if (!stale()) await admit(buffer, stale);
  } catch (error) {
    if (!arrival?.run.signal.aborted || !(error instanceof DOMException) || error.name !== 'AbortError') throw error;
  } finally {
    if (arrival && !arrival.isCurrent() && !options.isStale()) options.settleLoadUi();
  }
}
