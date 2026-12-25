/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useViewerStore, type HierarchyMode } from '@/store';
import type { TreeNode } from './types';
import { usePresentationLayerReveal } from './usePresentationLayerReveal';
import { matchesRevealTarget } from './useRevealGlobalId';

/** The subset of a `useVirtualizer` instance this hook needs — narrow enough
 *  to accept `storeysVirtualizer` / `modelsVirtualizer` / `virtualizer` in
 *  `HierarchyPanel.tsx` without importing virtualizer generics here. */
interface ScrollableVirtualizer {
  scrollToIndex: (index: number, opts?: { align?: 'auto' | 'start' | 'center' | 'end' }) => void;
  getVirtualItems?: () => { index: number }[];
}

interface UseRevealSelectionParams {
  selectedEntityId: number | null;
  groupingMode: HierarchyMode;
  revealGlobalId: (globalId: number) => string | null;
  storeysNodes: TreeNode[];
  modelsNodes: TreeNode[];
  filteredNodes: TreeNode[];
  isMultiModel: boolean;
  storeysVirtualizer: ScrollableVirtualizer;
  modelsVirtualizer: ScrollableVirtualizer;
  virtualizer: ScrollableVirtualizer;
  container?: RefObject<HTMLDivElement | null>;
  setSearchQuery?: (query: string) => void;
  searchQuery?: string;
  groupingReady?: boolean;
}

/** First node across `storeysNodes`+`modelsNodes` (multi-model) or
 *  `filteredNodes` (single-model) — i.e. the CURRENTLY RENDERED, collapsed-
 *  aware flat list — matching `globalId`, or `null`. A perf-review finding
 *  (#5881): checking this small, already-materialised list is orders of
 *  magnitude cheaper than `revealGlobalId`'s full-tree walk, and covers the
 *  common case where the target is already on screen. */
function findAlreadyVisibleTargetId(
  isMultiModel: boolean,
  storeysNodes: TreeNode[],
  modelsNodes: TreeNode[],
  filteredNodes: TreeNode[],
  globalId: number,
): string | null {
  if (isMultiModel) {
    for (const node of storeysNodes) if (matchesRevealTarget(node, globalId)) return node.id;
    for (const node of modelsNodes) if (matchesRevealTarget(node, globalId)) return node.id;
    return null;
  }
  for (const node of filteredNodes) if (matchesRevealTarget(node, globalId)) return node.id;
  return null;
}

/** Expand ancestors and scroll to a selection made outside the tree (3D
 *  viewport, search, BCF, context menu). Activation, missing-target retry and
 *  scrolling use separate effects: the row index is only known once the node
 *  lists have re-rendered — `revealGlobalId` returns a node id, not an index
 *  into `storeysNodes`/`modelsNodes`/`filteredNodes`, and expanding ancestors
 *  is itself an async state update relative to this effect.
 *
 *  Returns `markFromTreeClick`, to be called from a `finally` block wrapping
 *  the tree's own click handler, once the click has settled on its final
 *  selection: a selection that originated from a tree row click must not
 *  re-scroll the row that produced it (#5881) — it is already on screen.
 *
 *  The click guard keys on `{ id, revision }`, not `id` alone (adversarial
 *  review, #5881): `selectionRevision` is the store's own monotonic counter,
 *  bumped by `setSelectedEntityId` on EVERY call — including a repeat click
 *  on an already-selected row, where `id` never changes. Effect A's
 *  dependency is `[selectionRevision, groupingMode]`, so it fires on every
 *  dispatch (not only on an id CHANGE) and clears the ref UNCONDITIONALLY at
 *  its top, before any early return — a deselect (`setSelectedEntityId(null)`)
 *  still consumes a pending mark, so a stale mark can never survive to
 *  falsely match a LATER, genuinely outside, re-selection of the same id.
 *  Depending on `groupingMode` too means a selection held across a grouping
 *  tab switch is re-revealed in the new grouping. A target absent from the
 *  current tree stays pending until metadata or lazy code supplies its row.
 *  Once resolved, tree updates never re-open a manually collapsed ancestor. */
