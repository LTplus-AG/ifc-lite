/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Minimal deterministic op model for the merge-soundness contract
 * (packages/provenance/README.md Phase 2): "soundness property test, 1,000 randomized two-client op schedules,
 * zero unsound auto-merges").
 *
 * footprint.ts declares WHAT an op touches (`EditOp`: target node ids plus an
 * optional world-space region) but deliberately has no semantics -- nothing
 * in B1.4 could apply an op. This module supplies the missing half: a
 * concrete, deterministic model state plus four op kinds (entity add/remove,
 * attr-set, geometry-replace, per the task brief) whose application is a pure
 * function of (state, op). "Byte-identical under the deterministic kernel
 * model" is made literal by `canonicalStateBytes` (merge-model-dag.ts): a
 * canonical, order-insensitive serialization of the state, standing in for
 * the kernel's deterministic output bytes (the real kernel is deterministic
 * by the mesh-determinism manifest; this model inherits the property by
 * construction). Two replicas converge iff their canonical bytes are equal;
 * the Merkle commitment for certificates is `hashModelState`
 * (merge-model-dag.ts), the node-hash-v0 root hash of the state's DAG (same
 * leaf -> element -> storey relationship -> root layer shape as g1/g2 and
 * dag-engine.test.ts).
 *
 * Footprints reuse footprint.ts verbatim for ops whose targets exist in the
 * base DAG (remove/attr-set/geometry-replace); `entity-add` targets ids that
 * do not exist yet, so `computeMergeOpFootprint` (merge-model-footprint.ts)
 * builds its footprint directly from the op's own fresh node ids (two adds
 * conflict iff they claim the same ids or their regions collide -- exactly
 * the right semantics).
 *
 * ## Spatially coupled semantics (spatial-rule ablation)
 *
 * v0 of this model applied every op purely per-node: an op read and wrote one
 * node's payload and nothing else. That made node-disjoint ops commute
 * BY CONSTRUCTION -- no schedule could ever fail because of geometry -- which
 * the G2 red-team review (packages/provenance/test/merge-battery.test.ts §4)
 * showed empirically: in 1,000 schedules the spatial half of the conflict
 * predicate produced 35 false conflicts and ZERO true ones, because the op
 * model could not represent the hazard the rule exists for.
 *
 * This version gives the model one real spatial coupling, the smallest one
 * that is unambiguously real in IFC: **hosted openings**. An entity may carry
 * a {@link EntityState.hostId} naming the element it is cut into (an
 * `IfcOpeningElement` voiding an `IfcWall`, `IfcRelVoidsElement` in schema
 * terms). Three consequences, all of which can make an op FAIL or make two
 * node-disjoint ops diverge:
 *
 * 1. **Containment is enforced as an invariant.** An opening must stay inside
 *    its host's bounds. An op that would move/resize a host so that a hosted
 *    opening escapes it, or that would move an opening out of its host, is
 *    REJECTED ({@link SpatialRejectionError}). Rejection reads state the op
 *    does not write -- the host reads its openings' geometry, an opening reads
 *    its host's -- so whether an op applies at all can depend on an edit to a
 *    completely different node.
 * 2. **`geometry-replace` on a host re-cuts its openings.** The host's stored
 *    mesh becomes `proposed base geometry` + a deterministic record of the
 *    voids actually subtracted (each hosted opening's bounds clipped to the
 *    host's, appended to the mesh's vertex list -- see `stripVoidMarkers`
 *    (merge-model-hosting.ts)). The cut is therefore a function of BOTH the
 *    host's new geometry and the openings' geometry *at re-cut time*.
 * 3. **Cuts are lazy.** Moving, adding or removing an opening does NOT re-cut
 *    the host; the host's recorded cut goes stale until the host is next
 *    edited. So `move host` then `move opening` records
 *    `cut(host_new, opening_old)`, while `move opening` then `move host`
 *    records `cut(host_new, opening_new)`: two ops with disjoint
 *    `writtenNodes` that genuinely do not commute.
 *
 * The conflict predicate stays sound because a host and its openings always
 * overlap spatially by construction (an opening lies inside its host), so any
 * host-op/opening-op cross pair intersects and is refused a certificate. That
 * is the whole point: the SPATIAL half of the predicate is now the only thing
 * standing between the certificate and a real divergence.
 *
 * ### Both couplings are MODELLING CHOICES, and neither is IFC (G4 item 7)
 *
 * An earlier version of this docstring called lazy cuts "exactly as in every
 * BIM authoring kernel" and containment "an invariant, not a convention".
 * Neither survives contact with the schema or with this repository, and the
 * G4 red-team review (packages/provenance/test/merge-battery.test.ts section 2)
 * was right to say so. The claims are withdrawn:
 *
 * - **IFC does not impose containment.** `IfcRelVoidsElement` relates a
 *   `RelatingBuildingElement` to a `RelatedOpeningElement` with no constraint
 *   that the opening lie inside the host. Openings that overhang their host
 *   are ordinary practice, and this repository's own kernel is built for them:
 *   `rust/geometry/src/router/voids/mod.rs` imports `drop_faces_outside_host`
 *   and clips cutters to the host AABB precisely because a cutter routinely
 *   sticks out. A rule the production code works AROUND is not an invariant.
 * - **This codebase does not store cuts; it derives them.** The IFC file holds
 *   the host's UNCUT `Body`, plus `IfcRelVoidsElement`. At load time
 *   `rust/geometry/src/void_index.rs` builds host -> openings and
 *   `rust/geometry/src/router/voids/` subtracts, every time. There is no
 *   stored cut to go stale, so the divergence in point 3 has no counterpart in
 *   the shipping pipeline.
 *
 * The couplings are kept as the DEFAULT of this model, because a model in
 * which nothing couples is the v0 model the G2 review already refuted -- but
 * they are now switchable ({@link MergeSemantics}), and the sensitivity of the
 * B4.2 headline to switching them is measured and published rather than
 * argued. See `runDerivedCutSensitivity` (merge-battery-sensitivity.ts).
 *
 * Wire format: nothing here changes node-hash-v0 serialization. Hosting lives
 * in the model state and in `canonicalStateBytes`; the cut is recorded
 * inside the existing `GeometryMeshPayload` vertex arrays, so the frozen
 * `geometry-mesh` encoding hashes it unchanged (a different cut is a
 * different mesh, which is correct). A v1 spec would model hosting as its own
 * `IfcRelVoidsElement` `relationship` node; that is a spec question, not a
 * change this module is allowed to make.
 */

