/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Annotation slice — pins anchored to world points on the 3D scene.
 *
 * Each pin holds a short note and persists across reloads via
 * localStorage (scoped per browser, no server). Pins are NOT IFC
 * entities — they live alongside the model as an authoring overlay.
 * Future PRs will add BCF round-trip and IfcAnnotation export.
 *
 * Coordinate frame: world positions are stored in the renderer's
 * local Y-up coordinate space (the same one the camera projects
 * from). Pins are placed by raycasting the scene under the cursor;
 * the raycast intersection is already in this frame so no conversion
 * is needed at write time.
 */

import { type StateCreator } from 'zustand';
import type { CollabBridgeView } from './crossSliceViews.js';
import {
  applyAnnotationStorageDelta,
  loadInitialAnnotations,
  mergeWithRemoteAnnotations,
  readAnnotationsStorage,
  reportAnnotationPersistenceFailure,
  type PendingAnnotationOps,
} from './annotationsSlice.persistence.js';

const MAX_NOTE_LEN = 2000;

export interface AnnotationPosition {
  x: number;
  y: number;
  z: number;
}

export interface Annotation {
  id: string;
  /** World-space position in the renderer's local Y-up frame. */
  position: AnnotationPosition;
  /** Plain-text body (Markdown rendering deliberately punted to v2). */
  note: string;
  /** Express id of the entity the user clicked, when one was hit. */
  entityExpressId: number | null;
  /** Federated model id when the click landed on a model mesh; null for empty-space clicks. */
  modelId: string | null;
  createdAt: number;
  updatedAt: number;
  /** Collab author attribution (ephemeral identity). Absent for pre-collab/local pins. */
  authorId?: string;
  authorName?: string;
  authorColor?: string;
  /**
   * True for a pin that arrived from a collab peer (synced via the CRDT). Such
   * pins are session-only — they're NOT written to this browser's localStorage,
   * so a peer's markup doesn't leak into your solo sessions.
   */
  remote?: boolean;
}

export interface AnnotationDraft {
  /** Floating ID used by the inline input UI before the annotation is committed. */
  draftId: string;
  position: AnnotationPosition;
  entityExpressId: number | null;
  modelId: string | null;
}

export interface AnnotationsSlice {
  // State
  annotations: Map<string, Annotation>;
  /** Pending pin awaiting a note — drives the inline drop input. */
  draft: AnnotationDraft | null;
  /** Currently expanded pin (popover open). */
  selectedAnnotationId: string | null;

  // Actions
  /** Open the inline drop input at a world position. */
  beginDraft: (position: AnnotationPosition, entityExpressId: number | null, modelId: string | null) => void;
  /** Commit the draft into a new annotation. Empty notes drop the draft silently. */
  commitDraft: (note: string) => string | null;
  /** Cancel the draft. */
  cancelDraft: () => void;
  /** Update an existing annotation's note. */
  updateAnnotation: (id: string, note: string) => void;
  /** Delete an annotation. */
  removeAnnotation: (id: string) => void;
  /** Open the popover for an existing pin. */
  selectAnnotation: (id: string | null) => void;
  /** Wipe all annotations across all models. Used by tests / "reset". */
  clearAllAnnotations: () => void;
  /** Re-read persisted local pins after a cross-tab storage event (#15622). */
  syncAnnotationsFromStorage: () => void;

  // ── Collab sync (applied by the annotation-sync bridge; never re-mirrored) ──
  /** Upsert a peer's annotation into the local map (session-only, not persisted). */
  upsertRemoteAnnotation: (annotation: Annotation) => void;
  /** Remove a peer's annotation that was deleted in the room. */
  removeRemoteAnnotation: (id: string) => void;
}

