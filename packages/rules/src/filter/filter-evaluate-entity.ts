/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-entity inner loop for the Path-B runtime evaluator (`filter-evaluate.ts`):
 * resolves lazy occurrence/type property, quantity, material, classification, and
 * root-attribute readers under live-edit overlays (`filter-evaluate-mutations.ts`)
 * and short-circuits each `FilterRule` per `Combinator`.
 */

import {
  extractPropertiesOnDemand, extractTypePropertiesOnDemand, extractAllMaterialsOnDemand, extractClassificationsOnDemand,
  mergeInheritedPropertySets, normalizeIfcTypeName, type IfcDataStore, type ClassificationInfo,
} from '@ifc-lite/parser';
import { askedSetReads, type AskedSetReads } from './asked-set-reads.js';
import {
  ownPropertySetsFor, ownTypeObjectPropertySetsFor, ownTypeObjectQuantitySetsFor, typePropertySetsFor,
  quantitySetsFor, attributesFor, mutatedAttributeValue, isTypeObjectClass,
} from './filter-evaluate-mutations.js';

import { RelationshipType } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';

import { combineRuleResults, type Combinator, type FilterRule } from './filter-rules.js';
import { setOpMatches, globalIdOpMatches, stringOpMatches, matchStringAnyNone, numericOpMatches } from './filter-ops.js';
import { orderRulesByCost } from './filter-iteration-source.js';
import type { EffectiveFilterFields } from './effective-filter-fields.js';
import { liveFilterFields } from './filter-root-edits.js';
import { modelScopedRuleMatches, isModelScopedRule, type ModelScope } from './filter-evaluate-model-tag.js';

import {
  flattenPsets,
  flattenQtys,
  matchPropertyRule,
  matchQuantityRule,
  matchAttributeRule,
  materialMatchCandidates,
  matchClassificationRule,
  matchParentRule,
  elevationOf,
  type AttrRows,
  type PsetRows,
  type QtyRows,
} from './filter-match.js';
import { defaultStoreyName, storeyMatchesRefs } from './filter-storey.js';
import { pickPredefinedType, resolveEntityPredefinedType } from './entity-predefined-type.js';
import { matchGroupRule } from './filter-group-rule.js';
import { matchModelFactRule } from './filter-model-fact.js';
import { matchListConditionRule, type ListConditionMatcher } from './filter-list-condition.js';
import { matchCustomGroupingRule, type CustomGroupingDefinition } from './filter-custom-grouping.js';
import type { FilterGroup } from './filter-groups.js';
import { readsThroughSubject } from './subject-read-options.js';
import { matchRuleThroughSubject } from './subject-match.js';

export interface EntityEvalOptions {
  storeyNameOf?: (expressId: number) => string;
  predefinedTypeOf?: (expressId: number) => string;
}

export interface HostReaders {
  listConditions?: ListConditionMatcher;
  customGroupings?: readonly CustomGroupingDefinition[];
}

// ── Per-entity inner loop ────────────────────────────────────────────────────

/** Type-level pset rows in the same shape `extractPropertiesOnDemand` /
 *  `extractTypePropertiesOnDemand` return — what `flattenPsets` /
 *  `mergeInheritedPropertySets` expect. */
type TypePsetList = ReturnType<typeof extractPropertiesOnDemand>;

interface EvalContext {
  store: IfcDataStore;
  /** Scopes a `StoreyRule.refs` exact match to this store's own model. */
  modelId: string;
  /** What the model-scoped rules (`model`, `modelTag`) read. */
  scope: ModelScope; mutationView?: MutablePropertyView; // #4946
  table: IfcDataStore['entities'];
  options: EntityEvalOptions;
  hasPropertyRule: boolean;
  /** True only when the group's own AND rules explicitly include a type class
   *  (`IfcTypeObject` subtype). Otherwise a `property` rule excludes type
   *  objects so results match before and after a mutation view exists (#15341). */
  allowTypeProperty: boolean;
  /** Canonical type-object classes explicitly named by the caller's outer class
   *  scope (e.g. a List's `entityTypes`). Never inherited by nested
   *  `customGrouping` members so groupings still agree with lens legends. */
  scopedTypeClasses: ReadonlySet<string> | null;
  hasQuantityRule: boolean;
  hasMaterialRule: boolean;
  hasClassificationRule: boolean;
  hasAttributeRule: boolean;
  /** Per-TYPE pset cache, keyed by the type's expressId and shared across
   *  every entity evaluated against this store (one `EvalContext` per
   *  model/plan). Many instances share one `IfcWallType` etc., so this
   *  turns what would be N source-buffer parses (one per instance) into
   *  one parse per distinct type — see the AGENTS.md §2 large-loop
   *  warning this module already guards against for instance psets. */
  typePsetCache: Map<number, TypePsetList>;
  /** The property and quantity sets the rules name, without decoding the others (#15259). */
  asked: AskedSetReads;
  host: HostReaders;
  /** `customGrouping` (#8425): groupings being evaluated for the current element, and per-member contexts. */
  activeGroupings: Set<string>; nested: WeakMap<FilterGroup, [FilterRule[], EvalContext, Combinator]>;
}

