/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The GlobalId half of the `dropEmptyContainers` planner's claim pass (#5937).
 *
 * The planner has to know, before anything is written, which aggregation edges
 * the emit pass's one-parent claim pass (#5471, #5725) will withhold. That
 * pass resolves ids through GlobalId reconciliation (`planModel`): a later
 * model's entity that repeats a GlobalId an earlier model WROTE is unified
 * onto it. The planner used to resolve through spatial unification only, so an
 * edge withheld because its child unified by GlobalId still counted, and its
 * container was written empty.
 *
 * {@link PlannerGuids} replays that reconciliation from what the planner can
 * know up front. It must never unify two entities the emit pass keeps apart:
 * then the planner would withhold an edge the emit pass writes, and could drop
 * the parent of a full container (the WR41 invariant). So wherever the emit
 * pass's verdict depends on something the planner cannot see, the GlobalId is
 * marked UNKNOWN and nothing resolves through it afterwards. Missing a
 * unification only keeps a container, which is #3643's behaviour before #5725.
 * UNKNOWN covers:
 * - a model exported across schemas: conversion may replace an entity with an
 *   IFCPROXY that carries a fresh GlobalId, so the source one is not recorded;
 * - a relationship: the claim pass itself may withhold it;
 * - a GlobalId first introduced by a model that repeats it on multiple
 *   included records (matching Rust's `empty_guids.rs`, #12719);
 * - an entity whose own GlobalId was already UNKNOWN.
 * The first copy a model writes keeps its GlobalId. Later copies are re-stamped.
 * A repeat unifies onto the first recorded copy whose content matches; one
 * whose content matches none is kept apart and re-stamped by the emit pass,
 * which then remembers that copy too. Both decide through the same
 * `matchCopy` (#12648). The planner records such a copy only when it knows the
 * emit pass made it. A set a repeating type names may be withheld with it
 * (`merged-type-sets.ts`), so its GlobalId is UNKNOWN too, and no copy of it
 * is recorded.
 *
 * Containers are the one thing written or not by the plan being made. A
 * container unifies here only onto a container (and anything else only onto
 * anything else), and only where `canonicalContainers` in
 * `merged-empty-containers.ts` puts both on one node, so a container this pass
 * treats as written but the plan drops takes every copy it was unified with
 * along: the edges to them are withheld by the drop either way.
 */

import { deterministicGlobalId } from '@ifc-lite/parser';
import { isTypeObject } from './merged-content-key.js';
import { adoptRecordShape, matchCopy, recordOrigin, textOf, type ModelOrigin, type RecordOrigin } from './merged-content-guids.js';
import { isProduct } from './merged-content-shape.js';
import { canUnifyByGlobalId, isSharedContainerType, reservedGuids } from './merged-guid.js';
import type { GuidShapeSource } from './merged-shared-shape.js';
import { typeSetIds } from './merged-type-sets.js';

/** Where the emit pass will have recorded a GlobalId, or `null` when that is not knowable up front. */
type GuidRecord = ({ finalId: number; scale: number; container: boolean } & GuidShapeSource & RecordOrigin) | null;
type KnownRecord = Exclude<GuidRecord, null>;

/** One model as {@link PlannerGuids.plan} sees it, in merge order. */
export interface PlannerGuidModel {
  /** Rooted entities in source order: local id → GlobalId (`planModel`'s `localGuids`, `readLocalGuids`). */
  guids: ReadonlyMap<number, string>;
  /** Uppercase STEP type of a local id. */
  typeOf: (localId: number) => string;
  /** The model's source, as `planModel` records it. */
  origin: ModelOrigin;
  /** The model's stable id, used as the minting salt (matching `renderEntity`). */
  modelId: string;
  isFirst: boolean;
  compatible: boolean;
  offset: number;
  /** Unit scale the model's entities are recorded with (`ModelMode.effectiveScale`). */
  effectiveScale: number;
  /** Metres per raw length value as written (`lengthFactor * effectiveScale`). */
  metres?: number;
  /** Written with its source GlobalId unchanged: false when exported across schemas. */
  keepsGuids: boolean;
  canUnify: (type: string) => boolean;
  /** Left out before GlobalId reconciliation: the unified IfcProject, a spatially unified container. */
  unifiedEarlier: (localId: number) => boolean;
  /** A container whose GlobalId does not say which of the first model's is meant (`unifySpatialEntities`). */
  hasUnclearGuid?: (localId: number) => boolean;
  /** In the output at all (visibility closure). */
  isIncluded: (localId: number) => boolean;
  /** Shape-adoption check matching `SharedProductShapes` so the planner sees adopted shapes (#13132). */
  adopt?: (localId: number, prior: { finalId: number } & GuidShapeSource) => { placement: boolean } | null;
}

/** The emit pass's GlobalId records, replayed conservatively across one merge. */
export class PlannerGuids {
  private readonly records = new Map<string, GuidRecord>();
  /** Copies the emit pass re-stamps from a GlobalId because their content differs (#12648), in write order. */
  private readonly copies = new Map<string, KnownRecord[]>();
  /** GlobalIds emitted so far (mirrors `guidToFinalId` keys for deterministic mint collision replay). */
  private readonly emitted = new Map<string, true>();
  /** GlobalIds in `emitted` whose owning entity may be omitted by the emit pass (rels, containers, type sets). */
  private readonly uncertainEmitted = new Set<string>();
  private hasCrossSchema = false;

  constructor(
    private readonly isPrimaryUnit: (scale: number) => boolean,
    private readonly isContainer: (typeUpper: string) => boolean,
  ) {}

  /**
   * `planModel`'s GlobalId step for one model, then the records its writes
   * leave. Returns local id → final id for the entities the emit pass is sure
   * to unify by GlobalId. Call once per model, in merge order.
   */
  plan(model: PlannerGuidModel): Map<number, number> {
    const unified = new Map<number, number>();
    const settled = new Set<number>();
    const copies: [string, KnownRecord][] = [];
    const copyById = new Map<number, KnownRecord>();
    const typeSets = this.typeSets(model);
    const uncertainGuids = new Set<string>();
    const seenLocal = new Set<string>();
    for (const [id, guid] of model.guids) {
      if (model.unifiedEarlier(id) || !model.isIncluded(id)) continue;
      const type = model.typeOf(id);
      if (!canUnifyByGlobalId(type) || typeSets.has(id) || this.isContainer(type)) uncertainGuids.add(guid);
      const firstLocal = !seenLocal.has(guid);
      seenLocal.add(guid);
      if (!this.records.has(guid)) continue;
      // An earlier record exists: the emit pass unifies or re-stamps, and never records this GlobalId again.
      settled.add(id);
      const prior = this.records.get(guid)!;
      if (model.isFirst || !model.compatible || prior === null || !model.canUnify(type)) continue;
      const later = recordOrigin(model.origin, id);
      const onto = model.hasUnclearGuid?.(id) ? 'apart' : matchCopy([prior, ...this.copies.get(guid) ?? []], type, later, copy => this.isPrimaryUnit(copy.scale));
      // `isContainer` is the droppable set the plan decides on; `matchCopy` lets IfcProject and every spatial element unify without a content check.
      if (onto !== undefined && onto !== 'apart' && firstLocal && onto.container === this.isContainer(type)) {
        if (!isSharedContainerType(type)) {
          const adoption = model.adopt !== undefined ? model.adopt(id, onto) : (isProduct(type) ? { placement: true } : null);
          if (adoption !== null) adoptRecordShape(onto, later, adoption.placement);
        }
        unified.set(id, onto.finalId);
      } else if (onto === 'apart' && !typeSets.has(id) && model.isIncluded(id) && model.keepsGuids
        && canUnifyByGlobalId(type)) {
        const copy: KnownRecord = {
          finalId: id + model.offset, scale: model.effectiveScale, container: this.isContainer(type),
          modelId: model.modelId, localId: id, metres: model.metres, ...later,
        };
        copies.push([guid, copy]);
        copyById.set(id, copy);
      }
    }
    const mintedRecords: [string, KnownRecord][] = [];
    // Replay deterministic GlobalId minting in source order, as both emit loops run (`inSourceOrder`, #12719).
    const writes = (id: number) => !model.unifiedEarlier(id) && model.isIncluded(id) && !unified.has(id);
    const introduced = reservedGuids(model.guids, writes, model.typeOf, this.emitted);
    for (const [id, guid] of model.guids) {
      if (!writes(id)) continue;
      const type = model.typeOf(id);
      const uncertainEntity = !canUnifyByGlobalId(type) || typeSets.has(id) || this.isContainer(type);
      if (!this.emitted.has(guid)) {
        this.emitted.set(guid, true);
        if (uncertainEntity) this.uncertainEmitted.add(guid);
        continue;
      }
      let emittedGuid = deterministicGlobalId(`${guid}#${model.modelId}`);
      let n = 0;
      let skippedUncertain = false;
      while (this.emitted.has(emittedGuid) || introduced.has(emittedGuid)) {
        // `writes` cannot see every record the emit pass withholds, so a skip only a GlobalId not yet written causes is uncertain.
        if (this.uncertainEmitted.has(emittedGuid) || uncertainGuids.has(emittedGuid) || (introduced.has(emittedGuid) && !this.emitted.has(emittedGuid))) skippedUncertain = true;
        emittedGuid = deterministicGlobalId(`${guid}#${model.modelId}#${n++}`);
      }
      const mintUncertain = uncertainEntity || this.uncertainEmitted.has(guid) || uncertainGuids.has(guid) || skippedUncertain;
      const copy = copyById.get(id);
      if (copy !== undefined && !this.hasCrossSchema && model.keepsGuids && !mintUncertain && !this.records.has(emittedGuid)) {
        mintedRecords.push([emittedGuid, copy]);
      }
      this.emitted.set(emittedGuid, true);
      if (mintUncertain) this.uncertainEmitted.add(emittedGuid);
    }
    if (!model.keepsGuids) this.hasCrossSchema = true;
    for (const [guid, copy] of copies) this.copies.set(guid, [...this.copies.get(guid) ?? [], copy]);
    const written = new Map<string, GuidRecord>();
    for (const [id, guid] of model.guids) {
      if (settled.has(id) || model.unifiedEarlier(id) || !model.isIncluded(id)) continue;
      if (written.has(guid)) {
        // First introduced by a model that repeats it: mark UNKNOWN, as Rust's planner does, since
        // the emit pass may still withhold the source-first copy (#12719).
        written.set(guid, null);
        continue;
      }
      const type = model.typeOf(id);
      const known = model.compatible && model.keepsGuids && canUnifyByGlobalId(type) && !typeSets.has(id);
      written.set(guid, known ? {
        finalId: id + model.offset, scale: model.effectiveScale, container: this.isContainer(type),
        modelId: model.modelId, localId: id, metres: model.metres, ...recordOrigin(model.origin, id),
      } : null);
    }
    for (const [minted, copy] of mintedRecords) {
      if (!this.records.has(minted)) this.records.set(minted, copy);
    }
    for (const [guid, record] of written) {
      if (!this.records.has(guid)) this.records.set(guid, record);
    }
    return unified;
  }

  /**
   * The sets a repeating type names. The emit pass may withhold them with it
   * (`merged-type-sets.ts`), so none is recorded: neither written nor as a copy.
   */
  private typeSets(model: PlannerGuidModel): Set<number> {
    const sets = new Set<number>();
    for (const [id, guid] of model.guids) {
      if (model.unifiedEarlier(id) || !model.isIncluded(id) || !this.records.has(guid) || !isTypeObject(model.typeOf(id))) continue;
      for (const set of typeSetIds(textOf(model.origin.bytes, model.origin.index.get(id)!))) sets.add(set);
    }
    return sets;
  }
}
