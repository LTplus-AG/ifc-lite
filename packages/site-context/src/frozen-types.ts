/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextSnapshot } from './snapshot-types.js';

export interface FrozenContextManifest {
  format: 'ifc-lite-frozen-context';
  version: 1;
  contentId: string;
  blob: { sha256: string; byteLength: number; mediaType: 'model/gltf-binary' };
  decoder: { format: 'ifc-lite-site-context'; version: 2; requiredCapabilities: string[] };
  replay: {
    scope: 'rendered-snapshot';
    rawTransformationReproducible: false;
    imagesAndTextures: 'unsupported-not-packaged';
    packageComplete: true;
  };
  frame: ContextSnapshot['frame'];
  originHeight?: ContextSnapshot['originHeight'];
  sources: ContextSnapshot['sources'];
  layers: Array<Omit<ContextSnapshot['layers'][number], 'features'> & { featureCount: number }>;
}