export function evalContext(
  store: IfcDataStore, modelId: string, scope: ModelScope, options: EntityEvalOptions,
  rules: readonly FilterRule[], combinator: Combinator, mutationView?: MutablePropertyView, host: HostReaders = {},
  parent?: EvalContext, scopedTypeClasses?: readonly string[],
): EvalContext {
  const has = (kind: FilterRule['kind']) => rules.some((r) => r.kind === kind);
  const allowTypeProperty = combinator === 'AND'
    && rules.some((r) => r.kind === 'ifcType' && r.op === 'in' && r.values.some(isTypeObjectClass));
  const scoped = scopedTypeClasses?.length
    ? new Set(scopedTypeClasses.filter(isTypeObjectClass).map(normalizeIfcTypeName))
    : null;
  return {
    store, modelId, scope, mutationView, table: store.entities, options, host,
    hasPropertyRule: has('property'), allowTypeProperty, scopedTypeClasses: scoped && scoped.size > 0 ? scoped : null,
    hasQuantityRule: has('quantity'), hasMaterialRule: has('material'),
    hasClassificationRule: has('classification'), hasAttributeRule: has('attribute'),
    asked: askedSetReads(store, rules, mutationView),
    typePsetCache: parent?.typePsetCache ?? new Map(),
    activeGroupings: parent?.activeGroupings ?? new Set(), nested: parent?.nested ?? new WeakMap(),
  };
}

/** One `customGrouping` member group against this element, sharing `ctx`'s model, overlay and caches. */
function nestedGroupMatches(ctx: EvalContext, expressId: number, group: FilterGroup): boolean {
  if (group.rules.length === 0) return false;
  let sub = ctx.nested.get(group);
  if (!sub || sub[2] !== group.combinator) {
    sub = [orderRulesByCost(group.rules), evalContext(ctx.store, ctx.modelId, ctx.scope, ctx.options, group.rules, group.combinator, ctx.mutationView, ctx.host, ctx), group.combinator];
    ctx.nested.set(group, sub);
  }
  return evaluateOneEntity(sub[1], expressId, sub[0], group.combinator) !== null;
}

