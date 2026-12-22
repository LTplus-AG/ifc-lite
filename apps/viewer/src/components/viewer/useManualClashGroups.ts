/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import type { ClashFocusMode } from '@/hooks/useClash';
import type { AsyncRun } from '@/hooks/useAsyncRun';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import {
  defaultManualClashGroupName,
  manualClashMember,
  removeResolvedManualClashMember,
  resolveManualClashGroups,
  type ManualClashGroup,
} from '@/lib/clash/manual-groups';
import { clashGroupLibrary, useClashGroupLibrary, EMPTY_MANUAL_GROUPS, saveCurrentClashGroups } from '@/lib/clash/group-workspace';
import {
  type FocusedClashGroup,
} from '@/lib/clash/group-focus';
import {createNativeClashTopic,StaleCaptureError} from '@/lib/clash/clash-native-topic';
import { sortClashes, type Clash, type ClashSeverity, type ClashSortBy } from '@ifc-lite/clash';
import { useTranslation } from '@/i18n';
import { useResultSelection } from './result/useResultSelection';
import { SEVERITY, SEVERITY_ORDER } from './clash/severity';


export interface ManualClashSection {
  key: string;
  label: string;
  color?: string;
  items: Clash[];
  manualGroupId?: string;
}

export type ManualGroupDialog =
  | { mode: 'create'; initialName: string }
  | { mode: 'rename'; initialName: string; groupId: string }
  | { mode: 'addToGroup'; groupId: string };

export interface DialogProps {
  initialName: string;
  memberCount: number;
}

interface UseManualClashGroupsOptions {
  clashes: readonly Clash[] | undefined;
  visibleClashes: readonly Clash[];
  sortBy: ClashSortBy;
  focusMode: ClashFocusMode;
  focusClashes: (clashes: readonly Clash[], mode: ClashFocusMode) => FocusedClashGroup | null;
  /** The panel's shared BCF-topic flight: one capture at a time, stale after the panel closes. */
  runTopic: AsyncRun['start'];
  showGroups: () => void;
}

const EMPTY_CLASHES: Clash[] = [];

/** Order-independent 96-bit fingerprint of a string set (avoids O(N log N) sort + multi-MB join on 50k+ clashes). */
function orderIndependentIdFingerprint(ids: readonly string[]): string {
  let xorA = 0;
  let sumA = 0;
  let xorB = 0;
  for (let i = 0; i < ids.length; i += 1) {
    const s = ids[i];
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let j = 0; j < s.length; j += 1) {
      const c = s.charCodeAt(j);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + j), 0x85ebca6b) >>> 0;
    }
    xorA = (xorA ^ h1) >>> 0;
    sumA = (sumA + h1) >>> 0;
    xorB = (xorB ^ h2) >>> 0;
  }
  return `${ids.length}:${xorA.toString(16)}:${sumA.toString(16)}:${xorB.toString(16)}`;
}

function getDialogProps(dialog: ManualGroupDialog | null, selectedCount: number, sections: ManualClashSection[]): DialogProps {
  if (!dialog) return { initialName: '', memberCount: 0 };
  if (dialog.mode === 'create') return { initialName: dialog.initialName, memberCount: selectedCount };
  if (dialog.mode === 'rename') return { initialName: dialog.initialName, memberCount: 0 };
  const group = sections.find((s) => s.manualGroupId === dialog.groupId);
  return { initialName: group?.label ?? '', memberCount: selectedCount };
}

