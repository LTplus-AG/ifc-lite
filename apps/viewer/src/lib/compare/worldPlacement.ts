/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The composed world transform of a product's `ObjectPlacement`, and a
 * fingerprint of it, for the entities the geometry pass produced nothing for.
 *
 * **Why this exists.** A meshed element carries its placement inside the WASM
 * geometry hash: the vertices it hashes are already world-positioned, so moving
 * the element moves the hash and Compare reports it. A product with no
 * representation has no such hash, so on a measured two-revision infrastructure
 * pair an entire `IfcSite` was re-georeferenced — translated 40 m and turned
 * 60 degrees, taking its whole subtree with it — and Compare reported nothing
 * at all. This closes that hole, and only that hole: it is applied exclusively
 * to the geometry-less population (`buildFingerprints.ts`), never to a meshed
 * entity whose real hash is strictly better evidence.
 *
 * **The subtlety that makes it dangerous, and how it is handled.** The rule is
 * COMPOSE, then compare — walk the whole `PlacementRelTo` chain and fingerprint
 * the product, never the local `RelativePlacement` on its own. In the file this
 * was measured on, the same re-georeferencing rewrote the placement
 * *expression* of three further `IfcSite`s that did not move a millimetre: the
 * translation simply migrated between a parent link and a child link. A local
 * comparison flags all three. Re-georeferencing is routine, so a tool that does
 * that cries wolf on every corrected model — strictly worse than the silence it
 * replaces. `worldPlacementFingerprint` is byte-identical for those three,
 * which is what `worldPlacement.test.ts` pins first and hardest.
 *
 * **Tolerance is expressed by quantisation**, because the consumer is a hash
 * channel and a hash cannot express "close enough". Coordinates are snapped to
 * {@link TRANSLATION_GRID} and basis entries to {@link BASIS_GRID} before
 * hashing, which absorbs re-export float jitter (many orders of magnitude
 * below) while leaving a real move (many orders above) plainly different — and
 * a translation is first rounded to {@link TRANSLATION_SIGNIFICANT_DIGITS},
 * because at a georeferenced easting the fixed grid alone would sit BELOW
 * double precision. The
 * honest limitation of any grid is its boundaries: two revisions whose true
 * value straddles one snap apart despite being closer than the grid. Nothing
 * here can remove that; the grids are chosen so far below the smallest edit a
 * coordinator would make that landing on a boundary requires jitter of exactly
 * the wrong magnitude.
 *
 * {@link composeWorldPlacement} returns native (per-file) units, but the
 * viewer's compare lets a user pair any two loaded models — including a base
 * and head exported with different length-unit presets, which is a routine
 * re-export change and not a same-pair guarantee. `worldPlacementFingerprint`
 * therefore scales each translation by the product's own length unit before
 * quantising, the same normalisation `describeChange.ts` / `geometrySummary.ts`
 * already apply when turning a displacement into the metres the panel shows —
 * so two fingerprints agree on a real-world-identical placement regardless of
 * which file's native unit produced the raw coordinate.
 *
 * **Relation to `packages/export/src/lod0-generator.ts`.** The LOD0 exporter
 * carries its own placement composer over the same EXPRESS derivation. They are
 * deliberately NOT shared: the viewer must not depend on `@ifc-lite/export`,
 * and the two sit on opposite failure policies — an exporter substitutes
 * best-effort defaults so it always produces geometry, where a comparison must
 * abstain rather than fabricate a frame two revisions might fabricate
 * differently. Both handle the `IfcAxis2Placement2D` form of
 * `RelativePlacement`.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { stableHash } from '@ifc-lite/diff';
import { walkPlacementChain } from '@ifc-lite/data';
import { entityLengthScale } from '../units/entity-owner-units.js';
import { asRef, attributesOf, axisPlacementMatrix, entityOf, multiply } from './worldPlacementAxis.js';

