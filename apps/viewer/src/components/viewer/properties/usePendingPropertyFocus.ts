/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { useViewerStore } from '@/store';
import { memberKey } from './memberKey';

/**
 * One-shot "jump to the property I just added in bSDD" focus (issue #1107).
 * The bSDD card arms `pendingPropertyFocus` and the user crosses over via its
 * "Edit in Properties" bar. Adjusts local highlight/filter state during render
 * so the first commit highlights the target row, then clears the store flag
 * and scrolls the painted row into view in effects.
 */
export function usePendingPropertyFocus(
  selectedEntity: { modelId: string; expressId: number } | null | undefined,
  propertiesActiveTab: string,
  find: string,
  setFind: (value: string) => void,
): string | null {
  const pendingPropertyFocus = useViewerStore((s) => s.pendingPropertyFocus);
  const [focusedPropKey, setFocusedPropKey] = useState<string | null>(null);
  const [consumedFocus, setConsumedFocus] = useState<typeof pendingPropertyFocus>(null);
  const selectionChanged = useChanged([selectedEntity?.modelId, selectedEntity?.expressId]);
  const matchingFocus = !selectionChanged
    && propertiesActiveTab === 'properties'
    && pendingPropertyFocus
    && selectedEntity
    && pendingPropertyFocus.modelId === selectedEntity.modelId
    && pendingPropertyFocus.entityId === selectedEntity.expressId
    ? pendingPropertyFocus
    : null;

  if (selectionChanged) {
    if (focusedPropKey !== null) setFocusedPropKey(null);
    if (consumedFocus !== null) setConsumedFocus(null);
  } else if (matchingFocus && matchingFocus !== consumedFocus) {
    setConsumedFocus(matchingFocus);
    if (find !== '') setFind('');
    const key = `${matchingFocus.entityId}:${memberKey(matchingFocus.psetName, matchingFocus.propName)}`;
    if (focusedPropKey !== key) setFocusedPropKey(key);
  } else if (!pendingPropertyFocus && consumedFocus !== null) {
    setConsumedFocus(null);
  }

  useEffect(() => {
    if (!matchingFocus) return;
    const state = useViewerStore.getState();
    if (state.pendingPropertyFocus === matchingFocus) {
      state.setPendingPropertyFocus(null);
    }
  }, [matchingFocus]);

  // A new selection abandons any armed arm-then-cross-over focus (issue #1107).
  const prevSelectionRef = useRef<{ modelId?: string; expressId?: number }>({
    modelId: selectedEntity?.modelId,
    expressId: selectedEntity?.expressId,
  });
  useEffect(() => {
    const prev = prevSelectionRef.current;
    if (prev.modelId === selectedEntity?.modelId && prev.expressId === selectedEntity?.expressId) return;
    prevSelectionRef.current = { modelId: selectedEntity?.modelId, expressId: selectedEntity?.expressId };
    const state = useViewerStore.getState();
    if (state.pendingPropertyFocus) state.setPendingPropertyFocus(null);
  }, [selectedEntity?.modelId, selectedEntity?.expressId]);

  // Once the focused row is painted, scroll it into view and let the highlight fade.
  useEffect(() => {
    if (!focusedPropKey) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        let el: Element | null = null;
        document.querySelectorAll('[data-prop-focus-key]').forEach((node) => {
          if (node.getAttribute('data-prop-focus-key') === focusedPropKey) el = node;
        });
        if (el) {
          const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
          (el as Element).scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
        }
      });
    });
    const fade = window.setTimeout(() => setFocusedPropKey(null), 2400);
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      window.clearTimeout(fade);
    };
  }, [focusedPropKey]);

  return focusedPropKey;
}