import type { GeometryMeshPayload, PropertySetPayload, PropertyValue } from './node-hash.js';
import type { Aabb } from './footprint.js';
import {
  OpApplicationError, SpatialRejectionError, assertInsideHost, assertOpeningsContained,
  deriveAllCuts, findMeshOwner, hostedOpenings, recutHost,
} from './merge-model-hosting.js';

export { OpApplicationError, SpatialRejectionError };
export { HOST_CONTAINMENT_TOLERANCE_M, stripVoidMarkers } from './merge-model-hosting.js';
export { computeMergeOpFootprint } from './merge-model-footprint.js';
export { buildStateDag, canonicalStateBytes, hashModelState, MERGE_MODEL_ROOT_NODE_ID } from './merge-model-dag.js';

/* ------------------------------------------------------------------ */
/* Semantics knobs (G4 item 7: the sensitivity of the B4.2 headline)     */
/* ------------------------------------------------------------------ */

/**
 * How a host's void cut is maintained.
 *
 * - `'lazy'` -- the B4.2 default. The cut is STORED in the host's mesh and is
 *   only refreshed when the host itself is edited, so an opening edit leaves
 *   it stale. This is what makes a host edit and an opening edit fail to
 *   commute.
 * - `'derived'` -- the cut is a pure function of the current state: after
 *   every op, every host's mesh is re-materialized as `uncut geometry +
 *   markers(its openings, as they are now)`. This is how IFC works (the file
 *   stores the uncut `Body` plus `IfcRelVoidsElement`) and how this repository
 *   works (`rust/geometry/src/void_index.rs` -> `router/voids/`, at load time,
 *   every load).
 *
 * `'derived'` also subsumes EAGER re-cutting (re-cut the host on every op that
 * touches it or one of its openings): both make the cut a function of the
 * current logical state alone, so both are order-independent, and in this
 * model they produce identical bytes. One mode covers the reviewers' "make the
 * cut eager or derived" because there is nothing to distinguish.
 */
export type CutSemantics = 'lazy' | 'derived';

/**
 * Whether the host-containment invariant is enforced.
 *
 * - `'enforced'` -- the B4.2 default: an op that would let an opening escape
 *   its host is rejected.
 * - `'off'` -- openings may overhang their hosts, which is what
 *   `IfcRelVoidsElement` actually permits and what production kernels
 *   (including this one) handle by clipping the cutter rather than refusing
 *   the edit.
 */
export type ContainmentSemantics = 'enforced' | 'off';

/** The two switchable modelling choices behind the B4.2 numbers. */
export interface MergeSemantics {
  cuts: CutSemantics;
  containment: ContainmentSemantics;
}

