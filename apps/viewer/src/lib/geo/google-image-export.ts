/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationKey } from '@/i18n';
import { useViewerStore } from '@/store';
import { showsGoogleMaps } from '@/store/slices/cesiumSlice';

/** Why images cannot be exported now. */
export const NO_IMAGES_WITH_GOOGLE = 'cesiumGeo.google.noImages' satisfies TranslationKey;

/** Google's picture may leave the page only with its logo and credits, which an exported image does not carry. */
export const googleBlocksImages = (): boolean => showsGoogleMaps(useViewerStore.getState());
