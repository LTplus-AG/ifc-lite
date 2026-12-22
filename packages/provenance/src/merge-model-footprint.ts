/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ProvenanceDag } from './dag-engine.js';
import type { GeometryMeshPayload } from './node-hash.js';
import type { MergeOp, ModelState } from './merge-model.js';
import { baseAabbOfEntity, findMeshOwner, hostedOpenings } from './merge-model-hosting.js';
import {
  aabbFromMesh,
  computeFootprint,
  unionAabb,
  type Aabb,
  type EditOp,
  type Footprint,
} from './footprint.js';

/* ------------------------------------------------------------------ */
/* Footprints                                                            */
/* ------------------------------------------------------------------ */

function regionOfMeshes(meshes: Iterable<GeometryMeshPayload>): Aabb | undefined {
  // No silent catch here: a mesh aabbFromMesh cannot box (e.g. zero
  // vertices) is a malformed input to THIS op model -- every mesh the
  // merge model authors carries geometry -- and swallowing the throw
  // would silently shrink an op's spatial footprint, weakening the very
  // conflict predicate the certificates rely on.
  const boxes: Aabb[] = [];
  for (const mesh of meshes) {
    boxes.push(aabbFromMesh(mesh));
  }
  return boxes.length > 0 ? unionAabb(boxes) : undefined;
}

/** Union `own` with the (uncut) bounds of `hostId`'s host, when the op's
 *  subject is a hosted opening -- the read set that the containment rule and
 *  the lazy re-cut make load-bearing (see {@link computeMergeOpFootprint}). */
function withHostRegion(state: ModelState, hostId: string | undefined, own: Aabb | undefined): Aabb | undefined {
  if (hostId === undefined) return own;
  const host = state.entities.get(hostId);
  if (!host) return own;
  const hostBox = baseAabbOfEntity(host);
  if (!hostBox) return own;
  return own ? unionAabb([own, hostBox]) : hostBox;
}