/** The B4.2 semantics: everything the bet's published numbers were measured
 *  under. Changing this changes the headline, so it does not change. */
export const DEFAULT_MERGE_SEMANTICS: MergeSemantics = Object.freeze({
  cuts: 'lazy',
  containment: 'enforced',
});

/* ------------------------------------------------------------------ */
/* Model state                                                          */
/* ------------------------------------------------------------------ */

export interface EntityState {
  /** Stable cross-revision identity (IFC GlobalId-like). */
  key: string;
  ifcType: string;
  /** Must be one of the model's `storeyIds`. */
  storeyId: string;
  /**
   * Hosted openings only: the ELEMENT node id of the host this entity is cut
   * into (`IfcRelVoidsElement`). Undefined for ordinary entities. A hosted
   * entity must stay inside its host's bounds -- see the module docstring's
   * "spatially coupled semantics". Hosts are never themselves hosted (no
   * nesting in v0).
   */
  hostId?: string;
  /** pset node id -> payload. */
  psets: Map<string, PropertySetPayload>;
  /** mesh node id -> payload. */
  meshes: Map<string, GeometryMeshPayload>;
}

export interface ModelState {
  /** Fixed storey vocabulary. Ops never add/remove storeys in this model
   *  (spatial-structure edits are outside the v0 op vocabulary, matching
   *  footprint.ts's own container-kind caveat). */
  storeyIds: readonly string[];
  /** entity (element) node id -> entity state. */
  entities: Map<string, EntityState>;
}

/** Everything needed to materialize a new entity -- the payload of an
 *  `entity-add` op. Node ids must be globally fresh (not present in the
 *  state the op is applied to). */
export interface EntityInit {
  entityNodeId: string;
  key: string;
  ifcType: string;
  storeyId: string;
  /** Add the new entity as an opening hosted in this existing element (see
   *  {@link EntityState.hostId}). The host must exist, must not itself be
   *  hosted, and the new entity's bounds must lie inside the host's -- an
   *  add that violates any of those is rejected. */
  hostId?: string;
  psets: readonly { psetNodeId: string; payload: PropertySetPayload }[];
  meshes: readonly { meshNodeId: string; payload: GeometryMeshPayload }[];
}

/* ------------------------------------------------------------------ */
/* Ops                                                                  */
/* ------------------------------------------------------------------ */

export type MergeOp =
  | { opId: string; type: 'entity-add'; entity: EntityInit; region?: Aabb }
  | { opId: string; type: 'entity-remove'; entityNodeId: string; region?: Aabb }
  | { opId: string; type: 'attr-set'; psetNodeId: string; property: string; value: PropertyValue }
  | { opId: string; type: 'geometry-replace'; meshNodeId: string; payload: GeometryMeshPayload; region?: Aabb };

function findPsetOwner(state: ModelState, psetNodeId: string): [string, EntityState] | undefined {
  for (const [id, entity] of state.entities) {
    if (entity.psets.has(psetNodeId)) return [id, entity];
  }
  return undefined;
}

function cloneEntity(entity: EntityState): EntityState {
  const clone: EntityState = {
    key: entity.key,
    ifcType: entity.ifcType,
    storeyId: entity.storeyId,
    psets: new Map(entity.psets),
    meshes: new Map(entity.meshes),
  };
  if (entity.hostId !== undefined) clone.hostId = entity.hostId;
  return clone;
}

/** Shallow-clone the state (payloads are treated as immutable values -- every
 *  mutation below installs a NEW payload object, never edits one in place). */
export function cloneState(state: ModelState): ModelState {
  const entities = new Map<string, EntityState>();
  for (const [id, entity] of state.entities) entities.set(id, cloneEntity(entity));
  return { storeyIds: [...state.storeyIds], entities };
}

/**
 * Apply one op, returning a NEW state (the input is never mutated). Throws
 * {@link OpApplicationError} when the op does not apply.
 *
 * `semantics` selects the two switchable modelling choices
 * ({@link MergeSemantics}); it defaults to {@link DEFAULT_MERGE_SEMANTICS},
 * which is what every published B4.2 number was measured under. Anything other
 * than the default is a SENSITIVITY VARIANT, not a change of behaviour.
 */
