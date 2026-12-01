/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A saved view as a host stores it: the camera, which models are shown, the
 * hidden or isolated elements and the section planes. The viewer's host
 * configuration can name one to open at (`open.view`), `apply-view` applies
 * one later, and "Save view" hands the current one to the host in the same
 * shape, so views round-trip.
 *
 * Positions are in the IFC world frame of the loaded models (project
 * coordinates in metres, Z up), the frame BCF viewpoints use. Elements are
 * named by IFC GlobalId, qualified by the model (a federation slot id, or
 * `processed:<sha256>` for a single processed model), because discipline
 * models may repeat a GlobalId.
 */

export type HostViewVec3 = [number, number, number];

export interface HostViewCamera {
  projection: 'perspective' | 'orthographic';
  position: HostViewVec3;
  /** Viewing direction; need not be unit length. */
  direction: HostViewVec3;
  up: HostViewVec3;
  /** Perspective only: the vertical field of view in degrees. */
  fieldOfView?: number;
  /** Orthographic: required, the height of the view in metres (BCF `ViewToWorldScale`). */
  viewToWorldScale?: number;
}

/** One element: its IFC GlobalId and the model (slot) it belongs to. `model` may be absent in older views. */
export interface HostViewElement {
  model?: string;
  globalId: string;
}

/** A clipping plane: the half-space on the side `direction` points to is cut away, as in BCF. */
export interface HostViewPlane {
  location: HostViewVec3;
  direction: HostViewVec3;
}

export interface HostSavedView {
  version: 1;
  camera: HostViewCamera;
  /**
   * The models shown and, when `hidden` is present, the models hidden; a loaded model in neither keeps
   * its visibility. Without `hidden` (older views) every loaded model not in `visible` is hidden.
   * Omitted: model visibility is left as it is.
   */
  models?: { visible: string[]; hidden?: string[] };
  /** Elements hidden. Omitted or empty: nothing is hidden. */
  hidden?: HostViewElement[];
  /** When present, only these elements are shown. Omitted: nothing is isolated. */
  isolated?: HostViewElement[];
  /** Section planes. Omitted or empty: no section. */
  section?: { planes: HostViewPlane[] };
}

/** The most elements one list (hidden or isolated) may name. */
export const MAX_VIEW_ELEMENTS = 200_000;
/** The most section planes a view may carry; the viewer shows at most its own limit of them. */
export const MAX_VIEW_PLANES = 64;
/** The longest model id or GlobalId a view may name. */
export const MAX_VIEW_REF_LENGTH = 128;

/** Why an element of a view resolved to nothing. */
export type HostViewSkipReason = 'model-not-loaded' | 'not-in-model' | 'ambiguous';

export interface HostViewSkippedElement extends HostViewElement {
  reason: HostViewSkipReason;
}

/** What applying a view did: what it applied, and what it skipped and why. */
export interface HostViewApplyReport {
  applied: {
    /** Open models whose visibility the view set. */
    models: string[];
    /** Elements hidden. */
    hidden: number;
    /** Elements isolated; null when the view isolates nothing or isolation was skipped. */
    isolated: number | null;
  };
  /** Model ids the view names that are not open. */
  missingModels: string[];
  /** How many hidden or isolated elements resolved to nothing. */
  missingElements: number;
  /** The first of them, each with its list and reason. */
  skippedElements: Array<HostViewSkippedElement & { list: 'hidden' | 'isolated' }>;
  /** The view isolates elements but none resolved: isolating nothing would hide everything, so isolation was not applied. */
  isolationSkipped?: true;
}

/**
 * How the configuration's `open.view` went; always exactly one per configured
 * view. `partial`: applied to the slots that loaded; `missingSlots` failed or
 * never started. `dropped`: another model was opened first (superseded).
 * `failed`: it could not be applied.
 */
export type StartViewOutcome =
  | ({ state: 'complete' | 'partial'; missingSlots: string[] } & HostViewApplyReport)
  | { state: 'dropped' }
  | { state: 'failed'; error: string }
  /**
   * Not applied. `webgpu-unavailable`: the load was not started, this browser cannot render.
   * `invalid-view`: the configured view is not in a shape this viewer reads; the models open
   * without it and `error` says why.
   */
  | { state: 'refused'; reason: 'webgpu-unavailable' }
  | { state: 'refused'; reason: 'invalid-view'; error: string };

/** What a "Save view" hands the host: the view, or why it could not be captured. */
export type ViewSavedMessage =
  /** `unnamedElements`: hidden or isolated elements left out because they have no IFC GlobalId. */
  | { ok: true; view: HostSavedView; unnamedElements: number }
  | { ok: false; error: string };
