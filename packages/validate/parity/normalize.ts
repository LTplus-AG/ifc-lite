/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Maps IfcOpenShell findings and ours onto one key space: `rule` plus the instance it is about. */

import type { SchemaRuntime, ValidationFinding } from '../src/index.js';

export interface OracleFinding {
  type: string | null;
  instance: number | null;
  valueAttribute?: string;
  instanceText?: string | null;
  attribute: string | null;
  message: string;
}

export interface Keyed {
  rule: string;
  instance?: number;
  valueAttribute?: string;
  otherInstance?: number;
}

const last = (attribute: string | null | undefined) => (attribute ?? '').split('.').pop()!.toLowerCase();

function soleAttributeOwner(schema: SchemaRuntime, concrete: string, name: string): string | undefined {
  const entity = schema.entity(concrete);
  if (!entity) return undefined;
  const slots = new Set([...entity.slots]
    .filter(([key]) => key.split('.').at(-1)?.toLowerCase() === name.toLowerCase())
    .map(([, slot]) => slot));
  if (slots.size !== 1) return undefined;
  const [slot] = slots;
  if (slot.k === 'explicit') return slot.attribute.declaredBy;
  if (slot.k === 'inverse') {
    if (!('declaredBy' in slot.inverse)) return undefined;
    const owner = slot.inverse.declaredBy;
    return typeof owner === 'string' ? owner : undefined;
  }
  return slot.owner;
}

function attributeKey(attribute: string | null | undefined, concrete?: string | null, schema?: SchemaRuntime): string {
  const value = attribute?.toLowerCase() ?? '?';
  const owner = concrete?.toLowerCase();
  const separator = value.lastIndexOf('.');
  if (separator < 0 || !owner) return value;
  const qualifiedOwner = value.slice(0, separator);
  const name = value.slice(separator + 1);
  if (qualifiedOwner === owner) {
    return !schema || soleAttributeOwner(schema, concrete!, name) ? name : value;
  }
  return schema && soleAttributeOwner(schema, concrete!, name)?.toLowerCase() === qualifiedOwner ? name : value;
}

function oracleEntity(f: OracleFinding): string | undefined {
  return /^#\d+\s*=\s*(\w+)/.exec(f.instanceText ?? '')?.[1];
}

/** The oracle identifies a population rule by its declaration, without a WHERE label. */
function globalName(rule: string): string {
  return rule.split('.', 1)[0].toLowerCase();
}

