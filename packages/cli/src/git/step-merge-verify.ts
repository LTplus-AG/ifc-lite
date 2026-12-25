/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Independent post-merge invariant verifier (`verifyMergeResult`).
 *
 * Re-parses the emitted STEP output from scratch and audits it against `base`,
 * `ours`, and `theirs` across:
 *   - Entity presence, IFC class, and every positional attribute slot (except
 *     `GlobalId`, `OwnerHistory`, `HasPropertySets`, `RepresentationContexts`,
 *     and `UnitsInContext`), including slots mixing references and scalars.
 *   - Property sets, quantity sets (headers, members, duplicate names/sets),
 *     and predefined property sets (`IfcDoorLiningProperties`, etc.).
 *   - Spatial/feature/type/material/classification relations, `IfcRelNests`
 *     ordered LIST, unindexed `IfcRel*`, and indexed relation `Name`/`Description`.
 *   - Reverse-attached presentation styles, layers, material properties,
 *     georeferencing, representation contexts, and unreferenced loose records.
 *   - Structural integrity (no new dangling `#id`s, duplicate GlobalIds,
 *     multi-storey containment, broken relations, or orphaned features/additions).
 *   - Resolved conflict fidelity (`--resolve ours` must match `ours`,
 *     `--resolve theirs` must match `theirs`).
 *
 * Intentionally excluded: STEP `#id` numbering, `OwnerHistory`, `HEADER`
 * metadata, and whitespace/comment formatting.
 */

import { parseStep, type ParsedStep } from '@ifc-lite/export';
import type { MergeResolveStrategy } from './step-merge-copy.js';
import type { GitMergeConflictReport } from './step-merge-report.js';
import {
  buildConflictCoverage,
  checkStructuralIntegrity,
  matchesConflictCoverage,
  type MergeVerificationViolation,
} from './step-merge-verify-checks.js';
import { scrubUnindexedRelSignature } from './step-merge-verify-hash.js';
import { extractIndependentView } from './step-merge-verify-model.js';

export type { MergeVerificationViolation };

export interface VerifyMergeInput {
  readonly base: ParsedStep;
  readonly ours: ParsedStep;
  readonly theirs: ParsedStep;
  readonly mergedStep: string;
  readonly conflicts: readonly GitMergeConflictReport[];
  readonly resolvedConflicts?: readonly GitMergeConflictReport[];
  readonly resolve?: MergeResolveStrategy;
  readonly warnings?: readonly string[];
  readonly oursGuidAliases?: ReadonlyMap<string, string>;
  readonly theirsGuidAliases?: ReadonlyMap<string, string>;
}

function slotConflictHints(name: string): readonly string[] {
  if (name === 'ObjectPlacement') return ['placement'];
  if (name === 'Representation') return ['geometry:body'];
  if (name === 'RepresentationMaps') return ['geometry:type-maps'];
  return [`attr:${name}`, `ref:${name}`];
}