export function evaluateOneEntity(
  ctx: EvalContext,
  expressId: number,
  orderedRules: readonly FilterRule[],
  combinator: Combinator,
): EffectiveFilterFields | null {
  if (ctx.mutationView?.isDeleted(expressId)) return null;
  const fields = liveFilterFields(ctx.store, ctx.mutationView, expressId);
  // Lazy pset/qto reads — only invoked when an ordered rule for that
  // family actually needs the data. Cheap-first ordering means cheap
  // rules check first; AND short-circuit on a cheap miss skips the
  // parse entirely.
  let psetCache: PsetRows | null = null;
  let legacyPsetCache: PsetRows | null = null;
  let sourcePsets: [TypePsetList, TypePsetList] | null = null;
  let subjectPsetCache: Map<string, TypePsetList> | null = null;
  let qtyCache: QtyRows | null = null;
  let matCache: string[] | null = null;
  let classCache: readonly ClassificationInfo[] | null = null;
  let attrCache: AttrRows | null = null;
  const isTypeObject = isTypeObjectClass(fields.ifcType);
  const subjectPsetsFor = (): Map<string, TypePsetList> => (subjectPsetCache ??= new Map());
  const psetsFor = (legacyListFirst = false): PsetRows => {
    if (!sourcePsets) {
      if (isTypeObject) {
        sourcePsets = [ownTypeObjectPropertySetsFor(ctx.store, expressId, ctx.mutationView), []];
      } else {
        const asked = ctx.asked.ownPropertySets(expressId);
        const inherited = getInheritedTypePsets(ctx, expressId); // #4946, mutation-aware
        sourcePsets = asked ? [asked, ctx.asked.namedOf(inherited)]
          : [ownPropertySetsFor(ctx.store, expressId, ctx.mutationView, ctx.asked.inView), inherited];
      }
    }
    if (legacyListFirst) {
      // V1 Lists search ALL occurrence sets before the TYPE fallback. A
      // per-property merge could insert a type value into the first own set
      // ahead of a matching value in the second own set.
      return legacyPsetCache ??= flattenPsets([...sourcePsets[0], ...sourcePsets[1]], true);
    }
    // Canonical Rules inheritance is per-property: own values win a name
    // collision, while type-only properties remain visible in a shared set.
    return psetCache ??= flattenPsets(mergeInheritedPropertySets(sourcePsets[0], sourcePsets[1]));
  };
  const qtysFor = (): QtyRows => {
    if (!qtyCache) {
      qtyCache = flattenQtys(isTypeObject
        ? ownTypeObjectQuantitySetsFor(ctx.store, expressId, ctx.mutationView)
        : (ctx.asked.ownQuantitySets(expressId) ?? quantitySetsFor(ctx.store, expressId, ctx.mutationView)));
    }
    return qtyCache;
  };
  const matNamesFor = (): string[] => {
    if (!matCache) {
      // Union across ALL associations so a material rule matches an element
      // whose second IfcRelAssociatesMaterial carries the queried name.
      const seen = new Set<string>();
      for (const info of extractAllMaterialsOnDemand(ctx.store, expressId, ctx.mutationView)) {
        for (const n of materialMatchCandidates(info)) seen.add(n);
      }
      matCache = [...seen];
    }
    return matCache;
  };
  const classFor = (): readonly ClassificationInfo[] => {
    if (!classCache) classCache = extractClassificationsOnDemand(ctx.store, expressId, ctx.mutationView);
    return classCache;
  };
  const attrsFor = (): AttrRows => {
    if (!attrCache) attrCache = attributesFor(ctx.store, expressId, ctx.mutationView);
    return attrCache;
  };

  const ruleResults: boolean[] = [];
  for (const rule of orderedRules) {
    const result = evaluateRule(
      rule,
      ctx,
      expressId,
      ctx.hasPropertyRule ? psetsFor : null,
      ctx.hasQuantityRule ? qtysFor : null,
      ctx.hasMaterialRule ? matNamesFor : null,
      ctx.hasClassificationRule ? classFor : null,
      ctx.hasAttributeRule ? attrsFor : null,
      fields,
      isTypeObject,
      subjectPsetsFor,
    );
    ruleResults.push(result);
    if (combinator === 'AND' && !result) return null;
    if (combinator === 'OR' && result) return fields;
  }
  return combineRuleResults(combinator, ruleResults) ? fields : null;
}

/**
 * Resolve `expressId`'s TYPE-level property sets (e.g. `IfcWallType`'s
 * `Pset_WallCommon`) via `IfcRelDefinesByType`, caching the parse per
 * TYPE (`ctx.typePsetCache`) rather than per instance. Many occurrences
 * share one type, so this is O(distinct types) source-buffer parses per
 * filter run, not O(entities) — see the AGENTS.md §2 warning this module
 * already guards for instance psets.
 *
 * Mirrors `packages/ids/src/bridge/properties.ts`'s `inheritedPropertySets`
 * / `typePropertySetsFromTable` split: `extractTypePropertiesOnDemand` only
 * resolves from the source buffer, so on a server-parsed store (no
 * `source`, e.g. after collab/session load) it always returns null — the
 * type's psets there are keyed under the type's own expressId in the
 * pre-built `PropertyTable` (`store.properties.getForEntity(typeId)`,
 * issue #1787's server-path fallback).
 */
function getInheritedTypePsets(ctx: EvalContext, expressId: number): TypePsetList {
  if (!ctx.store.relationships) return [];
  const typeIds = ctx.store.relationships.getRelated(expressId, RelationshipType.DefinesByType, 'inverse');
  if (typeIds.length === 0) return [];
  const typeId = typeIds[0];

  // Only the BASE read is cached per type (review finding: `mutationView` is
  // live/mutable, edited possibly mid-run between chunk yields — caching the
  // mutation-APPLIED result by typeId would keep answering pre-edit psets).
  // The overlay is cheap and applied fresh on every call.
  let base = ctx.typePsetCache.get(typeId);
  if (base === undefined) {
    base = ctx.store.source && ctx.store.source.length > 0
      ? extractTypePropertiesOnDemand(ctx.store, expressId)?.properties ?? []
      : ctx.store.properties?.getForEntity?.(typeId) ?? [];
    ctx.typePsetCache.set(typeId, base);
  }
  return typePropertySetsFor(base, typeId, ctx.mutationView); // #4946, mutation-aware
}

