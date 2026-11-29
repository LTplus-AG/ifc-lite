/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Checks over whole populations: entity WHERE rules, UNIQUE rules, global RULEs and GlobalId format. */

import { attr } from '../runtime/access.js';
import { same } from '../runtime/compare.js';
import { violated } from '../runtime/logic.js';
import type { Model } from '../runtime/model.js';
import type { Value } from '../runtime/values.js';
import type { ValidationFinding } from './findings.js';
import { guard } from './guard.js';

export function checkEntityRules(m: Model, out: ValidationFinding[], include?: (entity: string) => boolean): number {
  let evaluations = 0;
  for (const id of m.ids()) {
    const inst = m.get(id);
    if (!inst || (include && !include(inst.entity.name))) continue;
    for (const { declaredBy, rule } of inst.entity.rules) {
      evaluations++;
      const ruleId = `${declaredBy}.${rule.label}`;
      const result = guard(out, ruleId, id, inst.entity.name, () => rule.check(inst, m));
      if (result.ok && violated(result.value)) {
        out.push({ category: 'entity_rule', rule: ruleId, instance: id, entity: inst.entity.name, message: rule.source });
      }
    }
  }
  return evaluations;
}

export function checkGlobalRules(m: Model, out: ValidationFinding[]): void {
  for (const rule of m.schema.rules.global) {
    guard(out, rule.name, undefined, undefined, () => {
      const results = rule.run(m, (label, check) => {
        const result = guard(out, `${rule.name}.${label}`, undefined, undefined, check);
        return [label, result.ok ? result.value : undefined];
      });
      for (const [label, value] of results) {
        if (!violated(value)) continue;
        const source = rule.rules.find((r) => r.label === label)?.source ?? label;
        out.push({ category: 'global_rule', rule: `${rule.name}.${label}`, message: `${source} is FALSE for the population of ${rule.appliesTo.join(', ')}` });
      }
      return undefined;
    });
  }
}

/** UNIQUE rules: within the population of the declaring entity, no two instances share the attribute value tuple. */
export function checkUniqueRules(m: Model, out: ValidationFinding[]): void {
  for (const entity of m.schema.entities.values()) {
    for (const unique of entity.meta.unique ?? []) {
      const rule = `${entity.name}.${unique.label}`;
      const seen: { id: number; tuple: Value[] }[] = [];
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
        const first = seen.find(prior => tuple.every((value, i) => same(value, prior.tuple[i]) === true));
        // Equality can depend on the peer's concrete type. A duplicate can still match a later value
        // that its own predecessor does not match.
        seen.push({ id: inst.id, tuple });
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

const GUID_CHARS = /^[0-9A-Za-z_$]{22}$/;

/** IfcGloballyUniqueId content: 22 characters of the IFC base64 alphabet encoding 128 bits (first character 0-3). */
export function checkGlobalIds(m: Model, out: ValidationFinding[]): void {
  for (const id of m.ids()) {
    const inst = m.get(id);
    const slot = inst?.entity.slots.get('GLOBALID');
    if (!inst || slot?.k !== 'explicit') continue;
    const v = inst.attributes[slot.index];
    if (typeof v !== 'string') continue;
    const problem = v.length !== 22
      ? 'Guid length should be 22 characters.'
      : !'0123'.includes(v[0])
        ? 'Guid first character must be either a 0, 1, 2, or 3.'
        : !GUID_CHARS.test(v)
          ? 'Guid contains invalid characters.'
          : undefined;
    if (problem) out.push({ category: 'schema', rule: 'guid-format', instance: id, entity: inst.entity.name, attribute: `${inst.entity.name}.GlobalId`, message: problem });
  }
}
