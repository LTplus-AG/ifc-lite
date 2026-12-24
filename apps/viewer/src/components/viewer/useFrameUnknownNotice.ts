/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useEffect, useRef } from 'react';
import { toast } from '@/components/ui/toast';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { resolve as translate } from '@/i18n/registry';
import { useViewerStore } from '@/store';

const KEY = 'placement-frame-unknown';

/**
 * Says once per opened model that it may stand in the wrong place and that changes to its place are not saved, because
 * its record does not say which frame it is from (`ModelPlacement.frameUnknown`, #14889). One notice names all of them, so
 * that they do not push each other off the screen. It stays until it is dismissed or no model in it is uncertain any more.
 */
export function useFrameUnknownNotice(): void {
  const told = useRef(new Set<string>()), named = useRef(new Set<string>());
  useEffect(() => {
    const update = () => {
      const { models, modelPlacement: { placements } } = useViewerStore.getState();
      const open = getToasts().find((item) => item.key === KEY);
      if (!open) named.current.clear(); // dismissed
      for (const id of told.current) if (!models.has(id)) told.current.delete(id);
      for (const id of models.keys()) {
        if (!placements.get(id)?.frameUnknown || told.current.has(id)) continue;
        told.current.add(id);
        named.current.add(id);
      }
      const names = [...models].filter(([id]) => named.current.has(id) && placements.get(id)?.frameUnknown).map(([, model]) => model.name);
      named.current = new Set([...named.current].filter((id) => placements.get(id)?.frameUnknown));
      if (names.length === 0) { if (open) dismiss(open.id); return; }
      const message = translate('notices.placement.frameUnknown', { models: names.join(', ') });
      if (open?.message !== message) toast.error(message, KEY);
    };
    update();
    return useViewerStore.subscribe((state, previous) => {
      if (state.models !== previous.models || state.modelPlacement.placements !== previous.modelPlacement.placements) update();
    });
  }, []);
}
