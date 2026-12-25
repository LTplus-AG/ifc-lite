/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { normalizeModelTagName, type ModelTag, type RuleBlock, type RuleSetFile } from '@ifc-lite/rules';
import { flowError } from './flow-refusals';

/** Visit the native AST locations that hold model tags. Subject names,
 * property values and model fingerprints are never candidates for remapping. */
function visitTagLists(file: RuleSetFile, visit: (ids: string[]) => void): void {
  const block = (value: RuleBlock) => {
    for (const group of value.groups) {
      for (const rule of group.rules) {
        if (rule.kind === 'modelTag') visit(rule.tagIds);
      }
    }
  };
  if (file.targets?.modelTagIds) visit(file.targets.modelTagIds);
  for (const rule of file.rules) {
    block(rule.applicability);
    const requirement = rule.requirement;
    switch (requirement.kind) {
      case 'element': block(requirement.block); break;
      case 'aggregate':
        if (requirement.groupBy?.universe) block(requirement.groupBy.universe);
        break;
      case 'unique': case 'compare': case 'unit': break;
      default: {
        const unknown: never = requirement;
        throw flowError('requirement', { kind: String(unknown) });
      }
    }
  }
}

/** Unique native tag references, preserving source appearance order. */
export function collectRuleTagIds(file: RuleSetFile): string[] {
  const ids = new Set<string>();
  visitTagLists(file, (list) => { for (const id of list) ids.add(id); });
  return [...ids];
}

/** Resolve imported tag identities by explicitly supplied names. Defined local
 * IDs remain valid without a mapping. Unknown references fail closed, including
 * negative tag predicates that would otherwise silently broaden applicability. */
export function remapRuleTags(
  ruleSet: RuleSetFile,
  bindings: Readonly<Record<string, string>>,
  vocabulary: ReadonlyMap<string, ModelTag>,
): RuleSetFile {
  const replacements = new Map<string, string>();
  for (const oldId of collectRuleTagIds(ruleSet)) {
    if (!Object.hasOwn(bindings, oldId)) {
      if (!vocabulary.has(oldId)) throw flowError('tag.unmapped', { tag: oldId });
      replacements.set(oldId, oldId);
      continue;
    }
    const name = bindings[oldId];
    const normalized = normalizeModelTagName(name);
    const matches = [...vocabulary].filter(([, tag]) => normalizeModelTagName(tag.name) === normalized);
    if (!normalized || matches.length === 0) throw flowError('tag.missing', { tag: name });
    if (matches.length > 1) throw flowError('tag.ambiguous', { tag: name });
    replacements.set(oldId, matches[0][0]);
  }
  const cloned = structuredClone(ruleSet);
  visitTagLists(cloned, (ids) => {
    for (let index = 0; index < ids.length; index++) {
      const mapped = replacements.get(ids[index]);
      if (mapped === undefined) throw flowError('tag.unmapped', { tag: ids[index] });
      ids[index] = mapped;
    }
  });
  return cloned;
}
