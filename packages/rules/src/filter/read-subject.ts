/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `readSubject` — the ONE reader the information-validation engine (#5138 PR
 * 3, `lib/validation/rule-engine*.ts`) uses to pull a `Subject`'s raw values
 * off one element, before any operator is applied. New file rather than
 * grown into `filter-match.ts` (already 353 lines; the plan's own size
 * budget note applies) — and, more importantly, a NEW function rather than a
 * literal `matchXRule → op(readSubject(...))` refactor of the existing
 * search matchers there.
 *
 * Why not the refactor the plan describes as the default: every existing
 * matcher's absent-handling is tuned to SEARCH's own convention, and that
 * convention is not uniform across rule kinds — `stringOpMatches` (used by
 * `name`/`type`/`parent` inline in `filter-evaluate.ts`) matches `ne` /
 * `notContains` / `notMatches` TRUE on an absent candidate (a missing Name
 * satisfies "Name != Foo"), while `matchAttributeRule` / `matchPropertyRule`
 * already fail every op but `isNotSet` on absent. Validation needs the
 * SECOND convention for every subject, uniformly (plan §4 item 2: "every
 * operator except isNotSet fails on present === false with absent" — so
 * `ne`/`notContains`/`notMatches` become proper negations, not "vacuously
 * true on absent"). Reusing `stringOpMatches`'s existing undefined branch
 * for `name`/`type`/`parent` would import the WRONG convention; changing
 * that branch would change search's own `ne`/`notContains` results
 * (`filter-evaluate-absent-name.test.ts` pins the current behaviour). So
 * `readSubject` reads values only — presence and per-op pass/fail rules are
 * the validation engine's own concern (`rule-engine-requirements.ts`),
 * applied via `matchStringAnyNone`/`valueOpMatches`/`numericOpMatches`
 * (`filter-ops.ts`) with an empty candidate list standing in for "absent",
 * which already fails every op (`matchStringAnyNone`'s own `candidates.
 * length === 0` branch — see that engine module for how this is used).
 *
 * `filter-match.ts` is UNCHANGED by this file (0-line diff) — every matcher
 * it exports keeps meaning exactly what it means today.
 */

import {
  extractAllEntityAttributes,
  extractAllMaterialsOnDemand,
  extractClassificationsOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { RelationshipType, collectSpatialAncestors } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { Subject } from '../rule-set/rule-set.js';
import { stringifyValue, materialNamesOf } from './filter-match.js';
import { defaultStoreyName } from './filter-storey.js';
import { pickPredefinedType, resolveEntityPredefinedType } from './entity-predefined-type.js';
import type { OffsetUnit } from './measure-units.js';
import { readMeasureSubject } from './read-measure-subject.js';
import { cachedGet, storeCacheOf, type RunCache } from '../engine/run-cache.js';
import { assignedGroupNames } from './filter-group-rule.js';
import { liveFilterFields } from './filter-root-edits.js';
import { attributesFor, mutatedAttributeValue } from './filter-evaluate-mutations.js';
import { readModelFact } from './filter-model-fact.js';

/** What `readSubject` needs about the element it reads. Validation passes no
 *  `mutationView` and reads the model as loaded; search and applicability
 *  pass the live view for attributes, properties, quantities, classifications and
 *  material assignments. */
export interface ReadSubjectContext {
  store: IfcDataStore;
  expressId: number;
  mutationView?: MutablePropertyView;
  /** Optional per-entity merged property-set cache shared across repeated
   *  subject rules on the same entity inside one filter evaluation (#15341). */
  propertySetCache?: Map<string, ReturnType<typeof import('@ifc-lite/parser').extractPropertiesOnDemand>>;
}

/** The result `readSubject` returns for every `Subject` kind. */
export interface SubjectValue {
  /** At least one value, after `String(v).trim()`, is non-empty (plan §4.2). */
  present: boolean;
  values: ReadonlyArray<string | number>;
  /** Quantity subjects only — the stored unit label, when known. */
  unit?: string;
  /**
   * Property and quantity subjects only: the unit each entry of `values` is
   * recorded in, index for index (#5300). The value's own explicit `Unit`
   * when the file declares one, otherwise the project unit for its measure
   * type; `undefined` for a value that has no unit (a label, a count, an
   * untyped property).
   */
  valueUnits?: ReadonlyArray<string | undefined>;
  /**
   * Property and quantity subjects only, aligned with `values`: the factor
   * that turns each value into SI base units, from the same unit as
   * `valueUnits`; `undefined` for a value with no unit (#5225), `NaN` for one whose unit cannot be read (#14926).
   */
  valueSiScales?: ReadonlyArray<number | undefined>;
  /** Properties only: scale and offset (`si = value * scale + offset`) of a temperature in °C or °F, which has no factor in `valueSiScales`. */
  valueOffsetUnits?: ReadonlyArray<OffsetUnit | undefined>;
  /** Physical dimension token aligned with `values`, when known. */
  valueDimensions?: ReadonlyArray<string | undefined>;
  /**
   * Property subjects only: one value per matched property, a list, enumerated
   * or table value as its joined display text, where `values` holds each
   * member (#5475). The set checks (`unique`, `aggregate`, `compare`) read
   * a property as ONE value, so they use these; element checks match members.
   */
  displayValues?: ReadonlyArray<string>;
  /** Properties only: per-property unit aligned with `displayValues`. */
  displayValueUnits?: ReadonlyArray<string | undefined>;
  /** Properties only: per-property SI factor aligned with `displayValues`. */
  displayValueSiScales?: ReadonlyArray<number | undefined>;
  /** Properties only: as `valueOffsetUnits`, aligned with `displayValues`. */
  displayValueOffsetUnits?: ReadonlyArray<OffsetUnit | undefined>;
  /** Properties only: per-property physical dimension aligned with `displayValues`. */
  displayValueDimensions?: ReadonlyArray<string | undefined>;
}

/** `subject` read as whole values: each property once, as the set checks compare it (#5475). */
export function readSubjectWhole(subject: Subject, ctx: ReadSubjectContext): SubjectValue {
  return readSubjectWholeWithCache(subject, ctx);
}

/** Internal run-cached variant used by `runRuleSet` (not exported from package index). */
export function readSubjectWholeWithCache(subject: Subject, ctx: ReadSubjectContext, runCache?: RunCache, knownIfcType?: string): SubjectValue {
  const read = readSubjectWithCache(subject, ctx, runCache, knownIfcType);
  if (!read.displayValues) return read;
  // Preserve per-property unit, SI scale, and dimension arrays aligned 1:1 with `displayValues`.
  return {
    present: read.displayValues.some((v) => v.trim().length > 0),
    values: read.displayValues,
    ...(read.unit !== undefined ? { unit: read.unit } : {}),
    ...(read.displayValueUnits !== undefined ? { valueUnits: read.displayValueUnits } : {}),
    ...(read.displayValueSiScales !== undefined ? { valueSiScales: read.displayValueSiScales } : {}),
    ...(read.displayValueOffsetUnits !== undefined ? { valueOffsetUnits: read.displayValueOffsetUnits } : {}),
    ...(read.displayValueDimensions !== undefined ? { valueDimensions: read.displayValueDimensions } : {}),
  };
}

function fromStrings(values: ReadonlyArray<string | undefined>): SubjectValue {
  const defined = values.filter((v): v is string => v !== undefined);
  return { present: defined.some((v) => v.trim().length > 0), values: defined };
}


/** `expressId`'s relating TYPE object's Name, via `IfcRelDefinesByType` — the
 *  read-only twin of `filter-evaluate.ts`'s `relatingTypeNameOf`. */
function relatingTypeName(store: IfcDataStore, expressId: number): string | undefined {
  if (!store.relationships) return undefined;
  const typeIds = store.relationships.getRelated(expressId, RelationshipType.DefinesByType, 'inverse');
  if (typeIds.length === 0) return undefined;
  return store.entities.getNameOrUndefined(typeIds[0]);
}

/**
 * Read one `Subject`'s raw values off `ctx.expressId`. Callers may pass a
 * full `FilterRule` in place of a `Subject` — every rule kind's shape is a
 * structural superset of its `Subject` (`SubjectOf<R>` in `rule-set.ts`), so
 * the extra `op`/`value`/`values` fields are simply ignored here.
 */
export function readSubject(subject: Subject, ctx: ReadSubjectContext): SubjectValue {
  return readSubjectWithCache(subject, ctx);
}

/** Internal run-cached variant used by `runRuleSet` (not exported from package index). */
export function readSubjectWithCache(subject: Subject, ctx: ReadSubjectContext, runCache?: RunCache, knownIfcType?: string): SubjectValue {
  const { store, expressId } = ctx;
  const cache = ctx.mutationView ? undefined : runCache;
  const sc = storeCacheOf(cache, store);
  switch (subject.kind) {
    case 'attribute': {
      const wanted = subject.name.toLowerCase();
      const attrs = ctx.mutationView
        ? attributesFor(store, expressId, ctx.mutationView)
        : cachedGet(sc?.attrs, expressId, () => extractAllEntityAttributes(store, expressId));
      const found = attrs.find((a) => a.name.toLowerCase() === wanted);
      return fromStrings([found === undefined ? undefined : stringifyValue(found.value)]);
    }
    case 'property':
    case 'quantity':
      return readMeasureSubject(subject, store, expressId, ctx.mutationView, ctx.propertySetCache, cache, knownIfcType);
    case 'classification': {
      const sys = subject.system?.trim().toLowerCase();
      const allRefs = cachedGet(sc?.classifications, expressId, () => extractClassificationsOnDemand(store, expressId, ctx.mutationView));
      const refs = allRefs.filter(
        (r) => !r.unresolved && (!sys || (r.system ?? '').toLowerCase() === sys),
      );
      // BOTH the code AND the name per ref, not one-or-the-other — review
      // finding: classification matching is code OR name
      // (`matchClassificationRule`, filter-match.ts), so a rule matching
      // either value must see it here too. A ref with `{identification:
      // '123', name:'Fire rating'}` contributes TWO values; deduped so a
      // ref whose code and name happen to be identical doesn't double-count.
      const values = new Set<string>();
      for (const r of refs) {
        if (r.identification) values.add(r.identification);
        if (r.name) values.add(r.name);
      }
      return fromStrings([...values]);
    }
    case 'material': {
      const names = new Set<string>();
      const rawMats = cachedGet(sc?.materials, expressId, () => extractAllMaterialsOnDemand(store, expressId, ctx.mutationView));
      for (const info of rawMats) {
        for (const n of materialNamesOf(info)) names.add(n);
      }
      return fromStrings([...names]);
    }
    case 'name':
      return fromStrings([ctx.mutationView
        ? liveFilterFields(store, ctx.mutationView, expressId).name
        : store.entities.getNameOrUndefined(expressId)]);
    case 'type':
      return fromStrings([relatingTypeName(store, expressId)]);
    case 'ifcType':
      return fromStrings([store.entities.getTypeName(expressId)]);
    case 'predefinedType': {
      if (ctx.mutationView) {
        const edited = ctx.mutationView.getEntityTypeMutation?.(expressId)
          ? undefined : mutatedAttributeValue(ctx.mutationView, expressId, 'PredefinedType');
        if (edited !== undefined) {
          const trimmed = edited.trim();
          return fromStrings([trimmed.length > 0 && trimmed !== '$' && trimmed !== '*' ? trimmed : undefined]);
        }
        return fromStrings([pickPredefinedType(attributesFor(store, expressId, ctx.mutationView))]);
      }
      if (!sc) return fromStrings([resolveEntityPredefinedType(store, expressId)]);
      if (!(store.source?.length > 0) || !store.entityIndex) return fromStrings([undefined]);
      const attrs = cachedGet(sc.attrs, expressId, () => extractAllEntityAttributes(store, expressId));
      return fromStrings([pickPredefinedType(attrs)]);
    }
    case 'globalId':
      return fromStrings([ctx.mutationView
        ? liveFilterFields(store, ctx.mutationView, expressId).globalId
        : store.entities.getGlobalId(expressId)]);
    case 'storey': {
      const name = defaultStoreyName(store, expressId);
      return fromStrings([name.length > 0 ? name : undefined]);
    }
    case 'modelFact':
      return fromStrings(readModelFact(store, subject.fact).map(String));
    case 'group': {
      // Present = assigned to at least one such group, named or not (#5226):
      // membership is the fact, a group's Name is only what value ops read.
      const names = assignedGroupNames(store, expressId, subject.groupClass);
      return { present: names.length > 0, values: names.filter((n): n is string => n !== undefined) };
    }
    case 'parent': {
      const names = store.relationships
        ? collectSpatialAncestors(store.relationships, expressId).map((id) => store.entities.getNameOrUndefined(id))
        : [];
      return fromStrings(names);
    }
  }
}
