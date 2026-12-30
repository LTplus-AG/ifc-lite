/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useEffect, useRef, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { mintRoomId, mintRoomToken, releaseRoomClaim } from '@/lib/collab/share-link';
import { ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { buildShareSeed, prepareShareSeed, shareRefusesEveryModel, type ShareScope } from '@/lib/collab/share-scope';

export function useShareRoomCreation({ open, hasModel, collabRoomId, awaitingConsent, scope, setNotice, resetLink, withdrawConsent }: {
  open: boolean; hasModel: boolean; collabRoomId: string | null; awaitingConsent: boolean; scope: ShareScope;
  setNotice: (notice: string | null) => void; resetLink: () => void;
  /** Hands the consent back, so a later Create link starts a fresh attempt. */
  withdrawConsent: () => void;
}) {
  const { t } = useTranslation();
  const startCollab = useViewerStore(s => s.startCollab);
  const models = useViewerStore(s => s.models);
  const activeModelId = useViewerStore(s => s.activeModelId);
  const [creating, setCreating] = useState(false);
  const [attemptActive, setAttemptActive] = useState(false);
  // Keep an explicit room owner instead of useAsyncRun: closing must stop
  // only this pending join, while an established session stays alive.
  const roomAttemptRef = useRef<{ roomId: string; joining: boolean } | null>(null);

  const openChanged = useChanged([open]);
  const shouldStart = open && hasModel && !collabRoomId && !awaitingConsent;
  const startingAttempt = shouldStart && (openChanged || !attemptActive);
  if (startingAttempt) {
    if (shareRefusesEveryModel(models, activeModelId, scope)) {
      setCreating(false);
      setAttemptActive(false);
      withdrawConsent();
    } else {
      setAttemptActive(true);
      setCreating(true);
      setNotice(null);
      resetLink();
    }
  } else if (openChanged) {
    setCreating(false);
    setAttemptActive(false);
  }

  useEffect(() => {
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
  useEffect(() => {
    if (!open) {
      roomAttemptRef.current = null;
      return;
    }
    if (!attemptActive || !hasModel || collabRoomId || roomAttemptRef.current) return;
    const roomId = mintRoomId();
    const owner = { roomId, joining: false };
    roomAttemptRef.current = owner;
    const isCurrent = () => roomAttemptRef.current === owner;
    const refuse = () => {
      if (!isCurrent()) return;
      roomAttemptRef.current = null;
      setAttemptActive(false);
      setCreating(false);
      withdrawConsent();
    };
    void (async () => {
      let adminToken: string | undefined;
      try {
        const current = useViewerStore.getState();
        if (shareRefusesEveryModel(current.models, current.activeModelId, scope)) {
          refuse();
          return;
        }
        // Reject known-invalid metadata before claiming a room (#6565):
        // `buildShareSeed` throws on it. The seed itself is deliberately NOT
        // kept — holding it across the three awaits below would pin a removed
        // model's store and its tessellated meshes until the mint returns.
        buildShareSeed(current.models, current.activeModelId, scope, current.georefMutations);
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
        // Expected, and its message names the model: for the user, not for the log.
        const refusal = err instanceof ModelShapesUnreadableError ? err.message : null;
        if (refusal === null) console.error('[collab] room creation failed:', err);
        if (isCurrent()) setNotice(refusal ?? t('shareDialog.linkCreationFailed'));
        // The model may be readable once it is opened again or a preview is closed: offer Create link again.
        if (refusal !== null) refuse();
      } finally {
        owner.joining = false;
        // No live room after the mint: hand the claim back (#6581). The server keeps any room someone joined.
        if (adminToken && useViewerStore.getState().collabRoomId !== roomId) void releaseRoomClaim(roomId, adminToken);
        if (isCurrent()) setCreating(false);
      }
    })();
  }, [open, attemptActive, hasModel, collabRoomId, startCollab, scope, setNotice, withdrawConsent, t]);

  return creating;
}
