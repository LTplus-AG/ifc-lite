/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useLayoutEffect, useRef, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { mintRoomId, mintRoomToken, releaseRoomClaim } from '@/lib/collab/share-link';
import { buildShareSeed, prepareShareSeed, shareRefusesEveryModel, type ShareScope } from '@/lib/collab/share-scope';

export function useShareRoomCreation({ open, hasModel, collabRoomId, scope, setNotice, resetLink, withdrawConsent }: {
  open: boolean; hasModel: boolean; collabRoomId: string | null; scope: ShareScope;
  setNotice: (notice: string | null) => void; resetLink: () => void;
  /** Hands the consent back, so a later Create link starts a fresh attempt. */
  withdrawConsent: () => void;
}) {
  const { t } = useTranslation();
  const startCollab = useViewerStore(s => s.startCollab);
  const [creating, setCreating] = useState(false);
  // Keep an explicit room owner instead of useAsyncRun: closing must stop
  // only this pending join, while an established session stays alive.
  const roomAttemptRef = useRef<{ roomId: string; joining: boolean } | null>(null);
  if (useChanged([open])) setCreating(false);
  useLayoutEffect(() => {
    return () => {
      const owner = roomAttemptRef.current;
      roomAttemptRef.current = null;
      const state = useViewerStore.getState();
      // A committed room outlives this dialog. A pending seed uses roomId as
      // its ownership check, so leaving retires the join before more uploads.
      if (owner?.joining && state.collabRoomId === owner.roomId && !state.collabSession) state.stopCollab();
    };
  }, [open]);
  // 1. Ensure a room: the creator mints an admin token (first-touch) and joins
  // with it, seeding the model, so it's authorized to mint role-scoped share
  // links thereafter. Deliberately NOT re-run by `collabRoomId` flipping to
  // the new room — the attempt ref carries this promise across re-renders.
  const createRoom = () => {
    if (!open || !hasModel || collabRoomId || roomAttemptRef.current) return false;
    // Nothing to put in a room and nothing that was ever going to go in one:
    // don't claim it. Asked here so a refused share claims nothing, and again
    // after the last await before startCollab, since the models can change at
    // any of them. Every refusal hands back the consent and the slot, so
    // Create link starts a fresh attempt once the models are shareable again.
    // WHICH models, and why, is the dialog's own derived line; both read the
    // one predicate at the SELECTED scope so they cannot disagree.
    const refuse = () => {
      roomAttemptRef.current = null;
      setCreating(false);
      withdrawConsent();
    };
    const current = useViewerStore.getState();
    if (shareRefusesEveryModel(current.models, current.activeModelId, scope)) {
      refuse();
      return false;
    }
    const roomId = mintRoomId();
    setCreating(true);
    setNotice(null);
    resetLink();
    const owner = { roomId, joining: false };
    roomAttemptRef.current = owner;
    const isCurrent = () => roomAttemptRef.current === owner;
    void (async () => {
      let adminToken: string | undefined;
      try {
        // A same-turn model swap (the click and the store update in one act)
        // has to be visible before a room is claimed.
        await Promise.resolve();
        if (!isCurrent()) return;
        const preflight = useViewerStore.getState();
        if (shareRefusesEveryModel(preflight.models, preflight.activeModelId, scope)) {
          refuse();
          return;
        }
        // Reject known-invalid metadata before claiming a room (#6565):
        // `buildShareSeed` throws on it. The seed itself is deliberately NOT
        // kept — holding it across the three awaits below would pin a removed
        // model's store and its tessellated meshes until the mint returns.
        buildShareSeed(preflight.models, preflight.activeModelId, scope, preflight.georefMutations);
        adminToken = await mintRoomToken({ roomId, role: 'admin' });
        // Models can change during minting. Read fresh and pass a seed even
        // when it is empty (a GLB workspace), so startCollab retains the owner
        // path (#4444); only a scope that refuses every model is declined.
        if (!isCurrent()) return;
        const st = useViewerStore.getState();
        const seedRefuses = shareRefusesEveryModel(st.models, st.activeModelId, scope);
        const seed = await prepareShareSeed(st.models, st.mutationViews, st.activeModelId, scope, st.georefMutations);
        if (!isCurrent()) return;
        // Both the snapshot the seed was built from and the store as it is
        // now must have something to share.
        const now = useViewerStore.getState();
        if (seedRefuses || shareRefusesEveryModel(now.models, now.activeModelId, scope)) {
          refuse();
          return;
        }
        if (now.mutationVersion !== st.mutationVersion || now.geometryContentVersion !== st.geometryContentVersion
          || now.georefMutations !== st.georefMutations || now.models !== st.models || now.activeModelId !== st.activeModelId || now.collabRoomId !== st.collabRoomId) {
          setNotice(t('shareDialog.roomCreationFailed'));
          refuse();
          return;
        }
        owner.joining = true;
        await startCollab({
          roomId,
          role: 'admin',
          token: adminToken,
          seed,
        });
        // `startCollab` resolves without a live room when the session never
        // came up (it logs why) or the user left mid-join (RoomPanel's Leave).
        // Neither is a connection failure this dialog can tell apart, and the
        // attempt ref blocks a retry until it is re-opened — so say exactly
        // that instead of sitting on "Creating room…" forever.
        if (isCurrent() && useViewerStore.getState().collabRoomId !== roomId) {
          setNotice(t('shareDialog.roomCreationFailed'));
        }
      } catch (err) {
        console.error('[collab] room creation failed:', err);
        if (isCurrent()) setNotice(t('shareDialog.linkCreationFailed'));
      } finally {
        owner.joining = false;
        // No live room after the mint: hand the claim back (#6581). The server keeps any room someone joined.
        if (adminToken && useViewerStore.getState().collabRoomId !== roomId) void releaseRoomClaim(roomId, adminToken);
        if (isCurrent()) setCreating(false);
      }
    })();
    return true;
  };

  return { creating, createRoom };
}