export function oracleKey(f: OracleFinding, concrete?: string, schema?: SchemaRuntime): Keyed {
  const instance = f.instance ?? undefined;
  const entity = oracleEntity(f) ?? concrete;
  const msg = f.message;
  switch (f.type) {
    case 'entity_rule':
    case 'simpletype_rule':
    case 'global_rule':
      // IfcOpenShell labels execution exceptions as rule findings too. Match only
      // the concrete exception diagnostics emitted by the pinned engine.
      if (/\nViolated by:\n\s+(?:Attribute not set|'indeterminate_type' object is not callable|unhashable type: 'indeterminate_type')[ \t]*(?:\r?\n|$)/.test(msg)) {
        const name = f.attribute ?? '?';
        return { rule: `evaluation-error:${f.type === 'global_rule' ? globalName(name) : name.toLowerCase()}`, instance };
      }
      if (f.type === 'global_rule') return { rule: `global:${globalName(f.attribute ?? '?')}` };
      return { rule: (f.attribute ?? '?').toLowerCase(), instance, valueAttribute: f.type === 'simpletype_rule' ? attributeKey(f.valueAttribute, entity, schema) : undefined };
  }
  if (msg.startsWith('Attribute not optional')) return { rule: `not-optional:${last(f.attribute)}`, instance };
  if (msg.startsWith('Attribute is derived in subtype')) return { rule: `derived-in-subtype:${last(f.attribute)}`, instance };
  if (/^Entity \w+ is abstract/.test(msg)) return { rule: 'abstract', instance };
  if (msg.startsWith('With inverse:')) return { rule: `inverse-cardinality:${attributeKey(f.attribute, entity, schema)}`, instance };
  if (msg.startsWith('With attribute:') || msg.startsWith('Invalid attribute value')) return { rule: `invalid-type:${last(f.attribute)}`, instance };
  const unique = /Rule (Ifc\w+\.UR\d+)/.exec(msg);
  if (unique) return { rule: `unique:${unique[1].toLowerCase()}`, instance: instance ?? idFromOnInstance(msg), otherInstance: recordId(/Violated by:\s+#(\d+)=/, msg) };
  if (msg.includes('IfcGloballyUniqueId base64')) return { rule: 'guid-format', instance: instance ?? idFromOnInstance(msg) };
  if (/^An enumeration literal '.*' is not valid for type/.test(msg)) return { rule: `invalid-type:${last(f.attribute) || '?'}`, instance };
  if (/^Expected \d+ attribute values, found \d+/.test(msg)) return { rule: 'attribute-count', instance };
  const header = /For instance:\s+(FILE_\w+)\([\s\S]*Attribute '(\w+)' has invalid type/.exec(msg);
  if (header) return { rule: `header:${header[1].toLowerCase()}.${header[2].toLowerCase()}` };
  return { rule: `schema-other:${msg.split('\n')[0].slice(0, 80).toLowerCase()}`, instance };
}

function idFromOnInstance(msg: string): number | undefined {
  return recordId(/On instance:\s+#(\d+)=/, msg);
}

function recordId(pattern: RegExp, msg: string): number | undefined {
  const m = pattern.exec(msg);
  return m ? Number(m[1]) : undefined;
}

export function ourKey(f: ValidationFinding, schema?: SchemaRuntime): Keyed {
  const instance = f.instance;
  switch (f.category) {
    case 'entity_rule':
    case 'simpletype_rule':
      return { rule: f.rule.toLowerCase(), instance, valueAttribute: f.category === 'simpletype_rule' ? attributeKey(f.attribute, f.entity, schema) : undefined };
    case 'global_rule':
      return { rule: `global:${globalName(f.rule)}` };
    case 'unique_rule':
      return { rule: `unique:${f.rule.toLowerCase()}`, instance, otherInstance: recordId(/also used by #(\d+)/, f.message) };
    case 'header':
      return { rule: `header:${f.rule.toLowerCase()}` };
    case 'evaluation_error':
      // Only global rule guards run without an instance. Keep entity and type labels intact.
      return { rule: `evaluation-error:${instance === undefined ? globalName(f.rule) : f.rule.toLowerCase()}`, instance };
    case 'schema':
      switch (f.rule) {
        case 'inverse-cardinality':
          return { rule: `${f.rule}:${attributeKey(f.attribute, f.entity, schema)}`, instance };
        case 'not-optional': case 'derived-in-subtype': case 'invalid-type':
          return { rule: `${f.rule}:${last(f.attribute)}`, instance };
        case 'invalid-derived-marker':
          return { rule: `invalid-type:${last(f.attribute)}`, instance };
        default:
          return { rule: f.rule, instance };
      }
  }
}

export const keyString = (k: Keyed) => {
  // A UNIQUE collision concerns both instances. The oracle may enumerate them in either order.
  const ids = k.instance !== undefined && k.otherInstance !== undefined
    ? [k.instance, k.otherInstance].sort((a, b) => a - b).join(',')
    : k.instance ?? '';
  return `${k.rule}|${ids}${k.valueAttribute ? `|${k.valueAttribute}` : ''}`;
};

/** Does a finding key (`rule|instance`) hit a corpus target such as `IfcWall.CorrectPredefinedType` or `not-optional`? */
export function hitsTarget(key: string, target: string): boolean {
  const rule = key.split('|')[0];
  if (rule.startsWith('evaluation-error:')) return false;
  const t = target.toLowerCase();
  return rule === t || rule.startsWith(`${t}:`) || rule.endsWith(`:${t}`);
}

/** The rule family a key belongs to, for per-rule tables (`not-optional:globalid` -> `not-optional`). */
export function ruleFamily(rule: string): string {
  const colon = rule.indexOf(':');
  if (colon < 0) return rule;
  const head = rule.slice(0, colon);
  return ['global', 'unique', 'header', 'evaluation-error'].includes(head) ? rule : head;
}