/**
 * Footprint of a {@link MergeOp} against a base state and its structure DAG
 * (`dag` must be `buildStateDag(state)` -- hashes not required).
 *
 * - `attr-set` / `geometry-replace` / `entity-remove` targets exist in the
 *   base DAG, so this delegates to footprint.ts's `computeFootprint`
 *   unchanged (the crux ancestor rule included). `geometry-replace` derives
 *   its region as OLD union NEW mesh bounds (the op touches both where the
 *   geometry was and where it goes); `entity-remove` uses the entity's mesh
 *   bounds.
 * - `entity-add` targets fresh ids the base DAG has never seen, so the
 *   footprint is built directly: writtenNodes = the op's own new node ids
 *   (entity + psets + meshes), region = union of the new meshes' bounds.
 *   Sound by construction: another op can only interact with the add by
 *   claiming one of those very ids (structural intersection) or by touching
 *   space the new geometry occupies (spatial intersection).
 *
 * Hosting (B4.2) adds three rules, which together keep the predicate SOUND
 * under the coupled semantics:
 *
 * - `entity-add` of a hosted opening unions its HOST's current bounds into
 *   its region. Every other opening op is covered without widening, because
 *   the containment invariant puts the opening's CURRENT bounds inside its
 *   host, and every opening op's region already contains those (a move is
 *   old-union-new; a remove is the entity's own bounds) -- so it necessarily
 *   intersects any host op's region, which (by the next rule) always covers
 *   the host's whole box. An `entity-add` has no "old" bounds to lean on: its
 *   geometry is inside the host only if the add is valid, and an add that is
 *   invalid against the base is exactly the case where a missed conflict would
 *   be unsound. The host's box closes that hole and nothing else needs it.
 * - `geometry-replace` on a mesh whose owner HOSTS OPENINGS declares all of
 *   the owner's mesh ids, and unions the owner's whole (uncut) bounds into its
 *   region. Both are needed because `recutHost` (merge-model-hosting.ts)
 *   rewrites every mesh of the host, with markers derived from every opening
 *   the host carries: the op's writes are not confined to the named mesh, and
 *   neither is the state it reads. The mesh-id half is subsumed by the ancestor
 *   closure (all of an element's meshes share that element node, so two ops on
 *   sibling meshes conflict structurally either way) and is declared for
 *   honesty; the REGION half is load-bearing. Without it, a host with two
 *   spatially separated meshes admits a genuine unsound auto-merge:
 *   `geometry-replace` on the far mesh looks disjoint from an op on an opening
 *   sitting next to the near one, yet the two orders record different cuts.
 *   (Not reachable from the merge battery, whose base and client-added entities
 *   carry one mesh each -- so this rule leaves every published B4.2 number
 *   unchanged -- but reachable from the model's own API, which is what
 *   soundness has to be stated over.)
 * - `entity-remove` of a HOST declares its hosted openings' element ids as
 *   additional targets, because applying it deletes them (the cascade in
 *   `applyOp` (merge-model.ts)). A write is never left undeclared.
 *
 * ### Scope of the soundness argument: `cuts: 'lazy'` + `containment: 'enforced'`
 *
 * TWO independent preconditions, and each fails for its own reason. Both are
 * stated because the sensitivity grid deliberately runs outside them, and a
 * cell of that grid must never be read as a soundness measurement of the
 * shipping predicate.
 *
 * FIRST, `cuts: 'lazy'`. Under `cuts: 'derived'` `applyOp` (merge-model.ts)
 * calls `deriveAllCuts` (merge-model-hosting.ts) after `entity-add`,
 * `entity-remove` and `geometry-replace`, and that walks EVERY host in the
 * state and rewrites its meshes. So an `entity-add` -- whose footprint declares
 * only the fresh ids the op mints -- writes host mesh nodes it never names, and
 * two adds against different hosts can be judged structurally disjoint while
 * both rewrite geometry. The write set and the declared set part company for
 * the whole state, not for one host, which is why this is a precondition rather
 * than a rule that could be patched the way the `geometry-replace` region was:
 * making `derived` sound would mean every op declaring every host, i.e.
 * abandoning the footprint predicate. `lazy` has no such call, so a write is
 * never left undeclared under the shipping semantics. The grid's `derived`
 * cells score 3 unsound auto-merges (matched) against 0 for the lazy baseline,
 * which is this precondition being visible in the data rather than a defect in
 * the bet.
 *
 * SECOND, `containment: 'enforced'`.
 * The argument above leans on the containment invariant in one specific place:
 * "the opening's CURRENT bounds are inside its host", which is what makes an
 * opening op's region necessarily meet a host op's region. That is true under
 * `DEFAULT_MERGE_SEMANTICS` (merge-model.ts) because `applyOp` rejects every
 * op that would break it. It is NOT true under `containment: 'off'`, where an
 * opening may overhang or sit entirely outside its host: the host op's region
 * (host bounds) and the opening op's region (the opening's own bounds) can
 * then be disjoint while a host re-cut still reads the opening's geometry, so
 * the predicate under-approximates and can clear a pair that does not commute.
 * Making it sound there would mean widening every hosted-opening op's region by
 * its host's bounds as well (the mirror of the `entity-add` rule), which is a
 * different model and is deliberately not what the B4.2 numbers were measured
 * under.
 *
 * So: the footprint rules here are claimed sound for `cuts: 'lazy'` +
 * `containment: 'enforced'`, and for nothing else. Every OTHER cell of
 * `runDerivedCutSensitivity`'s grid -- `derived` by the first precondition,
 * `containment: 'off'` by the second -- is a measurement of the OP MODEL under
 * a predicate that is not sound for it, and must not be read as a soundness
 * measurement of the shipping predicate -- the committed data says as much
 * (`lazyNoContainment` scores 9 unsound auto-merges with the spatial rule
 * ablated, 13 when the schedules are regenerated, against 0 for the enforced
 * baseline).
 */