function generateId(prefix: 'ann' | 'draft'): string {
  const rnd = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now().toString(36)}_${rnd}`;
}

function clampNote(note: string): string {
  const trimmed = note.trim();
  return trimmed.length > MAX_NOTE_LEN ? trimmed.slice(0, MAX_NOTE_LEN) : trimmed;
}

// ── Slice ────────────────────────────────────────────────────────────

export const createAnnotationsSlice: StateCreator<AnnotationsSlice & CollabBridgeView, [], [], AnnotationsSlice> = (
  set,
  get,
) => {
  const pendingUpserts = new Map<string, Annotation>();
  const pendingDeletes = new Set<string>();
  const pending: PendingAnnotationOps = { upserts: pendingUpserts, deletes: pendingDeletes };
  const clearPending = (): void => {
    pendingUpserts.clear();
    pendingDeletes.clear();
  };

  return {
    annotations: loadInitialAnnotations(),
    draft: null,
    selectedAnnotationId: null,

    beginDraft: (position, entityExpressId, modelId) => {
      set({
        draft: {
          draftId: generateId('draft'),
          position,
          entityExpressId,
          modelId,
        },
        // Drafting opens its own input — close any open popover first
        // so the two pieces of UI don't fight for focus.
        selectedAnnotationId: null,
      });
    },

    commitDraft: (note) => {
      const draft = get().draft;
      if (!draft) return null;
      const clamped = clampNote(note);
      if (clamped.length === 0) {
        set({ draft: null });
        return null;
      }
      const id = generateId('ann');
      const now = Date.now();
      // Stamp author from the (always-present) collab identity so the pin carries
      // attribution whether or not we're currently in a room.
      const identity = get().collabIdentity;
      const annotation: Annotation = {
        id,
        position: draft.position,
        note: clamped,
        entityExpressId: draft.entityExpressId,
        modelId: draft.modelId,
        createdAt: now,
        updatedAt: now,
        authorId: identity?.id,
        authorName: identity?.name,
        authorColor: identity?.color,
      };
      set((state) => {
        pendingDeletes.delete(id);
        const res = applyAnnotationStorageDelta({ kind: 'upsert', annotation }, pending);
        let next: Map<string, Annotation>;
        if (res.ok && res.stored) {
          clearPending();
          next = mergeWithRemoteAnnotations(state.annotations, res.stored);
        } else {
          if (!res.ok) pendingUpserts.set(id, annotation);
          next = new Map(state.annotations);
          next.set(id, annotation);
        }
        return {
          annotations: next,
          draft: null,
          selectedAnnotationId: null,
        };
      });
      // Mirror into the shared room (no-op when not in a session / no permission).
      get().mirrorAnnotationUpsert?.(annotation);
      return id;
    },

    cancelDraft: () => {
      set({ draft: null });
    },

    updateAnnotation: (id, note) => {
      set((state) => {
        const existing = state.annotations.get(id);
        if (!existing) return {};
        // Deleting via empty note feels surprising — keep the annotation with an
        // empty body so the user deletes explicitly via the trash icon.
        const clamped = clampNote(note);
        const updated: Annotation = { ...existing, note: clamped.length === 0 ? '' : clamped, updatedAt: Date.now() };
        const localNext = new Map(state.annotations);
        localNext.set(id, updated);
        if (updated.remote) {
          pendingUpserts.delete(id);
        } else {
          pendingDeletes.delete(id);
        }
        const res = applyAnnotationStorageDelta({ kind: 'upsert', annotation: updated }, pending);
        let next: Map<string, Annotation>;
        if (res.ok && res.stored) {
          clearPending();
          next = mergeWithRemoteAnnotations(localNext, res.stored);
        } else {
          if (!res.ok && !updated.remote) pendingUpserts.set(id, updated);
          next = localNext;
        }
        return {
          annotations: next,
          selectedAnnotationId: state.selectedAnnotationId && !next.has(state.selectedAnnotationId)
            ? null
            : state.selectedAnnotationId,
        };
      });
      // Mirror the edited pin to the room (works for your own and, with permission,
      // a peer's pin). No-op without a session.
      const updated = get().annotations.get(id);
      if (updated) get().mirrorAnnotationUpsert?.(updated);
    },

    removeAnnotation: (id) => {
      const existed = get().annotations.has(id);
      set((state) => {
        const existing = state.annotations.get(id);
        if (!existing) return {};
        const localNext = new Map(state.annotations);
        localNext.delete(id);
        pendingUpserts.delete(id);
        const res = applyAnnotationStorageDelta({ kind: 'delete', id }, pending);
        let next: Map<string, Annotation>;
        if (res.ok && res.stored) {
          clearPending();
          next = mergeWithRemoteAnnotations(localNext, res.stored);
        } else {
          if (!res.ok && !existing.remote) pendingDeletes.add(id);
          next = localNext;
        }
        return {
          annotations: next,
          selectedAnnotationId: state.selectedAnnotationId && !next.has(state.selectedAnnotationId)
            ? null
            : state.selectedAnnotationId,
        };
      });
      // Propagate the deletion to the room (gated by permission inside the mirror).
      if (existed) get().mirrorAnnotationDelete?.(id);
    },

    selectAnnotation: (id) => {
      set({ selectedAnnotationId: id });
    },

    clearAllAnnotations: () => {
      clearPending();
      applyAnnotationStorageDelta({ kind: 'clear' });
      set({ annotations: new Map(), draft: null, selectedAnnotationId: null });
    },

    syncAnnotationsFromStorage: () => {
      const read = readAnnotationsStorage();
      if (!read.ok) {
        reportAnnotationPersistenceFailure(read.failure);
        return;
      }
      set((state) => {
        const next = mergeWithRemoteAnnotations(state.annotations, read.annotations, pending);
        return {
          annotations: next,
          selectedAnnotationId: state.selectedAnnotationId && !next.has(state.selectedAnnotationId)
            ? null
            : state.selectedAnnotationId,
        };
      });
    },

    upsertRemoteAnnotation: (annotation) => {
      set((state) => {
        const localNext = new Map(state.annotations);
        localNext.set(annotation.id, annotation);
        pendingDeletes.delete(annotation.id);
        if (annotation.remote) {
          pendingUpserts.delete(annotation.id);
        }
        // Apply as a per-pin delta: writes non-remote upserts (a peer's edit of
        // our pin) and removes any stale local entry when a pin flips to remote.
        const res = applyAnnotationStorageDelta({ kind: 'upsert', annotation }, pending);
        let next: Map<string, Annotation>;
        if (res.ok && res.stored) {
          clearPending();
          next = mergeWithRemoteAnnotations(localNext, res.stored);
        } else {
          if (!res.ok && !annotation.remote) pendingUpserts.set(annotation.id, annotation);
          next = localNext;
        }
        return { annotations: next };
      });
    },

    removeRemoteAnnotation: (id) => {
      set((state) => {
        const existing = state.annotations.get(id);
        if (!existing) return {};
        const localNext = new Map(state.annotations);
        localNext.delete(id);
        pendingUpserts.delete(id);
        // Remove any persisted entry (including a stale entry from before the pin
        // flipped remote); a purely-remote pin absent from storage is a no-op.
        const res = applyAnnotationStorageDelta({ kind: 'delete', id }, pending);
        let next: Map<string, Annotation>;
        if (res.ok && res.stored) {
          clearPending();
          next = mergeWithRemoteAnnotations(localNext, res.stored);
        } else {
          if (!res.ok && !existing.remote) pendingDeletes.add(id);
          next = localNext;
        }
        return {
          annotations: next,
          selectedAnnotationId: state.selectedAnnotationId && !next.has(state.selectedAnnotationId)
            ? null
            : state.selectedAnnotationId,
        };
      });
    },
  };
};
