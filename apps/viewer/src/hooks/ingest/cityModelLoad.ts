/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isFeatureEnabled } from '@/lib/features';
import { regionalContextRequest } from './regionalContextDescriptor.js';
import { prepareRegionalContextFile } from './regionalContextClient.js';
import { readCityModelInWorker } from './cityModelClient.js';
import { loadSiteContextModel, type SiteContextLoadOptions } from './siteContextLoad.js';

type Options = Omit<SiteContextLoadOptions, 'buffer' | 'document'> & { file: File; signal: AbortSignal; contentKind: 'cityjson' | 'citygml' | 'context-source' };

/** Format-specific decode followed by the same context admission/finalization owner. */
export async function loadCityModel(options: Options): Promise<void> {
  if (options.contentKind === 'context-source') {
    if (options.file.size > 16_384) throw new Error('Context source descriptor exceeds 16 KiB');
    const request = regionalContextRequest(JSON.parse(await options.file.text()));
    if (request.provider === '3dbag-area' && !isFeatureEnabled('privacy.third-party')) {
      throw new Error('3DBAG area requests require third-party services to be enabled.');
    }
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