export function computeMergeOpFootprint(dag: ProvenanceDag, state: ModelState, op: MergeOp): Footprint {
  switch (op.type) {
    case 'entity-add': {
      const writtenNodes = new Set<string>([op.entity.entityNodeId]);
      for (const p of op.entity.psets) writtenNodes.add(p.psetNodeId);
      for (const m of op.entity.meshes) writtenNodes.add(m.meshNodeId);
      const own = regionOfMeshes(op.entity.meshes.map((m) => m.payload));
      // A caller-supplied region AUGMENTS the host-aware one, it does not
      // replace it. `op.region ?? withHostRegion(...)` let an override bypass
      // the host bounds entirely, and those bounds are not a hint: the rule
      // above requires them because an `entity-add` has no "old" geometry to
      // lean on, so its region is the only thing that can meet a concurrent
      // host op. With a disjoint override, a valid opening add and a host move
      // that invalidates it are reported non-conflicting -- an unsound
      // auto-merge reachable purely by passing a region, i.e. through the
      // model's own API, which is where soundness has to hold. Same defect
      // shape as the multi-mesh region gap fixed above, and the same fix:
      // union, never substitute.
      const hostAware = withHostRegion(state, op.entity.hostId, own);
      const region =
        op.region === undefined
          ? hostAware
          : hostAware === undefined
            ? op.region
            : unionAabb([op.region, hostAware]);
      return { opId: op.opId, writtenNodes, region: region ?? null };
    }
    case 'entity-remove': {
      const entity = state.entities.get(op.entityNodeId);
      if (!entity) {
        throw new Error(`@ifc-lite/provenance: computeMergeOpFootprint: unknown entity "${op.entityNodeId}"`);
      }
      const openings = hostedOpenings(state, op.entityNodeId);
      const boxes: Aabb[] = [];
      const own = regionOfMeshes(entity.meshes.values());
      if (own) boxes.push(own);
      for (const [, opening] of openings) {
        const box = regionOfMeshes(opening.meshes.values());
        if (box) boxes.push(box);
      }
      // `op.region` AUGMENTS the computed (own + hosted-openings) region, it
      // does not replace it -- same rule as `entity-add` above ("union,
      // never substitute"): the computed region is what makes this op's
      // footprint necessarily meet a concurrent op on one of the removed
      // entity's hosted openings or on the host itself; a disjoint override
      // would silently drop that coverage.
      const computed = boxes.length > 0 ? unionAabb(boxes) : undefined;
      const region =
        op.region === undefined ? computed : computed === undefined ? op.region : unionAabb([op.region, computed]);
      const editOp: EditOp = {
        opId: op.opId,
        kind: 'geometry-edit',
        targetNodeIds: [op.entityNodeId, ...openings.map(([id]) => id)],
        region,
      };
      return computeFootprint(dag, editOp);
    }
    case 'attr-set': {
      const editOp: EditOp = { opId: op.opId, kind: 'property-edit', targetNodeIds: [op.psetNodeId] };
      return computeFootprint(dag, editOp);
    }
    case 'geometry-replace': {
      const owner = findMeshOwner(state, op.meshNodeId);
      if (!owner) {
        throw new Error(`@ifc-lite/provenance: computeMergeOpFootprint: unknown mesh "${op.meshNodeId}"`);
      }
      const [ownerId, ownerEntity] = owner;
      // A geometry-replace on a HOST is not a single-mesh write: applyOp calls
      // recutHost, which rewrites EVERY one of the host's meshes (each gets the
      // void markers for every opening the host carries). Both halves of the
      // footprint have to say so.
      const openings = hostedOpenings(state, ownerId);
      const targetNodeIds = openings.length > 0 ? [...ownerEntity.meshes.keys()] : [op.meshNodeId];
      const boxes: Aabb[] = [
        aabbFromMesh(ownerEntity.meshes.get(op.meshNodeId) as GeometryMeshPayload),
        aabbFromMesh(op.payload),
      ];
      // ...and the bytes it writes are a function of EVERY opening in the
      // host, which can sit anywhere inside the host's bounds -- not just
      // inside the named mesh's. On a single-mesh host the two coincide (the
      // named mesh IS the host), which is why this was invisible; on a host
      // whose meshes are spatially separated, omitting the host box lets an
      // op on a far-away opening look disjoint from the re-cut it changes.
      if (openings.length > 0) {
        const hostBox = baseAabbOfEntity(ownerEntity);
        if (hostBox) boxes.push(hostBox);
      }
      const computed = unionAabb(boxes);
      // `op.region` AUGMENTS the computed region, it does not replace it --
      // same "union, never substitute" rule as `entity-add`/`entity-remove`
      // above. A caller-supplied region is a hint the footprint may widen
      // with, never a narrower box it may shrink to: substituting it let a
      // disjoint override hide the exact host/opening coupling this function
      // exists to declare (the B4.2 headline non-commuting pair).
      const region = op.region === undefined ? computed : unionAabb([op.region, computed]);
      const editOp: EditOp = { opId: op.opId, kind: 'geometry-edit', targetNodeIds, region };
      return computeFootprint(dag, editOp);
    }
    default: {
      const exhaustive: never = op;
      throw new Error(`@ifc-lite/provenance: unknown op type: ${JSON.stringify(exhaustive)}`);
    }
  }
}
