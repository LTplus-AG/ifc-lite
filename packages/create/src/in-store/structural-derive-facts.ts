/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The facts step: read a loaded model, as the next export would write it,
 * into the plain physical facts the planner takes. No idealisation happens
 * here; see `structural-derive-types.ts` for the rules.
 */

import { iterateEffectiveEntityIds, type MutablePropertyView, type StoreEditor } from '@ifc-lite/mutations';
import {
  effectiveStoreyResolver, effectiveStructuralView, expandTypes, extractStructuralOnDemand, extractTypePropertiesOnDemand, normalizeIfcTypeName,
  structuralCounterparts, type IfcDataStore, type StructuralExtraction,
} from '@ifc-lite/parser';
import { effectiveSpatialContext } from './edit/effective-storey.js';
import { listStoreys } from './generate-spaces-all.js';
import { placementInAncestor, refId, transformBounds } from './host-geometry-frame.js';
import { elementLengthUnitScale } from './element-length-unit.js';
import { safeLengthUnitScale } from './length-unit-scale.js';
import { localBodyExtent } from './resolve-host.js';
import { createStyleEntityReader, type StyleEntity } from './style-entity-reader.js';
import { scale } from './structural-derive-idealise.js';
import { roleOf, DERIVATION_CLASSES } from './structural-derive-plan.js';
import { readElementShape } from './structural-derive-shape.js';
import { DERIVED_ANALYSIS_MODEL_DESCRIPTION, type OpeningFact, type PhysicalElementFact, type StructuralDerivationFacts } from './structural-derive-types.js';

import { OPENING_TYPES } from './hosted-fill-read.js';

const FOOTINGS = new Set(['IfcFooting', 'IfcPile']);

/** The live structural read model, including items created this session. */
export function liveStructuralExtraction(store: IfcDataStore, view: MutablePropertyView): StructuralExtraction {
  return extractStructuralOnDemand(store, effectiveStructuralView(store, view));
}

function asBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.replace(/\./g, '').toUpperCase();
    if (v === 'T' || v === 'TRUE') return true;
    if (v === 'F' || v === 'FALSE') return false;
  }
  return null;
}

type Sets = ReadonlyArray<{ name: string; properties: ReadonlyArray<{ name: string; value: unknown }> }>;
function loadBearingIn(sets: Sets): boolean | null {
  for (const set of sets) {
    if (!/^Pset_\w+Common$/.test(set.name)) continue;
    const value = asBoolean(set.properties.find((p) => p.name === 'LoadBearing')?.value);
    if (value !== null) return value;
  }
  return null;
}

/** Occurrence `Pset_*Common.LoadBearing`, then the type's. */
function readLoadBearing(store: IfcDataStore, view: MutablePropertyView, id: number): boolean | null {
  return loadBearingIn(view.getForEntity(id)) ?? loadBearingIn(extractTypePropertiesOnDemand(store, id)?.properties ?? []);
}

/**
 * A live entity reader for shape facts, and the metres per length unit of an
 * element's own project: null when that unit cannot be read (#14634).
 * Nothing is written while shapes are read, so one parse per record is enough:
 * placements, profiles and storeys are shared by many elements.
 */
export function shapeReader(store: IfcDataStore, editor: StoreEditor, label: string): { reader: { entity(id: number): StyleEntity | null }; metresOf(id: number): number | null } {
  const live = createStyleEntityReader(store, editor);
  const cache = new Map<number, StyleEntity | null>();
  const entity = (id: number) => {
    if (!cache.has(id)) cache.set(id, live(id));
    return cache.get(id)!;
  };
  const file = store.source.byteLength > 0 ? safeLengthUnitScale(store.source, store.entityIndex, label) ?? 1 : 1;
  return { reader: { entity }, metresOf: (id) => elementLengthUnitScale(store, id, file) };
}

