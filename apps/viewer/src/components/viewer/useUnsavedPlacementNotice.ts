/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useEffect, useRef } from 'react';
import { toast } from '@/components/ui/toast';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { resolve as translate } from '@/i18n/registry';
import type { ModelPlacement } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';

/** Why changes to a model's place are not saved, and the text that says so. */
const REASONS = [
  { key: 'placement-frame-unknown', text: 'notices.placement.frameUnknown', holds: (place?: ModelPlacement) => !!place?.frameUnknown },
  { key: 'placement-session-only', text: 'notices.placement.sessionOnly', holds: (place?: ModelPlacement) => place?.unread === 'failed' },
] as const;

/**
 * Says once per opened model that changes to its place are not saved, because its record is one of an earlier viewer that
 * cannot be read for certain (#14889): it does not say which frame it is from, and the model may stand in the wrong place,
 * or the model did not load completely. One notice for each reason names all of its models, so that they do not push each
 * other off the screen. It stays until it is dismissed or the reason holds for none of them any more.
 */
export function useUnsavedPlacementNotice(): void {
  const reasons = useRef(REASONS.map((reason) => ({ ...reason, told: new Set<string>(), named: new Set<string>() })));
  useEffect(() => {
    const update = () => {
      const { models, modelPlacement: { placements } } = useViewerStore.getState();
      for (const { key, text, holds, told, named } of reasons.current) {
        const open = getToasts().find((item) => item.key === key);
        if (!open) named.clear(); // dismissed
        for (const id of told) if (!models.has(id)) told.delete(id);
        for (const id of named) if (!models.has(id) || !holds(placements.get(id))) named.delete(id);
        for (const id of models.keys()) {
          if (!holds(placements.get(id)) || told.has(id)) continue;
          told.add(id);
          named.add(id);
        }
        if (named.size === 0) { if (open) dismiss(open.id); continue; }
        const names = [...models].filter(([id]) => named.has(id)).map(([, model]) => model.name);
        const message = translate(text, { models: names.join(', ') });
        if (open?.message !== message) toast.error(message, key);
      }
    };
    update();
    return useViewerStore.subscribe((state, previous) => {
      if (state.models !== previous.models || state.modelPlacement.placements !== previous.modelPlacement.placements) update();
    });
  }, []);
}