export function useRevealSelection({
  selectedEntityId,
  groupingMode,
  revealGlobalId,
  storeysNodes,
  modelsNodes,
  filteredNodes,
  isMultiModel,
  storeysVirtualizer,
  modelsVirtualizer,
  virtualizer, container, setSearchQuery, searchQuery, groupingReady,
}: UseRevealSelectionParams): { markFromTreeClick: () => void } {
  const fallbackContainer = useRef<HTMLDivElement | null>(null);
  const requestedLayer = useViewerStore(s => s.pendingPresentationLayerReveal);
  const selectionRevision = useViewerStore(s => s.selectionRevision);
  const layerRequest = requestedLayer?.selectionRevision === selectionRevision ? requestedLayer : null;
  usePresentationLayerReveal(filteredNodes, container ?? fallbackContainer, virtualizer, setSearchQuery, searchQuery, groupingReady);
  const findTargetId = useCallback((globalId: number) =>
    findAlreadyVisibleTargetId(isMultiModel, storeysNodes, modelsNodes, filteredNodes, globalId)
      ?? revealGlobalId(globalId),
  [isMultiModel, storeysNodes, modelsNodes, filteredNodes, revealGlobalId]);
  const pendingTargetRef = useRef<string | null>(null);
  const unresolvedRef = useRef<{
    globalId: number; revision: number; mode: HierarchyMode; lookup: typeof findTargetId;
  } | null>(null);
  const fromTreeClickRef = useRef<{ id: number | null; revision: number } | undefined>(undefined);
  const markFromTreeClick = useCallback(() => {
    const state = useViewerStore.getState();
    fromTreeClickRef.current = { id: state.selectedEntityId, revision: state.selectionRevision };
  }, []);

  const focusSelectionRef = useRef<{ id: number; revision: number; expiresAt: number } | null>(null);
  const rendered = virtualizer.getVirtualItems?.().map(item => item.index).join(',');
  useEffect(() => {
    const previous = focusSelectionRef.current;
    focusSelectionRef.current = null;
    if (groupingMode !== 'presentation-layers' || layerRequest || selectedEntityId === null) return;
    // An armed, unresolved focus transfer follows subsequent selection intents
    // while metadata loads, even after the original layer request was retired.
    if ((requestedLayer && !layerRequest) || (previous && Date.now() <= previous.expiresAt)) {
      focusSelectionRef.current = { id: selectedEntityId, revision: selectionRevision,
        expiresAt: previous?.expiresAt ?? Date.now() + 30_000 };
    }
  }, [requestedLayer, layerRequest, selectedEntityId, selectionRevision, groupingMode]);

  useEffect(() => {
    if (layerRequest) { pendingTargetRef.current = null; unresolvedRef.current = null; }
  }, [layerRequest]);

  // Effect A: a selection was DISPATCHED (every dispatch bumps
  // `selectionRevision`, whether or not `selectedEntityId`'s value actually
  // changed). Resolve which node it maps to (and expand its ancestors, or
  // just note it's already visible) unless this dispatch came from the
  // tree's own click, which already put itself on screen.
  useEffect(() => {
    const marked = fromTreeClickRef.current;
    fromTreeClickRef.current = undefined; // unconditional: even the null/deselect run consumes it
    pendingTargetRef.current = null;
    unresolvedRef.current = null;
    if (layerRequest || selectedEntityId == null) return;
    if (marked && marked.id === selectedEntityId && marked.revision === selectionRevision) return;

    const targetId = findTargetId(selectedEntityId);
    pendingTargetRef.current = targetId;
    if (targetId === null) unresolvedRef.current = {
      globalId: selectedEntityId, revision: selectionRevision, mode: groupingMode, lookup: findTargetId,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- current lookup read fresh; only a selection dispatch or grouping change starts a new reveal
  }, [selectionRevision, groupingMode]);

  // Retry only a target that has never resolved, against a changed tree. A
  // successful reveal retires the request, so geometry updates and unrelated
  // metadata arrivals cannot undo a user's later collapse or scroll position.
  useEffect(() => {
    const request = unresolvedRef.current;
    if (layerRequest || !request || request.revision !== selectionRevision || request.mode !== groupingMode
      || request.globalId !== selectedEntityId || request.lookup === findTargetId) return;
    request.lookup = findTargetId;
    const targetId = findTargetId(request.globalId);
    if (targetId !== null) {
      unresolvedRef.current = null;
      pendingTargetRef.current = targetId;
    }
  }, [findTargetId, selectionRevision, groupingMode, selectedEntityId, layerRequest]);

  // Effect B: the rendered lists catch up (e.g. after Effect A expanded a
  // collapsed ancestor) — find the pending target's row and scroll to it.
  useEffect(() => {
    if (layerRequest) return; // An explicit assignment reveal wins over product reveal.
    const targetId = pendingTargetRef.current;
    if (targetId == null) return;

    if (isMultiModel) {
      const storeyIndex = storeysNodes.findIndex((n) => n.id === targetId);
      if (storeyIndex !== -1) {
        storeysVirtualizer.scrollToIndex(storeyIndex, { align: 'auto' });
        pendingTargetRef.current = null;
        return;
      }
      const modelIndex = modelsNodes.findIndex((n) => n.id === targetId);
      if (modelIndex !== -1) {
        modelsVirtualizer.scrollToIndex(modelIndex, { align: 'auto' });
        pendingTargetRef.current = null;
      }
      return;
    }

    const index = filteredNodes.findIndex((n) => n.id === targetId);
    if (index !== -1) {
      virtualizer.scrollToIndex(index, { align: 'auto' });
      pendingTargetRef.current = null;
    }
  }, [storeysNodes, modelsNodes, filteredNodes, isMultiModel, storeysVirtualizer, modelsVirtualizer, virtualizer, layerRequest]);

  // A newer selection replaces an explicit layer-focus intent, even if the
  // selected product's row only arrives after the lazy tree finishes loading.
  useEffect(() => {
    const focus = focusSelectionRef.current;
    if (!focus) return;
    const latest = useViewerStore.getState();
    if (latest.selectionRevision !== focus.revision || Date.now() > focus.expiresAt) { focusSelectionRef.current = null; return; }
    // A raw stored request may outlive its revision until the layer effect clears it.
    // Only a current layer intent can suppress this selection's focus.
    if (latest.pendingPresentationLayerReveal?.selectionRevision === latest.selectionRevision) {
      focusSelectionRef.current = null;
      return;
    }
    const target = findAlreadyVisibleTargetId(isMultiModel, storeysNodes, modelsNodes, filteredNodes, focus.id);
    const row = [...(container?.current?.querySelectorAll<HTMLElement>('[data-node-id]') ?? [])]
      .find(element => element.dataset.nodeId === target);
    if (row) { row.focus(); focusSelectionRef.current = null; }
  }, [filteredNodes, modelsNodes, storeysNodes, isMultiModel, container, selectionRevision, rendered, requestedLayer]);

  return { markFromTreeClick };
}
