/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cross-slice views: the members of OTHER slices that a slice calls through
 * the combined store's `get()`.
 *
 * A slice that needs one widens its creator's state type with the view
 * (`StateCreator<SectionSlice & SectionVisibilityView, [], [], SectionSlice>`),
 * so `get().setSectionVisible` type-checks with no cast. Each view is picked
 * from the owning slice's interface, so a rename there fails the build here.
 * Every member is optional because these slices are also composed alone
 * (their unit tests build them without the owning slice); call sites use `?.`.
 */

import type { AuthoringSessionSlice } from './authoringSessionSlice.js';
import type { CollabSlice } from './collabSlice.js';
import type { MeasurementSlice } from './measurementSlice.types.js';
import type { SceneStateSlice } from './sceneStateSlice.js';

/** The section hide toggle every cut-creating action must follow (#5893). */
export type SectionVisibilityView = Partial<Pick<SceneStateSlice, 'setSectionVisible'>>;

/** Drop a half-drawn measurement when the active tool changes. */
export type MeasureGestureView = Partial<Pick<MeasurementSlice, 'resetMeasureGesture'>>;

/** The Model workspace and the collab edit gate. */
export type WorkspaceView = Partial<
  Pick<AuthoringSessionSlice, 'workspaceMode' | 'enterModelWorkspace' | 'exitModelWorkspace'> & Pick<CollabSlice, 'canCollabEdit'>
>;

/** Author attribution, and the annotation mirror into a shared room (a no-op without a session). */
export type CollabBridgeView = Partial<Pick<CollabSlice, 'collabIdentity' | 'mirrorAnnotationUpsert' | 'mirrorAnnotationDelete'>>;
