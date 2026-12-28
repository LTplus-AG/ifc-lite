/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { toast } from '@/components/ui/toast-store';
import { resolve as t } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { markInstancedPartMissing } from '@/store/instancedShardQueue';

/**
 * Tell the user, once per load, that a part of `modelId` is missing from the 3D view: it could not be
 * read, or its upload to the graphics card failed. Nothing else draws its elements.
 */
export function tellPartMissing(modelId: string): void {
  if (!markInstancedPartMissing(modelId)) return;
  toast.error(t('modelLoad.partUnreadable', { model: useViewerStore.getState().models.get(modelId)?.name ?? modelId }));
}