export function useManualClashGroups({
  clashes,
  visibleClashes,
  sortBy,
  focusMode,
  focusClashes,
  runTopic,
  showGroups,
}: UseManualClashGroupsOptions) {
  const definitions = useClashGroupLibrary(state => state.entries.find(entry => entry.id === state.activeId)?.groups ?? EMPTY_MANUAL_GROUPS);
  const workspaceId = useClashGroupLibrary(state => state.activeId);
  // Checked findings on the shared result selection (U02, #6925): the whole
  // filtered population is loaded, so "select all" is authoritative at once,
  // and a filter change drops a select-all that no longer means what it said.
  // `visibleClashes` is rebuilt on a re-sort or a review decision too, which
  // change no membership, so the population is keyed by its id SET, not by
  // the array instance or its order.
  const visibleIds = useMemo(() => visibleClashes.map((clash) => clash.id), [visibleClashes]);
  const populationKey = useMemo(() => orderIndependentIdFingerprint(visibleIds), [visibleIds]);
  const selection = useResultSelection({
    populationTotal: visibleIds.length,
    resolvePopulation: useCallback(async () => visibleIds, [visibleIds]),
    populationKey,
  });
  const { dispatch: dispatchSelection } = selection;
  const checkedIds = selection.state.selected;
  const [dialog, setDialog] = useState<ManualGroupDialog | null>(null);
  const setBcfPanelVisible = useViewerStore((state) => state.setBcfPanelVisible);
  const { t } = useTranslation();

  const workspaceChanged = useChanged([workspaceId]);
  const clashesChanged = useChanged([clashes]);
  if (workspaceChanged || clashesChanged) dispatchSelection({ type: 'clear' });
  if (workspaceChanged) setDialog(null);
  useEffect(() => { void clashGroupLibrary.initialize(); }, []);

  const resolved = useMemo(
    () => resolveManualClashGroups(definitions, clashes ?? []),
    [definitions, clashes],
  );
  const sections = useMemo<ManualClashSection[]>(() => {
    if (resolved.length === 0) {
      return visibleClashes.length > 0
        ? [{ key: 'manual-ungrouped', label: 'Ungrouped', items: visibleClashes as Clash[] }]
        : [];
    }
    const visibleIdSet = new Set(visibleClashes.map((clash) => clash.id));
    const groupedIds = new Set(resolved.flatMap((group) => group.members.map((member) => member.id)));
    const grouped = resolved
      .map(({ definition, members }) => {
        const items = sortClashes(members.filter((member) => visibleIdSet.has(member.id)), sortBy);
        const severity = items.reduce<ClashSeverity>(
          (best, item) => SEVERITY_ORDER.indexOf(item.severity) < SEVERITY_ORDER.indexOf(best) ? item.severity : best,
          'info',
        );
        return {
          key: definition.id,
          label: definition.name,
          color: SEVERITY[severity].color,
          items,
          manualGroupId: definition.id,
        };
      })
      .filter((section) => section.items.length > 0);
    const ungrouped = visibleClashes.filter((clash) => !groupedIds.has(clash.id));
    return ungrouped.length > 0
      ? [...grouped, { key: 'manual-ungrouped', label: 'Ungrouped', items: [...ungrouped] }]
      : grouped;
  }, [resolved, visibleClashes, sortBy]);
  const membersById = useMemo(
    () => new Map(resolved.map((group) => [group.definition.id, group.members])),
    [resolved],
  );
  const selected = useMemo(
    () => (checkedIds.size === 0 ? EMPTY_CLASHES : (clashes ?? []).filter((clash) => checkedIds.has(clash.id))),
    [clashes, checkedIds],
  );

  const commit = useCallback((next: ManualClashGroup[]): boolean => {
    if (!saveCurrentClashGroups(next)) {
      toast.error(t('clashGroups.storageNotReady'));
      return false;
    }
    return true;
  }, [t]);

  const openCreate = useCallback((): void => {
    if (selected.length < 2) return;
    const claimed = new Set(resolved.flatMap((group) => group.members.map((member) => member.id)));
    if (selected.some((clash) => claimed.has(clash.id))) {
      toast.error('Remove already-grouped clashes from their current group before regrouping them.');
      return;
    }
    setDialog({
      mode: 'create',
      initialName: defaultManualClashGroupName(selected, definitions.length + 1),
    });
  }, [selected, definitions, resolved]);

  const openAddToGroup = useCallback((groupId: string): void => {
    if (selected.length === 0) return;
    const claimed = new Set(resolved.flatMap((group) => group.members.map((member) => member.id)));
    if (selected.some((clash) => claimed.has(clash.id))) {
      toast.error(t('clashGroups.alreadyGroupedError'));
      return;
    }
    setDialog({ mode: 'addToGroup', groupId });
  }, [selected, resolved, t]);

  const submitDialog = useCallback((name: string): boolean => {
    if (!dialog) return false;
    if (dialog.mode === 'rename') {
      return commit(definitions.map((group) => group.id === dialog.groupId ? { ...group, name } : group));
    }
    if (dialog.mode === 'addToGroup') {
      const next = definitions.map((group) => group.id === dialog.groupId
        ? { ...group, members: [...group.members, ...selected.map(manualClashMember)] }
        : group);
      if (commit(next)) {
        dispatchSelection({ type: 'clear' });
        showGroups();
        return true;
      }
      return false;
    }
    const next = [...definitions, {
      id: `manual-${crypto.randomUUID()}`,
      name,
      members: selected.map(manualClashMember),
    }];
    if (commit(next)) {
      dispatchSelection({ type: 'clear' });
      showGroups();
      return true;
    }
    return false;
  }, [dialog, definitions, selected, commit, showGroups, dispatchSelection]);

  const removeGroup = useCallback((groupId: string): void => {
    commit(definitions.filter((group) => group.id !== groupId));
  }, [definitions, commit]);

  const removeMember = useCallback((groupId: string, clash: Clash): void => {
    commit(removeResolvedManualClashMember(definitions, resolved, groupId, clash));
  }, [definitions, resolved, commit]);

  const createBcfTopic = useCallback(async (groupId:string):Promise<void> => {
    const group=resolved.find(item=>item.definition.id===groupId); if(!group?.members.length)return;
    await runTopic(async({isCurrent})=>{try{
      const created=await createNativeClashTopic({clashes:group.members,total:group.members.length,groupName:group.definition.name,mode:focusMode,focusClashes,isCurrent});
      if(created)toast.success(t('clashTools.bcfTopic.created'),{label:t('clashTools.bcfTopic.open'),onClick:()=>setBcfPanelVisible(true)});
    }catch(error){if(!(error instanceof StaleCaptureError))console.error('[clash] Manual-group BCF topic creation failed:',error);if(isCurrent())toast.error(error instanceof Error?error.message:'Could not create a BCF topic for this clash group.');}});
  },[resolved,runTopic,focusMode,focusClashes,t,setBcfPanelVisible]);

  const dialogProps = useMemo(
    () => getDialogProps(dialog, selected.length, sections),
    [dialog, selected.length, sections],
  );

  return {
    sections,
    groupCount: sections.filter((section) => section.manualGroupId).length,
    membersById,
    selected,
    checkedIds,
    selection,
    visibleIds,
    dialog,
    setDialog,
    dialogProps,
    openCreate,
    openAddToGroup,
    submitDialog,
    removeGroup,
    removeMember,
    createBcfTopic,
  };
}