export function applyOp(
  state: ModelState,
  op: MergeOp,
  semantics: MergeSemantics = DEFAULT_MERGE_SEMANTICS,
): ModelState {
  const next = cloneState(state);
  const enforceContainment = semantics.containment === 'enforced';
  const deriveCuts = semantics.cuts === 'derived';
  switch (op.type) {
    case 'entity-add': {
      const init = op.entity;
      if (next.entities.has(init.entityNodeId)) {
        throw new OpApplicationError(op.opId, `entity-add target "${init.entityNodeId}" already exists`);
      }
      if (!next.storeyIds.includes(init.storeyId)) {
        throw new OpApplicationError(op.opId, `entity-add storey "${init.storeyId}" is not in the model`);
      }
      const entity: EntityState = {
        key: init.key,
        ifcType: init.ifcType,
        storeyId: init.storeyId,
        psets: new Map(init.psets.map((p) => [p.psetNodeId, p.payload])),
        meshes: new Map(init.meshes.map((m) => [m.meshNodeId, m.payload])),
      };
      if (init.hostId !== undefined) {
        const host = next.entities.get(init.hostId);
        if (!host) {
          throw new SpatialRejectionError(op.opId, `entity-add host "${init.hostId}" does not exist`);
        }
        if (host.hostId !== undefined) {
          throw new OpApplicationError(op.opId, `entity-add host "${init.hostId}" is itself hosted (no nesting in v0)`);
        }
        entity.hostId = init.hostId;
      }
      next.entities.set(init.entityNodeId, entity);
      // Containment is checked AFTER insertion so the opening sees the state
      // it will actually live in. Under LAZY cuts, adding an opening
      // deliberately does NOT re-cut the host (module docstring, point 3);
      // under DERIVED cuts it does, because the cut is a function of the
      // state and the state just changed.
      if (enforceContainment) assertInsideHost(next, op.opId, init.entityNodeId, entity);
      if (deriveCuts) deriveAllCuts(next);
      return next;
    }
    case 'entity-remove': {
      const target = next.entities.get(op.entityNodeId);
      if (!target) {
        throw new OpApplicationError(op.opId, `entity-remove target "${op.entityNodeId}" does not exist`);
      }
      next.entities.delete(op.entityNodeId);
      // Removing a host takes its openings with it -- an opening cannot
      // outlive the element it voids. Declared in the footprint (see
      // computeMergeOpFootprint), so this cascade is never a hidden write.
      for (const [openingId] of hostedOpenings(next, op.entityNodeId)) {
        next.entities.delete(openingId);
      }
      // Removing an OPENING leaves a stale cut in its host under lazy
      // semantics; under derived semantics the host loses that void here.
      if (deriveCuts) deriveAllCuts(next);
      return next;
    }
    case 'attr-set': {
      const owner = findPsetOwner(next, op.psetNodeId);
      if (!owner) {
        throw new OpApplicationError(op.opId, `attr-set target pset "${op.psetNodeId}" does not exist`);
      }
      const [, entity] = owner;
      const old = entity.psets.get(op.psetNodeId) as PropertySetPayload;
      const properties = old.properties.filter((p) => p.name.normalize('NFC') !== op.property.normalize('NFC'));
      properties.push({ name: op.property.normalize('NFC'), value: op.value });
      entity.psets.set(op.psetNodeId, { name: old.name, properties });
      return next;
    }
    case 'geometry-replace': {
      const owner = findMeshOwner(next, op.meshNodeId);
      if (!owner) {
        throw new OpApplicationError(op.opId, `geometry-replace target mesh "${op.meshNodeId}" does not exist`);
      }
      const [ownerId, entity] = owner;
      entity.meshes.set(op.meshNodeId, op.payload);
      // Moving/resizing a hosted opening: it must still fit its host.
      if (enforceContainment) assertInsideHost(next, op.opId, ownerId, entity);
      // Moving/resizing a HOST: every opening it carries must still fit, and
      // the host is re-cut against the openings AS THEY ARE NOW. Both halves
      // read nodes this op does not write -- the coupling B4.2 exists to make
      // measurable.
      const openings = hostedOpenings(next, ownerId);
      if (openings.length > 0) {
        if (enforceContainment) assertOpeningsContained(op.opId, ownerId, entity, openings);
        if (!deriveCuts) recutHost(entity, openings);
      }
      if (deriveCuts) deriveAllCuts(next);
      return next;
    }
    default: {
      const exhaustive: never = op;
      throw new Error(`@ifc-lite/provenance: unknown op type: ${JSON.stringify(exhaustive)}`);
    }
  }
}

/** Apply a client's op set in order. */
export function applyOps(
  state: ModelState,
  ops: readonly MergeOp[],
  semantics: MergeSemantics = DEFAULT_MERGE_SEMANTICS,
): ModelState {
  let current = state;
  for (const op of ops) current = applyOp(current, op, semantics);
  return current;
}
