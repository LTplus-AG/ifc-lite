/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Wires `useTreeKeyboard` + `computeAriaTreeAttrs` to `HierarchyPanel.tsx`'s
 * three virtualized lists in one call (#5883), so the panel itself only
 * destructures the result instead of repeating the per-list boilerplate
 * three times (keeps the panel under its module-size allowlist row).
 */

import { useCallback, useMemo, type RefObject } from 'react';
import { useTranslation } from '@/i18n';
import type { TreeNode } from './types';
import { computeAriaTreeAttrs, type AriaTreeAttrs } from './ariaTreeAttrs';
import { useTreeKeyboard, type NodeActivationModifiers, type UseTreeKeyboardResult } from './useTreeKeyboard';

interface ScrollableVirtualizer {
  scrollToIndex: (index: number, opts?: { align?: 'auto' | 'start' | 'center' | 'end' }) => void;
  getVirtualItems: () => ReadonlyArray<{ index: number }>;
}

interface UseHierarchyTreeKeyboardParams {
  storeysRef: RefObject<HTMLDivElement | null>;
  modelsRef: RefObject<HTMLDivElement | null>;
  parentRef: RefObject<HTMLDivElement | null>;
  storeysNodes: TreeNode[];
  modelsNodes: TreeNode[];
  filteredNodes: TreeNode[];
  storeysVirtualizer: ScrollableVirtualizer;
  modelsVirtualizer: ScrollableVirtualizer;
  virtualizer: ScrollableVirtualizer;
  toggleExpand: (nodeId: string) => void;
  groupingMode: string;
  /** A `model-header` row's click is handled by its own `onModelHeaderClick`
   *  (select model + toggle expand), not `handleNodeClick` — Enter/Space
   *  mirrors that one branch, then delegates everything else to the exact
   *  function a mouse click uses so Ctrl/Shift multi-select behaves
   *  identically from keyboard and mouse. */
  handleNodeClick: (node: TreeNode, e: NodeActivationModifiers, section: 'storeys' | 'models' | 'filtered', index: number) => void;
  handleModelHeaderClick: (modelId: string, nodeId: string, hasChildren: boolean) => void;
}

export interface UseHierarchyTreeKeyboardResult {
  storeysAriaAttrs: AriaTreeAttrs[];
  modelsAriaAttrs: AriaTreeAttrs[];
  filteredAriaAttrs: AriaTreeAttrs[];
  storeysTreeKeyboard: UseTreeKeyboardResult;
  modelsTreeKeyboard: UseTreeKeyboardResult;
  legacyTreeKeyboard: UseTreeKeyboardResult;
  /** Accessible label for the single-model/grouped tree — the exact title
   *  the visible `SectionHeader` renders, so the tree's ARIA name never
   *  drifts from what a sighted user reads above it. */
  singleTreeSectionTitle: string;
}

export function useHierarchyTreeKeyboard({
  storeysRef, modelsRef, parentRef,
  storeysNodes, modelsNodes, filteredNodes,
  storeysVirtualizer, modelsVirtualizer, virtualizer,
  toggleExpand, groupingMode, handleNodeClick, handleModelHeaderClick,
}: UseHierarchyTreeKeyboardParams): UseHierarchyTreeKeyboardResult {
  const { t } = useTranslation();

  const activateInSection = useCallback((section: 'storeys' | 'models' | 'filtered') => (node: TreeNode, modifiers: NodeActivationModifiers, index: number) => {
    if (node.type === 'model-header' && node.id !== 'models-header') {
      handleModelHeaderClick(node.modelIds[0], node.id, node.hasChildren);
      return;
    }
    handleNodeClick(node, modifiers, section, index);
  }, [handleModelHeaderClick, handleNodeClick]);

  const filteredAriaAttrs = useMemo(() => computeAriaTreeAttrs(filteredNodes), [filteredNodes]);
  const storeysAriaAttrs = useMemo(
    () => (storeysNodes === filteredNodes ? filteredAriaAttrs : computeAriaTreeAttrs(storeysNodes)),
    [storeysNodes, filteredNodes, filteredAriaAttrs],
  );
  const modelsAriaAttrs = useMemo(() => computeAriaTreeAttrs(modelsNodes), [modelsNodes]);

  const storeysTreeKeyboard = useTreeKeyboard({
    nodes: storeysNodes, containerRef: storeysRef, virtualizer: storeysVirtualizer, onToggleExpand: toggleExpand, onActivate: activateInSection('storeys'),
  });
  const modelsTreeKeyboard = useTreeKeyboard({
    nodes: modelsNodes, containerRef: modelsRef, virtualizer: modelsVirtualizer, onToggleExpand: toggleExpand, onActivate: activateInSection('models'),
  });
  const legacyTreeKeyboard = useTreeKeyboard({
    nodes: filteredNodes, containerRef: parentRef, virtualizer, onToggleExpand: toggleExpand, onActivate: activateInSection('filtered'),
  });

  const singleTreeSectionTitle = groupingMode === 'spatial' ? t('hierarchy.panel.sectionTitle.spatial')
    : groupingMode === 'type' ? t('hierarchy.panel.sectionTitle.byClass')
    : groupingMode === 'material' ? t('hierarchy.panel.sectionTitle.byMaterial')
    : groupingMode === 'presentation-layers' ? t('hierarchy.panel.sectionTitle.byPresentationLayer')
    : groupingMode === 'classifications' ? t('hierarchy.panel.groupFilter.classifications')
    : groupingMode === 'groups' ? t('hierarchy.panel.sectionTitle.byGroup')
    : t('hierarchy.panel.sectionTitle.byType');

  return {
    storeysAriaAttrs, modelsAriaAttrs, filteredAriaAttrs,
    storeysTreeKeyboard, modelsTreeKeyboard, legacyTreeKeyboard,
    singleTreeSectionTitle,
  };
}