/** Independently verify `mergedStep` against `base`, `ours`, and `theirs`. */
export function verifyMergeResult(input: VerifyMergeInput): MergeVerificationViolation[] {
  const violations: MergeVerificationViolation[] = [];
  let mergedParsed: ParsedStep;
  try {
    mergedParsed = parseStep(input.mergedStep);
  } catch (err) {
    return [{ code: 'parse-error', entityKey: 'IfcProject', detail: `merged STEP failed to parse: ${(err as Error).message}` }];
  }

  const mergedAliases = new Map<string, string>([
    ...(input.theirsGuidAliases ?? []),
    ...(input.oursGuidAliases ?? []),
  ]);
  const base = extractIndependentView(input.base);
  const ours = extractIndependentView(input.ours, input.oursGuidAliases);
  const theirs = extractIndependentView(input.theirs, input.theirsGuidAliases);
  const merged = extractIndependentView(mergedParsed, mergedAliases);

  checkStructuralIntegrity(merged, ours, theirs, violations);
  if (violations.some((v) => v.code === 'parse-error')) return violations;

  const unresolved = buildConflictCoverage(input.conflicts);
  const resolved = buildConflictCoverage(input.resolvedConflicts ?? []);
  const warnedKeys = new Set<string>();
  for (const w of input.warnings ?? []) {
    for (const k of theirs.entities.keys()) if (w.includes(k)) warnedKeys.add(k);
    for (const k of ours.entities.keys()) if (w.includes(k)) warnedKeys.add(k);
  }

  const checkThreeWay = (
    code: MergeVerificationViolation['code'],
    entityKey: string,
    label: string,
    b: string | undefined,
    o: string | undefined,
    t: string | undefined,
    m: string | undefined,
    hints: readonly string[],
    opts: { readonly modelKeys?: readonly string[]; readonly matchClass?: boolean; readonly ignoreResolvedEntity?: boolean; readonly skipUnresolvedOursCheck?: boolean } = {},
  ): void => {
    if (matchesConflictCoverage(unresolved, entityKey, hints, opts.modelKeys, opts.matchClass)) {
      // Fix V6: for a component-level unresolved conflict (when the entity itself is not in an
      // entity-level delete/modify conflict), the merged output must still keep `ours`'s value.
      if (input.resolve === undefined && !opts.skipUnresolvedOursCheck && !unresolved.entities.has(entityKey) && m !== o) {
        violations.push({
          code,
          entityKey,
          detail: `unresolved conflict on ${label} did not preserve ours value (expected ${o ?? '<absent>'}, got ${m ?? '<absent>'})`,
        });
      }
      return;
    }
    if (!opts.ignoreResolvedEntity && matchesConflictCoverage(resolved, entityKey, hints, opts.modelKeys, opts.matchClass)) {
      const expected = input.resolve === 'theirs' ? t : o;
      if (m !== expected) {
        violations.push({
          code,
          entityKey,
          detail: `--resolve ${input.resolve ?? 'ours'} mismatch on ${label} (expected ${expected ?? '<absent>'}, got ${m ?? '<absent>'})`,
        });
      }
      return;
    }
    if (o === b && t === b) {
      if (m !== b) violations.push({ code, entityKey, detail: `unchanged ${label} was corrupted (expected ${b ?? '<absent>'}, got ${m ?? '<absent>'})` });
    } else if (o !== b && t === b) {
      if (m !== o) violations.push({ code, entityKey, detail: `ours edit to ${label} lost (expected ${o ?? '<absent>'}, got ${m ?? '<absent>'})` });
    } else if (t !== b && o === b) {
      if (m !== t) violations.push({ code, entityKey, detail: `theirs edit to ${label} lost (expected ${t ?? '<absent>'}, got ${m ?? '<absent>'})` });
    } else if (o !== b && o === t) {
      if (m !== o) violations.push({ code, entityKey, detail: `convergent edit to ${label} lost (expected ${o ?? '<absent>'}, got ${m ?? '<absent>'})` });
    } else if (o !== b && t !== b && o !== t) {
      if (input.resolve === 'ours' && m !== o) {
        violations.push({ code, entityKey, detail: `--resolve ours mismatch on ${label}` });
      } else if (input.resolve === 'theirs' && m !== t) {
        violations.push({ code, entityKey, detail: `--resolve theirs mismatch on ${label}` });
      } else if (input.resolve === undefined) {
        violations.push({ code, entityKey, detail: `unreported concurrent edit on ${label}` });
      }
    }
  };

  const jArr = (arr: readonly string[] | undefined) => (arr && arr.length > 0 ? JSON.stringify(arr) : undefined);

  // 1. Entity presence, type, and every positional attribute slot (including added & invented entities).
  const allKeys = new Set([
    ...base.entities.keys(),
    ...ours.entities.keys(),
    ...theirs.entities.keys(),
    ...merged.entities.keys(),
  ]);
  for (const key of allKeys) {
    const [bE, oE, tE, mE] = [base.entities.get(key), ours.entities.get(key), theirs.entities.get(key), merged.entities.get(key)];
    if (!bE && !oE && tE && warnedKeys.has(key) && input.resolve === 'ours') continue;
    // Under `--resolve theirs`, an ours-only addition whose host was deleted is deleted with a warning,
    // while an ours-only addition referencing a deleted type/opening is kept with a warning (its broken link scrubbed).
    const warnedOursOnlyOnResolveTheirs = input.resolve === 'theirs' && !bE && oE !== undefined && !tE && warnedKeys.has(key);
    if (warnedOursOnlyOnResolveTheirs && !mE) continue;
    if (!warnedOursOnlyOnResolveTheirs) {
      checkThreeWay('missing-entity-change', key, 'entity presence', bE ? '1' : undefined, oE ? '1' : undefined, tE ? '1' : undefined, mE ? '1' : undefined, []);
    }
    if (!mE) continue;
    const entOpts = warnedOursOnlyOnResolveTheirs ? { ignoreResolvedEntity: true } : {};

    checkThreeWay('missing-attribute-change', key, 'IfcType', bE?.type, oE?.type, tE?.type, mE.type, ['attr:IfcType'], entOpts);
    const retyped = (oE !== undefined && mE.type !== oE.type) || (tE !== undefined && mE.type !== tE.type);
    if (retyped && oE && tE) {
      if (!matchesConflictCoverage(unresolved, key, ['attr:IfcType']) && !matchesConflictCoverage(resolved, key, ['attr:IfcType'])) {
        const byName = (e: typeof bE) => {
          const map = new Map<string, string>();
          if (!e) return map;
          for (const [idx, val] of e.slots) map.set(e.slotNames.get(idx) ?? `Slot${idx}`, val);
          return map;
        };
        const [bN, oN, tN, mN] = [byName(bE), byName(oE), byName(tE), byName(mE)];
        for (const name of new Set([...bN.keys(), ...oN.keys(), ...tN.keys()])) {
          if (oN.get(name) !== bN.get(name) && mN.get(name) !== oN.get(name)) {
            violations.push({ code: 'missing-attribute-change', entityKey: key, detail: `retype dropped ours edit to ${name}` });
          } else if (tN.get(name) !== bN.get(name) && mN.get(name) !== tN.get(name)) {
            violations.push({ code: 'missing-attribute-change', entityKey: key, detail: `retype dropped theirs edit to ${name}` });
          } else if (oN.get(name) === bN.get(name) && tN.get(name) === bN.get(name) && mN.has(name) && mN.get(name) !== bN.get(name)) {
            violations.push({ code: 'missing-attribute-change', entityKey: key, detail: `retype corrupted unchanged ${name} (expected ${bN.get(name) ?? '<absent>'}, got ${mN.get(name) ?? '<absent>'})` });
          }
        }
      }
    } else {
      const slotIndices = new Set([
        ...(bE?.slots.keys() ?? []),
        ...(oE?.slots.keys() ?? []),
        ...(tE?.slots.keys() ?? []),
        ...mE.slots.keys(),
      ]);
      for (const idx of slotIndices) {
        const name = mE.slotNames.get(idx) ?? oE?.slotNames.get(idx) ?? tE?.slotNames.get(idx) ?? `Slot${idx}`;
        checkThreeWay('missing-attribute-change', key, `${mE.type}.${name}`, bE?.slots.get(idx), oE?.slots.get(idx), tE?.slots.get(idx), mE.slots.get(idx), slotConflictHints(name), entOpts);
      }
    }

    // 2. Property sets & quantity sets (headers, members, duplicates, and extra merged sets).
    const setKeys = new Set([
      ...(base.sets.get(key)?.keys() ?? []),
      ...(ours.sets.get(key)?.keys() ?? []),
      ...(theirs.sets.get(key)?.keys() ?? []),
      ...(merged.sets.get(key)?.keys() ?? []),
    ]);
    for (const setKey of setKeys) {
      const [bS, oS, tS, mS] = [base.sets.get(key)?.get(setKey), ours.sets.get(key)?.get(setKey), theirs.sets.get(key)?.get(setKey), merged.sets.get(key)?.get(setKey)];
      const [prefix, setName] = [setKey.slice(0, 4), setKey.slice(5)];
      if (mS && mS.rawCount > 1 && (oS?.rawCount ?? 0) <= 1 && (tS?.rawCount ?? 0) <= 1) {
        violations.push({ code: 'missing-set-change', entityKey: key, detail: `merged carries ${mS.rawCount} sets named ${setKey}` });
        continue;
      }
      if (oS?.duplicateOrUnnamed || tS?.duplicateOrUnnamed || oS?.duplicateMemberNames || tS?.duplicateMemberNames) {
        const dupHints = [`${prefix}-attr:${setName}:__ambiguous__`, `${prefix}-attr:${setName}:__dup_member__`, `${prefix}-attr:${setName}:Description`];
        checkThreeWay('missing-set-change', key, `ambiguous/duplicate set ${setKey}`, jArr(bS?.rawHashes), jArr(oS?.rawHashes), jArr(tS?.rawHashes), jArr(mS?.rawHashes), dupHints, entOpts);
        continue;
      }
      checkThreeWay('missing-set-change', key, `${setKey}.Description`, bS?.desc, oS?.desc, tS?.desc, mS?.desc, [`${prefix}-attr:${setName}:Description`], entOpts);
      if (prefix === 'qset') {
        checkThreeWay('missing-set-change', key, `${setKey}.MethodOfMeasurement`, bS?.method, oS?.method, tS?.method, mS?.method, [`${prefix}-attr:${setName}:MethodOfMeasurement`], entOpts);
      }
      const memberNames = new Set([
        ...(bS?.members.keys() ?? []),
        ...(oS?.members.keys() ?? []),
        ...(tS?.members.keys() ?? []),
        ...(mS?.members.keys() ?? []),
      ]);
      const setDeletedByOneSide = !oS || !tS;
      for (const mName of memberNames) {
        const hints = setDeletedByOneSide
          ? [`${prefix}:${setName}:${mName}`, `${prefix}-attr:${setName}:Description`, `${prefix}-attr:${setName}:MethodOfMeasurement`]
          : [`${prefix}:${setName}:${mName}`];
        checkThreeWay('missing-set-change', key, `${setKey}.${mName}`, bS?.members.get(mName), oS?.members.get(mName), tS?.members.get(mName), mS?.members.get(mName), hints, entOpts);
      }
    }

    // 2b. Predefined property sets (`IfcDoorLiningProperties`, etc.).
    const predTypes = new Set([
      ...(base.predefinedSets.get(key)?.keys() ?? []),
      ...(ours.predefinedSets.get(key)?.keys() ?? []),
      ...(theirs.predefinedSets.get(key)?.keys() ?? []),
      ...(merged.predefinedSets.get(key)?.keys() ?? []),
    ]);
    for (const defType of predTypes) {
      checkThreeWay(
        'missing-set-change', key, `predefined ${defType}`,
        jArr(base.predefinedSets.get(key)?.get(defType)), jArr(ours.predefinedSets.get(key)?.get(defType)),
        jArr(theirs.predefinedSets.get(key)?.get(defType)), jArr(merged.predefinedSets.get(key)?.get(defType)),
        [`psetdef:${defType}`], entOpts,
      );
    }

    // 3. Spatial/feature/type/material/classification relations separately + IFCRELNESTS LIST order.
    const checkLink = (label: string, bV: string | undefined, oV: string | undefined, tV: string | undefined, mV: string | undefined, hint: string) => {
      if (warnedOursOnlyOnResolveTheirs && oV !== undefined && !merged.entities.has(oV) && mV === undefined) return;
      checkThreeWay('missing-relation-change', key, label, bV, oV, tV, mV, [hint], entOpts);
    };
    checkLink('containedIn', base.containedIn.get(key), ours.containedIn.get(key), theirs.containedIn.get(key), merged.containedIn.get(key), 'inherit:containedIn');
    checkLink('aggregatedBy', base.aggregatedBy.get(key), ours.aggregatedBy.get(key), theirs.aggregatedBy.get(key), merged.aggregatedBy.get(key), 'inherit:aggregatedBy');
    checkLink('nestedIn', base.nestedIn.get(key), ours.nestedIn.get(key), theirs.nestedIn.get(key), merged.nestedIn.get(key), 'inherit:nestedIn');
    checkLink('voidsHost', base.voidsHost.get(key), ours.voidsHost.get(key), theirs.voidsHost.get(key), merged.voidsHost.get(key), 'inherit:voidsHost');
    checkLink('projectsHost', base.projectsHost.get(key), ours.projectsHost.get(key), theirs.projectsHost.get(key), merged.projectsHost.get(key), 'inherit:projectsHost');
    checkLink('fillsOpening', base.fillsOpening.get(key), ours.fillsOpening.get(key), theirs.fillsOpening.get(key), merged.fillsOpening.get(key), 'inherit:fillsOpening');
    checkLink('typeOf', base.typeOf.get(key), ours.typeOf.get(key), theirs.typeOf.get(key), merged.typeOf.get(key), 'type-assignment');
    checkThreeWay('missing-relation-change', key, 'materials', jArr(base.materials.get(key)), jArr(ours.materials.get(key)), jArr(theirs.materials.get(key)), jArr(merged.materials.get(key)), ['material'], entOpts);
    checkThreeWay('missing-relation-change', key, 'classifications', jArr(base.classifications.get(key)), jArr(ours.classifications.get(key)), jArr(theirs.classifications.get(key)), jArr(merged.classifications.get(key)), [], { ...entOpts, matchClass: true, skipUnresolvedOursCheck: true });
    if (base.nestedOrder.has(key) || ours.nestedOrder.has(key) || theirs.nestedOrder.has(key) || merged.nestedOrder.has(key)) {
      const [bN, oN, tN, mN] = [base.nestedOrder.get(key), ours.nestedOrder.get(key), theirs.nestedOrder.get(key), merged.nestedOrder.get(key)];
      const isUnresolvedOrder = matchesConflictCoverage(unresolved, key, ['nested-order']);
      const isResolvedOrder = matchesConflictCoverage(resolved, key, ['nested-order']);
      if ((isResolvedOrder && !isUnresolvedOrder) || (isUnresolvedOrder && input.resolve === undefined && !unresolved.entities.has(key))) {
        const chosen = isResolvedOrder && input.resolve === 'theirs' ? (tN ?? []) : (oN ?? []);
        const actual = mN ?? [];
        const [actualSet, chosenSet] = [new Set(actual), new Set(chosen)];
        if (JSON.stringify(actual.filter((k) => chosenSet.has(k))) !== JSON.stringify(chosen.filter((k) => actualSet.has(k)))) {
          violations.push({ code: 'missing-list-order', entityKey: key, detail: `${isUnresolvedOrder ? 'unresolved conflict' : `--resolve ${input.resolve ?? 'ours'}`} relative order mismatch on IfcRelNests.RelatedObjects` });
        }
      } else {
        checkThreeWay('missing-list-order', key, 'IfcRelNests.RelatedObjects order', jArr(bN), jArr(oN), jArr(tN), jArr(mN), ['nested-order'], entOpts);
      }
    }
  }

  // 4. Per-record unindexed `IFCREL*` (`I1`, `I2`, `V4`), indexed rel `Name`/`Description`, georef, contexts, and loose records.
  const survivingEntityKeys = new Set<string>(merged.entities.keys());
  const allUnindexedKeys = new Set([
    ...base.unindexedRelRecords.keys(),
    ...ours.unindexedRelRecords.keys(),
    ...theirs.unindexedRelRecords.keys(),
    ...merged.unindexedRelRecords.keys(),
  ]);
  for (const relKey of allUnindexedKeys) {
    const [bList, oList, tList, mList] = [
      base.unindexedRelRecords.get(relKey),
      ours.unindexedRelRecords.get(relKey),
      theirs.unindexedRelRecords.get(relKey),
      merged.unindexedRelRecords.get(relKey),
    ];
    const sample = (mList ?? tList ?? oList ?? bList)![0];
    const [bS, oS, tS, mS] = [
      jArr(bList?.map((r) => r.sig).sort()),
      jArr(oList?.map((r) => r.sig).sort()),
      jArr(tList?.map((r) => r.sig).sort()),
      jArr(mList?.map((r) => r.sig).sort()),
    ];
    const modelKeys = [sample.componentKey];
    if (
      input.resolve === 'theirs' &&
      tS === undefined &&
      oList && oList.length > 0 &&
      !matchesConflictCoverage(unresolved, sample.relType, [], modelKeys) &&
      matchesConflictCoverage(resolved, sample.relType, [], modelKeys)
    ) {
      const scrubbed = oList
        .map((r) => scrubUnindexedRelSignature(r.record, ours.hashCtx, survivingEntityKeys))
        .filter((s): s is string => s !== undefined)
        .sort();
      const expected = jArr(scrubbed);
      if (mS !== expected) {
        violations.push({
          code: 'missing-relation-change',
          entityKey: sample.relType,
          detail: `--resolve theirs mismatch on ${sample.componentKey} (expected ${expected ?? '<absent>'}, got ${mS ?? '<absent>'})`,
        });
      }
      continue;
    }
    checkThreeWay('missing-relation-change', sample.relType, sample.componentKey, bS, oS, tS, mS, [], { modelKeys });
  }
  const checkedEndpointsByGuid = new Set<string>();
  for (const [relGuid, mEntry] of merged.indexedRelAttrsByGuid) {
    const [bEntry, oEntry, tEntry] = [base.indexedRelAttrsByGuid.get(relGuid), ours.indexedRelAttrsByGuid.get(relGuid), theirs.indexedRelAttrsByGuid.get(relGuid)];
    if (!bEntry && !oEntry && !tEntry) continue;
    checkedEndpointsByGuid.add(mEntry.endpointKey);
    const bA = bEntry?.attrs;
    checkThreeWay('missing-rel-attr-change', mEntry.relType, `${mEntry.relType}(${relGuid}) Name/Description`, bA, oEntry?.attrs ?? bA, tEntry?.attrs ?? bA, mEntry.attrs, [], { modelKeys: [`rel-attr:${mEntry.relType}`] });
  }
  for (const [ep, mAttrs] of merged.indexedRelAttrs) {
    if (checkedEndpointsByGuid.has(ep)) continue;
    const relType = ep.slice(0, ep.indexOf('('));
    const [bAttrs, oAttrs, tAttrs] = [base.indexedRelAttrs.get(ep), ours.indexedRelAttrs.get(ep), theirs.indexedRelAttrs.get(ep)];
    const tNonDefault = tAttrs?.some((a) => a !== '$|$') ?? false;
    const oNonDefault = oAttrs?.some((a) => a !== '$|$') ?? false;
    if (!tNonDefault && !oNonDefault) continue;
    if (bAttrs && oAttrs && tAttrs) {
      checkThreeWay('missing-rel-attr-change', relType, `${ep} Name/Description`, jArr(bAttrs), jArr(oAttrs), jArr(tAttrs), jArr(mAttrs), [], { modelKeys: [`rel-attr:${relType}`] });
    } else if (!bAttrs && !oAttrs && tAttrs && tNonDefault) {
      checkThreeWay('missing-rel-attr-change', relType, `${ep} Name/Description`, undefined, undefined, jArr(tAttrs), jArr(mAttrs), [], { modelKeys: [`rel-attr:${relType}`] });
    } else if (!bAttrs && oAttrs && !tAttrs && oNonDefault) {
      checkThreeWay('missing-rel-attr-change', relType, `${ep} Name/Description`, undefined, jArr(oAttrs), undefined, jArr(mAttrs), [], { modelKeys: [`rel-attr:${relType}`] });
    }
  }
  checkThreeWay('missing-relation-change', 'IfcProject', 'georeferencing', jArr(base.georef), jArr(ours.georef), jArr(theirs.georef), jArr(merged.georef), [], { modelKeys: ['georef'] });
  for (const ctxKey of new Set([...base.contexts.keys(), ...ours.contexts.keys(), ...theirs.contexts.keys(), ...merged.contexts.keys()])) {
    checkThreeWay('missing-attribute-change', 'IfcProject', `context:${ctxKey}`, jArr(base.contexts.get(ctxKey)), jArr(ours.contexts.get(ctxKey)), jArr(theirs.contexts.get(ctxKey)), jArr(merged.contexts.get(ctxKey)), [], { modelKeys: [`context:${ctxKey}`] });
  }
  for (const looseType of new Set([...base.looseRecords.keys(), ...ours.looseRecords.keys(), ...theirs.looseRecords.keys(), ...merged.looseRecords.keys()])) {
    checkThreeWay('missing-attribute-change', 'IfcProject', `loose ${looseType}`, jArr(base.looseRecords.get(looseType)), jArr(ours.looseRecords.get(looseType)), jArr(theirs.looseRecords.get(looseType)), jArr(merged.looseRecords.get(looseType)), [], { modelKeys: [`records:${looseType}`, `attached:${looseType}`] });
  }

  return violations;
}