function evaluateRule(
  rule: FilterRule,
  ctx: EvalContext,
  expressId: number,
  psetsFor: ((legacyListFirst?: boolean) => PsetRows) | null,
  qtysFor: (() => QtyRows) | null,
  matNamesFor: (() => string[]) | null,
  classFor: (() => readonly ClassificationInfo[]) | null,
  attrsFor: (() => AttrRows) | null,
  fields: EffectiveFilterFields,
  isTypeObject: boolean,
  subjectPsetsFor: () => Map<string, TypePsetList>,
): boolean {
  if (isModelScopedRule(rule)) return modelScopedRuleMatches(rule, ctx.scope);
  switch (rule.kind) {
    case 'storey': {
      // Exact-identity mode (refs present): Name isn't unique.
      if (rule.refs) {
        const isMatch = storeyMatchesRefs(ctx.store, expressId, ctx.modelId, rule);
        return rule.op === 'in' ? isMatch : !isMatch;
      }
      const storeyName = ctx.options.storeyNameOf?.(expressId)
        ?? defaultStoreyName(ctx.store, expressId);
      return setOpMatches(rule.op, storeyName, rule.values);
    }
    case 'ifcType':
      return setOpMatches(rule.op, fields.ifcType, rule.values);
    case 'predefinedType': {
      // No columnar accessor - resolve from the source buffer, per-store (#1462). A live edit (#4946) wins.
      if (ctx.mutationView?.getEntityTypeMutation?.(expressId)) {
        const attrs = attrsFor?.() ?? attributesFor(ctx.store, expressId, ctx.mutationView);
        return setOpMatches(rule.op, pickPredefinedType(attrs) ?? '', rule.values);
      }
      const pt = mutatedAttributeValue(ctx.mutationView, expressId, 'PredefinedType')
        ?? ctx.options.predefinedTypeOf?.(expressId)
        ?? resolveEntityPredefinedType(ctx.store, expressId)
        ?? '';
      return setOpMatches(rule.op, pt, rule.values);
    }
    case 'name': {
      // getNameOrUndefined: absent must reach as undefined, not '' (#4930). A live edit (#4946) wins.
      return stringOpMatches(rule.op, fields.name, rule.value, rule.valueKind);
    }
    case 'globalId':
      return globalIdOpMatches(rule.op, fields.globalId, rule.values);
    case 'attribute': {
      if (!attrsFor) return false;
      return matchAttributeRule(rule, attrsFor());
    }
    case 'property':
      if (isTypeObject && !ctx.allowTypeProperty && !ctx.scopedTypeClasses?.has(normalizeIfcTypeName(fields.ifcType))) return false;
      if (readsThroughSubject(rule)) return matchRuleThroughSubject(rule, ctx.store, expressId, ctx.mutationView, subjectPsetsFor());
      return psetsFor ? matchPropertyRule(rule, psetsFor(rule.legacyListFirst)) : false;
    case 'quantity':
      if (isTypeObject && !ctx.allowTypeProperty && !ctx.scopedTypeClasses?.has(normalizeIfcTypeName(fields.ifcType))) return false;
      if (readsThroughSubject(rule)) return matchRuleThroughSubject(rule, ctx.store, expressId, ctx.mutationView);
      return qtysFor ? matchQuantityRule(rule, qtysFor()) : false;
    case 'material': {
      if (!matNamesFor) return false;
      return matchStringAnyNone(rule.op, matNamesFor(), rule.value, rule.valueKind);
    }
    case 'classification': {
      if (!classFor) return false;
      return matchClassificationRule(rule, classFor());
    }
    case 'elevation': {
      const elev = elevationOf(ctx.store, expressId);
      if (elev === null) return false;
      return numericOpMatches(rule.op, elev, rule.value);
    }
    case 'type': {
      const typeName = relatingTypeNameOf(ctx, expressId);
      if (typeName === null) return false;
      return stringOpMatches(rule.op, typeName, rule.value, rule.valueKind);
    }
    case 'parent': return matchParentRule(rule, ctx.store, expressId);
    case 'group': return matchGroupRule(rule, ctx.store, expressId);
    case 'modelFact': return matchModelFactRule(rule, ctx.store);
    case 'listCondition': return matchListConditionRule(rule, expressId, ctx.host.listConditions);
    case 'customGrouping': return matchCustomGroupingRule(rule, ctx.host.customGroupings, ctx.modelId, expressId,
      (filter) => filter.some((group) => nestedGroupMatches(ctx, expressId, group)), ctx.activeGroupings);
  }
}

/**
 * The Name of `expressId`'s RELATING TYPE via `IfcRelDefinesByType` (#4094).
 * `null` = no such relation (must never match). `undefined` = the related
 * `IfcTypeObject` has no Name (#4930) — distinct from an empty one.
 */
function relatingTypeNameOf(ctx: EvalContext, expressId: number): string | undefined | null {
  if (!ctx.store.relationships) return null;
  const typeIds = ctx.store.relationships.getRelated(expressId, RelationshipType.DefinesByType, 'inverse');
  if (typeIds.length === 0) return null;
  return ctx.table.getNameOrUndefined(typeIds[0]);
}