/**
 * A composed placement as a **row-major** 4x4, 16 numbers: the basis in the
 * upper-left 3x3 and the translation in the last column (indices 3, 7, 11).
 * Same layout and reading convention as `MeshData.localToWorld` — but NOT the
 * same frame or units: this matrix is in IFC's Z-up axes and the file's native
 * length unit, where `localToWorld` is WebGL Y-up metres.
 */
export type WorldPlacement = readonly number[];

/** Snap grid for translations, in the file's native length unit. */
const TRANSLATION_GRID = 1e-6;
/**
 * Significant decimal digits a translation keeps before the absolute snap.
 *
 * The absolute grid alone is below double precision for a georeferenced
 * coordinate: a millimetre-unit file on a national grid carries ~1e9, where
 * one ulp is ~1.2e-7 — half a 1e-6 cell — so re-associating the chain's
 * multiplications (exactly what re-georeferencing does) could re-bucket a
 * position that had not moved. Rounding to 12 significant digits caps the
 * resolution at ~5e-12 RELATIVE — ~3 orders above the double noise a short
 * chain of multiplies accumulates (~1e-15 relative), and at 1e9 exactly 0.01
 * native units, far below the smallest edit a coordinator makes.
 *
 * Deliberately NOT a magnitude-relative snap grid (`grid = |x| * eps`): that
 * makes `round(x / grid)` a CONSTANT `1/eps` wherever the relative term
 * dominates, erasing the translation from the fingerprint entirely — the
 * "still reports a real move at georeferenced magnitude" control pins the
 * difference.
 */
const TRANSLATION_SIGNIFICANT_DIGITS = 12;
/** Snap grid for basis (rotation) entries, which are direction cosines. */
const BASIS_GRID = 1e-9;

/**
 * The composed world transform of `localId`'s `ObjectPlacement`, walking the
 * whole `PlacementRelTo` chain to its root.
 *
 * `undefined` means "no world placement this comparison can speak about", and
 * is returned for a product with no `ObjectPlacement`, for a chain that reaches
 * an `IfcGridPlacement` or `IfcLinearPlacement` (positioned by grid
 * intersection / distance along an alignment, neither reconstructible here),
 * for a malformed axis placement (including an unreadable mandatory
 * `Location`), and for a cyclic chain. A caller must treat it as an
 * abstention, not as the identity transform.
 *
 * Abstention is one-sided by nature: a chain that composes in one revision and
 * abstains in the other reads downstream as a geometry change (`p:…` against
 * `undefined`), exactly as if the placement had been removed. That is accepted
 * — the placement genuinely was restructured into a form this comparison
 * cannot follow, and staying silent about it would be the old bug again.
 */
export function composeWorldPlacement(
  store: IfcDataStore,
  localId: number,
  cache?: PlacementComposeCache,
): WorldPlacement | undefined {
  // IfcProduct attribute 5 is ObjectPlacement.
  const placementId = asRef(attributesOf(store, localId)?.[5]);
  if (placementId === undefined) return undefined;
  return composeChain(store, placementId, cache) ?? undefined;
}

/**
 * A per-build memo of composed transforms, keyed by placement express id, with
 * `null` recording an abstention. Products of one model share their spatial
 * ancestry — every element under one `IfcBuildingStorey` walks the identical
 * parent chain — so without this the storey's chain is recomposed once per
 * descendant, and on the port-dominated MEP models `compareScope.ts` names
 * that is most of the placement pass. Owned by the CALLER and scoped to one
 * `buildEntityFingerprints` run, never module-lifetime: the overlay editor can
 * append entities between runs, and a build-scoped map cannot go stale.
 */
export type PlacementComposeCache = Map<number, WorldPlacement | null>;

/** Compose one placement's world transform, memoized per placement id.
 *  `null` is the CACHEABLE abstention — a property of the placement itself
 *  (an unreadable link, a non-`IfcLocalPlacement` ancestor, or a cycle).
 *
 *  The chain is walked by the shared `walkPlacementChain` (#7791, D27): a
 *  visited set and NO depth cap, so the answer is a pure function of the
 *  placement and never of which product warmed the memo first. The walk stops
 *  at the first memoized ancestor, and the links below it compose iteratively,
 *  top down. */
