/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What one can do with the selected entity (Properties panel header): Isolate,
 * Hide/Show, Zoom to and Issue, each with its word and the ribbon's symbol.
 * The rest sits behind "More": Show in context (ghost), Discuss with AI and the
 * display units, which cover both the Properties and the Quantities tab (#1573).
 *
 * "Show in context" answers #3618: from an Entity List row, a user can select
 * a row and reach this panel, but "Zoom to" alone does not help when the
 * object sits behind other geometry, and full Isolate (the "I" shortcut, via
 * `isolateEntity`) hides everything else and loses spatial context. This
 * button instead reuses the existing X-Ray channel
 * (`ghostExceptEntities`/`setGhostExceptEntities`, already shared by Clash,
 * IDS and BCF) to fade every other entity translucent while framing the
 * camera on the selected one, so the object is visible through the rest of
 * the model instead of disappearing behind it or isolating it away from its
 * surroundings.
 */

import { useCallback, useEffect } from 'react';
import { Ghost, MoreHorizontal } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { IconButton } from '@/components/ui/icon-button';
import { PlainButton } from '@/components/ui/plain-button';
import { DisplayAll, FocusSelected, HideSelected, IsolateSelected, Issue } from '@/icons';
import { isPanelAvailable } from '@/lib/panels/availability';
import { executeBasketIsolate } from '@/store/basket/basketCommands';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { useEffectiveHidden } from '@/components/viewer/hierarchy/useEffectiveHidden';
import { useAssistantAction } from '@/components/viewer/assistant/AssistantAction';
import { UnitDisplaySubmenu, useHasUnitOverrides } from './UnitDisplayControl';

/**
 * The fade this control installed, and the isolation as it stood BEFORE it.
 *
 * Module scope, not a ref: the claim describes the store's single shared ghost
 * channel, not this component's own state, and the control is a singleton (one
 * properties panel). A per-instance ref loses the claim across a remount -- and
 * across a selection change that remounts rather than re-renders -- which leaves
 * the previous entity admitted in the isolation with nothing able to take it back
 * out.
 */
let ownedClaim: { ghost: ReadonlySet<number>; priorIsolation: Set<number> | null } | null = null;

function EntityAction({ icon: Icon, label, onClick }: { icon: React.ElementType; label: string; onClick: () => void }) {
  return (
    <PlainButton
      onClick={onClick}
      className="flex h-11 min-w-0 flex-auto flex-col items-center justify-center gap-0.5 rounded-md px-0.5 text-2xs font-medium text-foreground/90 hover:bg-muted"
    >
      <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
      <span className="max-w-full truncate leading-tight">{label}</span>
    </PlainButton>
  );
}

/** The ribbon's Isolate, but the element stays selected: this panel shows its data and would empty itself. */
function isolateSelected() {
  const { selectedEntityId, setSelectedEntityId } = useViewerStore.getState();
  executeBasketIsolate();
  setSelectedEntityId(selectedEntityId);
}

/** Opens the issues with the form of a new one; the form pictures the view and the selected element. */
function writeIssue() {
  useViewerStore.setState({ bcfTopicFormRequested: true });
  useViewerStore.getState().openPanelInHome('bcf', 'context');
}

export function EntityHeaderActions() {
  const { t } = useTranslation();
  const assistant = useAssistantAction();
  const hasUnitOverrides = useHasUnitOverrides();
  const selectedEntityId = useViewerStore((s) => s.selectedEntityId);
  const cameraCallbacks = useViewerStore((s) => s.cameraCallbacks);
  const toggleEntityVisibility = useViewerStore((s) => s.toggleEntityVisibility);
  const isEntityVisible = useViewerStore((s) => s.isEntityVisible);
  const models = useViewerStore((s) => s.models);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const { hiddenIds, gridIds, showIds } = useEffectiveHidden(models, ifcDataStore);
  const ghostExceptEntities = useViewerStore((s) => s.ghostExceptEntities);
  const restoreVisibilityState = useViewerStore((s) => s.restoreVisibilityState);

  // The fade outlives this component: PropertiesPanel renders nothing without a
  // selection, so deselecting leaves the whole model translucent with its only
  // control gone (there is no other UI caller of clearGhost and no shortcut).
  //
  // Ownership is recorded when THIS control installs the fade, not derived from
  // the set's contents at cleanup time. Content is not proof of ownership: IDS
  // row focus (useIDS.ts:685-689) and Layer Diff (LayerDiffView.tsx:92-96) both
  // install singleton ghosts and record their own ownership, so a
  // "size === 1 and has(selection)" test at unmount would tear down THEIR
  // presentation. Recording it per render had the mirror-image bug: with the
  // fade on A and the selection moved to B, cleanup compared B against A's set,
  // matched nothing, and left the model faded forever.
  //
  // The claim carries the isolation as it was BEFORE the fade, because entering
  // may widen it to admit the selection (below) and leaving has to give the user
  // back the isolation they had, not the widened one.

  // `explicit` separates the two ways the fade ends. A user clicking a toggle that
  // renders as ON is asking for the channel to clear, whoever installed it, so the
  // click path always clears. Unmount is implicit and silent, so it only touches a
  // fade this control installed -- that is the case where clearing someone else's
  // presentation would be invisible and wrong.
  const releaseGhost = useCallback((explicit: boolean) => {
    const claim = ownedClaim;
    const s = useViewerStore.getState();
    // Identity, not contents: anything that replaced the channel since is theirs,
    // and its prior isolation is not ours to restore.
    const ours = claim !== null && s.ghostExceptEntities === claim.ghost;
    ownedClaim = null;
    if (ours) {
      // Give back the isolation as it was BEFORE the fade widened it.
      s.restoreVisibilityState({
        isolated: claim.priorIsolation,
        ghostExcept: null,
        hidden: s.hiddenEntities,
      });
    } else if (explicit && s.ghostExceptEntities !== null) {
      // Not ours, but the user asked. clearGhost preserves isolation, and we have
      // no prior isolation to restore because we never widened one.
      s.clearGhost();
    }
  }, []);

  useEffect(() => () => releaseGhost(false), [releaseGhost]);

  const isGhosted = selectedEntityId != null &&
    ghostExceptEntities !== null &&
    ghostExceptEntities.size === 1 &&
    ghostExceptEntities.has(selectedEntityId);

  // A grid and its axes hide each other and ignore isolation (#14108), so they
  // follow the hierarchy's rule. Any other element toggles its own id.
  const isGrid = selectedEntityId != null && gridIds.has(selectedEntityId);
  const isVisible = !!selectedEntityId
    && (isGrid ? !hiddenIds.has(selectedEntityId) : isEntityVisible(selectedEntityId));

  const toggleShowInContext = () => {
    if (!selectedEntityId) return;
    if (isGhosted) {
      // clearGhost, not setGhostExceptEntities(null): it preserves
      // isolation, which the setter clears.
      releaseGhost(true);
    } else {
      // Not setGhostExceptEntities: that clears isolatedEntities
      // unconditionally and nothing captured it, so isolating a zone
      // and then fading around a member destroyed the isolation for
      // good. Writing both channels keeps it. The pair is coherent --
      // isolation filters, ghosting fades what survived it -- and
      // restoreVisibilityState documents it as reachable and legal.
      // An isolation that does not contain the selection would hide
      // the very entity being shown: isEntityVisible rejects every id
      // absent from isolatedEntities, and ghosting only fades what
      // survived that filter, so the camera would frame something
      // invisible. Admit the selection rather than drop the isolation.
      // Release any fade we still own FIRST, so a move from A to B
      // computes B's prior isolation from the ORIGINAL set rather than
      // from the one A widened. Without this, A -> B -> clear restores
      // the A-widened isolation and leaves A admitted for good.
      releaseGhost(true);
      const base = useViewerStore.getState().isolatedEntities;
      const isolated = base === null
        ? null
        : base.has(selectedEntityId)
          ? base
          : new Set([...base, selectedEntityId]);
      restoreVisibilityState({
        isolated,
        ghostExcept: new Set([selectedEntityId]),
        hidden: useViewerStore.getState().hiddenEntities,
      });
      // Read the ghost identity BACK: restoreVisibilityState copies the
      // set it is given, so the object handed in is not the one
      // installed. Keep the ORIGINAL isolation, not the widened one.
      const installed = useViewerStore.getState().ghostExceptEntities;
      if (installed) ownedClaim = { ghost: installed, priorIsolation: base };
      cameraCallbacks.frameSelection?.();
    }
  };

  return (
    <>
      <EntityAction icon={IsolateSelected} label={t('ribbon.elements.isolate')} onClick={isolateSelected} />
      <EntityAction
        icon={isVisible ? HideSelected : DisplayAll}
        label={isVisible ? t('properties.entityHeaderActions.hide') : t('properties.entityHeaderActions.show')}
        onClick={() => {
          if (!selectedEntityId) return;
          if (isGrid && !isVisible) showIds([selectedEntityId]);
          else toggleEntityVisibility(selectedEntityId);
        }}
      />
      <EntityAction
        icon={FocusSelected}
        label={t('properties.entityHeaderActions.zoomTo')}
        onClick={() => {
          if (selectedEntityId && cameraCallbacks.frameSelection) cameraCallbacks.frameSelection();
        }}
      />
      {isPanelAvailable('bcf') && (
        <EntityAction icon={Issue} label={t('properties.entityHeaderActions.issue')} onClick={writeIssue} />
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {/* Coloured while something behind it is on, so a fade or another unit is never out of sight. */}
          <IconButton
            label={t('panelHeader.moreActions')}
            size="icon-sm"
            className={isGhosted || hasUnitOverrides ? 'shrink-0 text-primary' : 'shrink-0'}
          >
            <MoreHorizontal className="h-4 w-4" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={toggleShowInContext}>
            <Ghost className="mr-2 h-4 w-4" />
            {isGhosted ? t('properties.entityHeaderActions.clearShowInContext') : t('properties.entityHeaderActions.showInContext')}
          </DropdownMenuItem>
          {assistant && (
            <DropdownMenuItem onSelect={assistant.onSelect}>
              <span className="mr-2" aria-hidden="true">{assistant.icon}</span>
              {assistant.label}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <UnitDisplaySubmenu />
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
