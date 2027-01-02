/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// This module has no imports, so a worker that needs only the number pulls in nothing else.
//
// #4056: pre-revision flat caches have reversed winding after a proper rotation.
// #4934: a 1-10km model cached under an older revision carries the pre-lowered
// RTC gate's un-rebased meshes and `needsShift: false` frame; bumping this
// forces a re-tessellate so the corrected pre-pass output actually runs on
// reload rather than being served from a cache built against the old gate.
// #5409: openings now always carry the overlay colour, and class-toggled
// classes never ride the instanced shard; an older entry would still serve
// opaque grey openings on the shard, where the Openings toggle cannot reach.
// #5743: #5689 corrected LV95 mesh coordinates; revision-3 entries still hold
// the pre-fix geometry and must be regenerated after a viewer update.
// Bump for any viewer geometry-output or RTC-frame change without changing
// the public cache format; old meshes cannot be repaired on a cache hit.
// IFC4x3 alignments: sectioned solids with IfcAxis2PlacementLinear positions,
// gradient-curve elevation and dense arc/clothoid sampling changed the meshes of
// alignment-based models (bridges were cached ~55 m low with no superstructure).
// #7584: IFC4x3 sectioned solids place profile +X left of travel (asymmetric
// profiles such as pavement courses were mirrored), read gradient-curve
// stations as horizontal distance, and are wound outward.
// 7: #14116 (survey-scale wall winding, collapsed lofted loops), #14195 (advanced-face
// bounds, B-spline trims), #14198 (concave annotation fills), the colours of materials
// assigned only to a type in sharded loads (#14048) and the other geometry fixes released
// with them changed meshes that revision-6 entries still hold. The tile store for very
// large files checks this revision in its manifest.
// 8: the changes listed in #14534: openings, cuts, extrusions, curved faces and mesh cleanup.
// 9: the geometry changes that landed after #14534.
// 10: the geometry changes that landed after #14729, such as #14476 (the union of boxes a narrow gap apart).
// 11: the geometry and 2D symbol changes that landed after #15030, including #14478 (#14443),
// #15050 (#14579), #15114 (#14861), #15144, #15160 (#14808), #15070 (#14569), #15168 (#14982),
// and the geometry batch queued immediately ahead of this raise (#15097, #15154, #15156, #15190, #15149).
// 12: the geometry changes after #15223 for Deployment 12.
// 13: retire meshes from before the wall, sweep and opening fixes (#15102, #15731, #15791, #15828).
// 14: retire meshes and 2D symbols from before the geometry and per-project unit fixes (including #15961, #15839, #15963, #15985, #16032, #15967, #15969, #15918).
// 15: retire meshes and 2D symbols from before the post-rev-14 geometry fixes (including #16026).
// 16: retire meshes and 2D symbols from before the post-rev-15 geometry fixes.
// 17: retire stored georeferences of a later project that were read in the first project's units (#14634). The meshes are
// those of 16; snapshots, tile manifests and cached answers keep the georeference beside them, so it needs this number too.
// 18: retire meshes from before the geometry fixes that land after 20.1.0.
// 19: retire meshes from before the next batch of geometry fixes after revision 18.
// A change to the meshes that lands after the newest number here needs the next one.
export const GEOMETRY_OUTPUT_REVISION = 19;
