/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Checks over whole populations: entity WHERE rules, UNIQUE rules, global RULEs and GlobalId format. */

import { attr } from '../runtime/access.js';
import type { EntityInstance } from '../runtime/instance.js';
import { same, uniqueTupleBucket } from '../runtime/compare.js';
import { logical, violated } from '../runtime/logic.js';
import type { Model } from '../runtime/model.js';
import { UNKNOWN } from '../runtime/values.js';
import type { ValidationFinding } from './findings.js';
import { guard } from './guard.js';

/** For a caller that needs only some rules, or also the UNKNOWN results, which are no violation and so no finding. */
export interface RuleHooks {
  /** Whether to evaluate `Owner.Label`, or for a global rule its name. */
  applies?: (rule: string) => boolean;
  unknown?: (rule: string, instance?: number, entity?: string) => void;
}

export function checkEntityRules(m: Model, out: ValidationFinding[], include?: (entity: string) => boolean, hooks: RuleHooks = {}): number {
  let evaluations = 0;
  for (const id of m.ids()) {
    const inst = m.get(id);
    if (!inst || (include && !include(inst.entity.name))) continue;
    for (const { declaredBy, rule } of inst.entity.rules) {
      const ruleId = `${declaredBy}.${rule.label}`;
      if (hooks.applies && !hooks.applies(ruleId)) continue;
      evaluations++;
      const result = guard(out, ruleId, id, inst.entity.name, () => rule.check(inst, m));
      if (result.ok && violated(result.value)) {
        out.push({ category: 'entity_rule', rule: ruleId, instance: id, entity: inst.entity.name, message: rule.source });
      } else if (result.ok && hooks.unknown && logical(result.value) === UNKNOWN) hooks.unknown(ruleId, id, inst.entity.name);
    }
  }
  return evaluations;
}

export function checkGlobalRules(m: Model, out: ValidationFinding[], hooks: RuleHooks = {}): number {
  let evaluations = 0;
  for (const rule of m.schema.rules.global) {
    if (hooks.applies && !hooks.applies(rule.name)) continue;
    const failed = new Set<string>();
    guard(out, rule.name, undefined, undefined, () => {
      const results = rule.run(m, (label, check) => {
        const result = guard(out, `${rule.name}.${label}`, undefined, undefined, check);
        evaluations++;
        if (!result.ok) failed.add(label);
        return [label, result.ok ? result.value : undefined];
      });
      for (const [label, value] of results) {
        if (hooks.unknown && !failed.has(label) && logical(value) === UNKNOWN) hooks.unknown(`${rule.name}.${label}`);
        if (!violated(value)) continue;
        const source = rule.rules.find((r) => r.label === label)?.source ?? label;
        out.push({ category: 'global_rule', rule: `${rule.name}.${label}`, message: `${source} is FALSE for the population of ${rule.appliesTo.join(', ')}` });
      }
      return undefined;
    });
  }
  return evaluations;
}

/** UNIQUE rules: within the population of the declaring entity, no two instances share the attribute value tuple. */
export function checkUniqueRules(m: Model, out: ValidationFinding[]): void {
  for (const entity of m.schema.entities.values()) {
    for (const unique of entity.meta.unique ?? []) {
      const rule = `${entity.name}.${unique.label}`;
      const seen = new Map<string, EntityInstance | EntityInstance[]>();
      const attributes = unique.attributes.map(attribute => {
        const name = attribute.toUpperCase();
        if (name.startsWith('SELF\\')) {
          const [group, field] = name.slice(5).split('.');
          return { name: field, group };
        }
        const slot = entity.slot(name);
        const group = slot?.k === 'explicit' ? slot.attribute.declaredBy.toUpperCase() : entity.upper;
        return { name, group };
      });
      for (const inst of m.population(entity.name)) {
        const result = guard(out, rule, inst.id, inst.entity.name, () =>
          attributes.map(({ name, group }) => attr(inst, name, group)));
        if (!result.ok || result.value.includes(undefined)) continue;
        const tuple = result.value;
        const key = uniqueTupleBucket(tuple);
        const bucket = seen.get(key);
        if (!bucket) {
          seen.set(key, inst);
          continue;
        }
        // Keep the first instance alone until a collision. Model attributes and derived results
        // are cached, so distinct scalar keys need no retained copies of their tuples.
        const matches = (prior: EntityInstance) => attributes.every(({ name, group }, i) =>
          same(tuple[i], attr(prior, name, group)) === true);
        const candidates = Array.isArray(bucket) ? bucket : [bucket];
        const first = candidates.find(matches);
        // Even a duplicate may match a later peer that the bucket's first instance cannot match.
        candidates.push(inst);
        if (candidates !== bucket) seen.set(key, candidates);
        if (!first) continue;
        out.push({
          category: 'unique_rule', rule, instance: inst.id, entity: inst.entity.name,
          attribute: `${entity.name}.${unique.attributes.join(', ')}`,
          message: `${unique.attributes.join(', ')} must be unique; also used by #${first.id}`,
        });
      }
    }
  }
}

const GLOBAL_ID_LENGTH = 22;

/** What keeps `text` from being an IfcGloballyUniqueId, or `undefined` when its form is valid. Characters are counted as code points. */
function globalIdProblem(text: string): string | undefined {
  const characters = [...text];
  if (characters.length !== GLOBAL_ID_LENGTH) {
    return `GlobalId is ${characters.length} character${characters.length === 1 ? '' : 's'} long; it must be exactly ${GLOBAL_ID_LENGTH}`;
  }
  const foreign = characters.find(c => !/^[0-9A-Za-z_$]$/.test(c));
  if (foreign !== undefined) {
    return `GlobalId contains ${JSON.stringify(foreign)}, which is outside the IFC base64 alphabet (0-9, A-Z, a-z, _ and $)`;
  }
  // 22 characters of 6 bits hold 132 bits for a 128-bit id, so the leading one has only its low 2 bits to use.
  if (!'0123'.includes(characters[0])) {
    return `GlobalId starts with "${characters[0]}"; the first character carries only 2 bits, so it must be 0, 1, 2 or 3`;
  }
  return undefined;
}

/** Report each GlobalId string whose form is invalid, once, with the first problem found. */
export function checkGlobalIds(m: Model, out: ValidationFinding[]): void {
  for (const id of m.ids()) {
    const inst = m.get(id);
    if (!inst) continue;
    const slot = inst.entity.slots.get('GLOBALID');
    const value = slot?.k === 'explicit' ? inst.attributes[slot.index] : undefined;
    const message = typeof value === 'string' ? globalIdProblem(value) : undefined;
    if (message === undefined) continue;
    const entity = inst.entity.name;
    out.push({ category: 'schema', rule: 'guid-format', instance: id, entity, attribute: `${entity}.GlobalId`, message });
  }
}