export function readStructuralDerivationFacts(store: IfcDataStore, editor: StoreEditor): StructuralDerivationFacts {
  if (store.schemaVersion === 'IFC5') throw new Error('Structural derivation: IFC5 is not supported; use IFC2X3, IFC4 or IFC4X3');
  const view = editor.getMutationView();
  const { reader, metresOf } = shapeReader(store, editor, 'readStructuralDerivationFacts');
  const read = reader.entity;
  const structural = liveStructuralExtraction(store, view);
  // Containment as the session has it (created, moved and deleted elements), resolved for every element at once.
  const storeyOf = effectiveStoreyResolver(store, effectiveSpatialContext(store, view));
  const openings = new Map<number, Set<number>>();
  for (const { expressId } of iterateEffectiveEntityIds(store, view, ['IFCRELVOIDSELEMENT'])) {
    const attrs = read(expressId)?.attributes;
    const host = refId(attrs?.[4]), id = refId(attrs?.[5]);
    if (host === null || id === null) continue;
    const list = openings.get(host) ?? new Set<number>();
    list.add(id);
    openings.set(host, list);
  }
  const elements: PhysicalElementFact[] = [];
  for (const { expressId, type: stepType } of iterateEffectiveEntityIds(store, view, expandTypes([...DERIVATION_CLASSES], store.schemaVersion))) {
    const type = normalizeIfcTypeName(stepType);
    const entity = read(expressId);
    const name = entity?.attributes[2];
    const fact: PhysicalElementFact = {
      expressId,
      type,
      name: typeof name === 'string' ? name : null,
      storeyId: storeyOf(expressId) ?? null,
      loadBearing: null,
      idealised: false,
    };
    const metres = metresOf(expressId);
    if (metres === null) {
      if (!FOOTINGS.has(type)) fact.loadBearing = readLoadBearing(store, view, expressId);
      fact.shapeIssue = 'the length unit of its project cannot be read';
    } else if (FOOTINGS.has(type)) {
      const placementId = refId(entity?.attributes[5]);
      const local = localBodyExtent(store, expressId, view);
      const frame = placementId === null ? null : placementInAncestor(reader, placementId, null);
      if (local && frame) {
        const world = transformBounds(local, frame);
        fact.bounds = { min: scale(world.min, metres), max: scale(world.max, metres) };
      } else if (refId(entity?.attributes[6]) === null) fact.shapeIssue = 'no body (it has no Representation)';
      else fact.shapeIssue = local ? 'the placement is unreadable' : 'the body is unreadable';
    } else {
      fact.loadBearing = readLoadBearing(store, view, expressId);
      fact.idealised = structuralCounterparts(structural, expressId)?.side === 'analytical';
      Object.assign(fact, readElementShape(reader, expressId, metres, true));
      if (roleOf(type) === 'surface' && openings.has(expressId)) {
        const collected: OpeningFact[] = [];
        for (const id of openings.get(expressId) ?? []) {
          const opening = read(id);
          if (!opening || !OPENING_TYPES.has(opening.type.toUpperCase())) {
            collected.push({
              expressId: id, name: null,
              type: opening ? normalizeIfcTypeName(opening.type) : null,
              shapeIssue: opening ? `unsupported voiding type ${normalizeIfcTypeName(opening.type)}` : 'missing entity',
            });
            continue;
          }
          const name = opening.attributes[2];
          collected.push({ expressId: id, type: normalizeIfcTypeName(opening.type), name: typeof name === 'string' ? name : null, ...readElementShape(reader, id, metres, false) });
        }
        fact.openings = collected;
      }
    }
    elements.push(fact);
  }
  const memberIdByGlobalId = new Map(structural.members.map((member) => [member.globalId, member.expressId]));
  const existingAnalysisModels = structural.analysisModels.map((model) => ({
    expressId: model.expressId, name: model.name ?? null, derived: model.description === DERIVED_ANALYSIS_MODEL_DESCRIPTION,
    memberIds: model.itemGlobalIds.flatMap((globalId) => memberIdByGlobalId.get(globalId) ?? []),
  }));
  // listStoreys sorts by elevation, lowest first.
  return { elements, defaultStoreyId: listStoreys(store, view)[0]?.id ?? null, existingAnalysisModels };
}