function composeChain(
  store: IfcDataStore,
  placementId: number,
  cache: PlacementComposeCache | undefined,
): WorldPlacement | null {
  const walked = walkPlacementChain(
    placementId,
    (id) => {
      const entity = entityOf(store, id);
      return entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(entity.attributes[0]) : undefined;
    },
    { stopAt: (id) => cache?.has(id) === true },
  );
  const stopped = walked.end === 'stopped';
  // A cycle has no world placement for any link on or leading into it.
  const links = stopped ? walked.ids.slice(0, -1) : walked.ids;
  let world: WorldPlacement | null | undefined = stopped ? cache!.get(walked.ids[walked.ids.length - 1]!) : undefined;
  if (walked.end === 'cycle') world = null;
  for (let i = links.length - 1; i >= 0; i--) {
    const id = links[i]!;
    if (world !== null) {
      // Compose ONLY what is positively an `IfcLocalPlacement`. The other
      // concrete placement kinds carry positions this walk cannot reconstruct —
      // `IfcGridPlacement` by grid intersection, `IfcLinearPlacement` (IFC4x3)
      // by distance along an alignment curve — and reading either's attributes
      // as [PlacementRelTo, RelativePlacement] would compose a wrong-but-
      // plausible transform: for the linear case, one that reads an element
      // moved along its alignment as stationary, on the very infrastructure
      // models this module was measured against. A whitelist also covers
      // whatever placement kind a future schema adds, unseen.
      const entity = entityOf(store, id);
      // IfcLocalPlacement: [0] = PlacementRelTo, [1] = RelativePlacement.
      const local =
        entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT'
          ? axisPlacementMatrix(store, asRef(entity.attributes[1]))
          : undefined;
      world = !local ? null : world === undefined ? local : multiply(world, local);
    }
    cache?.set(id, world ?? null);
  }
  return world ?? null;
}

/** Snap to a grid, normalising `-0` to `0` so two equal placements cannot
 *  differ by a sign bit alone. */
function snap(value: number, grid: number): number {
  const snapped = Math.round(value / grid);
  return snapped === 0 ? 0 : snapped;
}

/**
 * A stable fingerprint of `localId`'s composed world placement, or `undefined`
 * when {@link composeWorldPlacement} abstains.
 *
 * The `p:` prefix keeps this out of the value space of the WASM geometry hash,
 * whose string form is decimal digits: the two ride the same
 * `EntityFingerprint.geometryHash` field, and a placement fingerprint must
 * never be able to collide with a real mesh hash.
 */
export function worldPlacementFingerprint(
  store: IfcDataStore,
  localId: number,
  cache?: PlacementComposeCache,
): string | undefined {
  const world = composeWorldPlacement(store, localId, cache);
  if (!world) return undefined;
  // The viewer's compare can pair two models loaded with different length
  // units (a routine unit-preset change on re-export, or two models from
  // different tools) — see the module note above. Translations are scaled to
  // metres by the same `entityLengthScale` `geometrySummary.ts` applies
  // before quantising, so two fingerprints from the same real-world placement
  // agree regardless of which file's native unit produced the raw value.
  // Basis entries are direction cosines and are unit-independent.
  const unitScale = entityLengthScale(store, localId);
  const quantised: number[] = [];
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 4; column++) {
      const value = world[row * 4 + column]!;
      // Translations lose sub-significant digits first (georeferenced files,
      // see TRANSLATION_SIGNIFICANT_DIGITS); basis entries are direction
      // cosines, bounded by 1, so their absolute grid alone is already far
      // above double noise.
      quantised.push(
        column === 3
          ? snap(
              Number((value * unitScale).toPrecision(TRANSLATION_SIGNIFICANT_DIGITS)),
              TRANSLATION_GRID,
            )
          : snap(value, BASIS_GRID),
      );
    }
  }
  return `p:${stableHash(quantised.join(','))}`;
}
