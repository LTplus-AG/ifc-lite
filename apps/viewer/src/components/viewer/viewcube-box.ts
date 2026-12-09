/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ViewCube's on-screen box, in one place: `ViewCube` draws at this size,
 * `ViewportOverlays` anchors it at this inset from the viewport's top-right
 * corner, and `ViewportHud` derives the room it keeps clear of it (the
 * top-right region starts below it, the top-center lane stops left of it).
 * Change the cube here and the HUD follows, so the two cannot drift apart.
 */

/** Edge length of the cube's box, in CSS px. */
export const VIEW_CUBE_SIZE_PX = 72;

/**
 * Edge length of the cube on a phone, in CSS px. The cube is drawn rotated
 * under perspective, so its silhouette at the resting pose is about 1.53
 * edges wide: the desktop cube draws about 110px across, this one about
 * 72px. On a phone the cube has faces only (`ViewCube`'s `facesOnly`): edge
 * and corner pieces this small would be too narrow for a finger, so each face
 * is one whole tap target and its label has the whole face.
 */
export const VIEW_CUBE_PHONE_SIZE_PX = 47;

/** The perspective distance per px of edge: the desktop 200px over 72px, so
 *  a cube of any size is drawn in the same proportions. */
export const VIEW_CUBE_PERSPECTIVE_PER_EDGE = 200 / VIEW_CUBE_SIZE_PX;

/** Inset of the cube's box from the viewport's top edge, in CSS px. */
export const VIEW_CUBE_INSET_PX = 24;

/**
 * Inset of the cube's box from the viewport's right edge, in CSS px.
 *
 * Larger than the top inset because the cube is drawn rotated: at its resting
 * isometric pose the desktop cube's silhouette reaches about 19px past its box
 * sideways (a face diagonal is 1.41 of an edge, plus the perspective) but only
 * about 11px above it, so 8px more than the top inset gives both edges a 13px
 * visible gap. The smaller phone cube overhangs its box by about 12px sideways
 * and 7px above, so there its gaps are larger, about 20px and 17px.
 */
export const VIEW_CUBE_RIGHT_INSET_PX = VIEW_CUBE_INSET_PX + 8;

/** Top inset plus size: how far the cube reaches down from the top edge. */
export const VIEW_CUBE_REACH_PX = VIEW_CUBE_INSET_PX + VIEW_CUBE_SIZE_PX;

/**
 * The cube's top as CSS: its inset, or the screen's top system inset (status
 * bar, Dynamic Island) where that is deeper, so the cube is never under it
 * (#9718). Equal to `VIEW_CUBE_INSET_PX` wherever there is no inset.
 */
export const VIEW_CUBE_TOP = `max(${VIEW_CUBE_INSET_PX}px, env(safe-area-inset-top))`;

/** `VIEW_CUBE_REACH_PX` as CSS, following `VIEW_CUBE_TOP` below a top system inset. */
export const VIEW_CUBE_REACH = `calc(${VIEW_CUBE_TOP} + ${VIEW_CUBE_SIZE_PX}px)`;

/** Right inset plus size: how far the cube reaches in from the right edge. */
export const VIEW_CUBE_REACH_X_PX = VIEW_CUBE_RIGHT_INSET_PX + VIEW_CUBE_SIZE_PX;

/** Width of the edge and corner bands on each face, in CSS px. */
export const VIEW_CUBE_EDGE_BAND_PX = 16;
