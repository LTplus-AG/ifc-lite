/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the parameter panel shows of a definition: its inputs with their units, limits and choices, in stored form. */

import { fromSi, isQuantity, isUnit, SI_UNIT, toSi } from './quantity.js';

/** A value as a node stores it: SI numbers, enum member ids, `{ref}` for a material. Undefined is unset. */
export type StoredValue = number | boolean | string | Readonly<Record<string, unknown>>;
export type Values = Readonly<Record<string, StoredValue | undefined>>;
export type Localised = Readonly<Record<string, string>>;

export interface PanelOption { value: StoredValue; label: Localised | string }

export interface PanelInput {
  id: string;
  label?: Localised;
  description?: Localised;
  /** `reference`: a material, a slot or another value that names something outside the panel. */
  kind: 'quantity' | 'integer' | 'choice' | 'boolean' | 'text' | 'reference';
  /** The unit it is shown and typed in; none for a plain number. */
  unit?: string;
  options?: readonly PanelOption[];
  /** Limits and step as decimals in `unit`. */
  min?: string;
  max?: string;
  step?: string;
  /** May be left unset. */
  optional: boolean;
  /** The default in stored form. */
  fallback?: StoredValue;
  scope: 'type' | 'instance';
  group?: string;
  order: number;
}

export interface PanelCheck { id: string; severity: 'error' | 'warning'; message?: Localised; reads: ReadonlySet<string> }

export interface PanelDefinition {
  id: string;
  version: string;
  inputs: readonly PanelInput[];
  checks: readonly PanelCheck[];
  tables: Readonly<Record<string, unknown>>;
}

export function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : undefined;
}

/** The entry of a localised text for a language, then for its base language, English, and any. */
export function localised(text: Localised | undefined, locale: string): string | undefined {
  if (!text) return undefined;
  const base = locale.split('-')[0];
  const key = [locale, base].find((tag) => Object.hasOwn(text, tag))
    ?? Object.keys(text).find((tag) => tag.split('-')[0] === base)
    ?? (Object.hasOwn(text, 'en') ? 'en' : Object.keys(text)[0]);
  return key === undefined ? undefined : text[key];
}

const isText = (value: unknown): value is Localised =>
  record(value) !== undefined && Object.values(value as object).every((entry) => typeof entry === 'string');
const textOf = (value: unknown) => (isText(value) ? value : undefined);

/** A typed literal of a definition or a table cell in stored form. */
export function storedOf(literal: unknown): StoredValue | undefined {
  if (typeof literal === 'number' || typeof literal === 'boolean' || typeof literal === 'string') return literal;
  if (isQuantity(literal)) return toSi(literal);
  const value = record(literal);
  if (typeof value?.member === 'string') return value.member;
  return value;
}

/** The unit a definition wants a quantity shown in, or the one its own literals use. */
function unitOf(input: Readonly<Record<string, unknown>>, type: string): string {
  const literals = [input.displayUnit, input.default, input.step, ...[input.range, input.allowed].flat()];
  for (const literal of literals) {
    const unit = isQuantity(literal) ? literal.u : literal;
    if (typeof unit === 'string' && isUnit(unit)) return unit;
  }
  return SI_UNIT[type];
}

function inputOf(id: string, declaration: Readonly<Record<string, unknown>>, enums: Readonly<Record<string, unknown>> | undefined): PanelInput {
  const { type } = declaration;
  const ui = record(declaration.ui);
  const common = {
    id, label: textOf(declaration.label), description: textOf(declaration.description),
    optional: declaration.optional === true,
    ...(declaration.default === undefined ? {} : { fallback: storedOf(declaration.default) }),
    scope: declaration.scope === 'instance' ? 'instance' as const : 'type' as const,
    ...(typeof ui?.group === 'string' ? { group: ui.group } : {}),
    order: typeof ui?.order === 'number' ? ui.order : Infinity,
  };
  const enumName = record(type)?.enum;
  if (typeof enumName === 'string') {
    const members = enums && Object.hasOwn(enums, enumName) ? enums[enumName] : undefined;
    const options = (Array.isArray(members) ? members : []).flatMap((member: unknown): PanelOption[] => {
      const value = record(member);
      return typeof value?.id === 'string' ? [{ value: value.id, label: textOf(value.label) ?? value.id }] : [];
    });
    return { ...common, kind: 'choice', options };
  }
  if (type === 'boolean') return { ...common, kind: 'boolean' };
  if (type === 'string') return { ...common, kind: 'text' };
  const quantity = typeof type === 'string' && Object.hasOwn(SI_UNIT, type);
  if (!quantity && type !== 'integer') return { ...common, kind: 'reference' };
  const unit = quantity ? unitOf(declaration, type) : '1';
  const shown = (literal: unknown): string | undefined => {
    const value = storedOf(literal);
    return typeof value === 'number' ? fromSi(value, unit) : undefined;
  };
  const [min, max] = Array.isArray(declaration.range) ? declaration.range.map(shown) : [];
  const step = shown(declaration.step);
  const allowed = Array.isArray(declaration.allowed) ? declaration.allowed.flatMap((literal: unknown): PanelOption[] => {
    const value = storedOf(literal);
    return typeof value === 'number' ? [{ value, label: shown(literal)! }] : [];
  }) : undefined;
  return {
    ...common, kind: allowed ? 'choice' : quantity ? 'quantity' : 'integer',
    ...(unit === '1' ? {} : { unit }), ...(allowed ? { options: allowed } : {}),
    ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }), ...(step === undefined ? {} : { step }),
  };
}

/** The names an expression refers to. A lambda's own parameter is one of them; it only matters if an input has its name. */
function references(expression: unknown, found = new Set<string>()): Set<string> {
  const node = record(expression);
  if (!node || !Array.isArray(node.args)) return found;
  if (node.op === 'ref' && typeof node.args[0] === 'string') found.add(node.args[0]);
  else for (const arg of node.args) references(arg, found);
  return found;
}

/** Reads a canonical definition. The file's reader has checked it against its digest. */
export function readDefinition(json: string): PanelDefinition {
  const doc = record(JSON.parse(json));
  if (typeof doc?.id !== 'string' || typeof doc.version !== 'string') throw new Error('The definition has no id and version');
  const enums = record(doc.enums);
  const declared = Object.entries(record(doc.inputs) ?? {});
  const derived = record(doc.derived) ?? {};
  const inputIds = new Set(declared.map(([id]) => id));
  /** The inputs an expression depends on, through derived values too. */
  const readsOf = (expression: unknown): ReadonlySet<string> => {
    const seen = references(expression);
    for (const name of seen) {
      if (!inputIds.has(name) && Object.hasOwn(derived, name)) references(record(derived[name])?.expr, seen);
    }
    return new Set([...seen].filter((name) => inputIds.has(name)));
  };
  return {
    id: doc.id, version: doc.version, tables: record(doc.tables) ?? {},
    inputs: declared.map(([id, input]) => inputOf(id, record(input) ?? {}, enums))
      .sort((a, b) => a.order === b.order ? (a.id < b.id ? -1 : 1) : a.order - b.order),
    checks: Object.entries(record(doc.checks) ?? {}).map(([id, value]) => {
      const check = record(value);
      return { id, severity: check?.severity === 'warning' ? 'warning' : 'error', message: textOf(check?.message), reads: readsOf(check?.expr) };
    }),
  };
}

/** The value an evaluation uses for an input: the stated one or the default. */
export function resolved(input: PanelInput, values: Values): StoredValue | undefined {
  return values[input.id] ?? input.fallback;
}

export function sameValue(a: StoredValue | undefined, b: StoredValue | undefined): boolean {
  return a === b || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));
}

/** Inputs by group, in the order of their first input; those without a group come last. */
export function grouped(inputs: readonly PanelInput[]): { group?: string; inputs: PanelInput[] }[] {
  const groups = new Map<string | undefined, PanelInput[]>();
  for (const input of inputs) {
    const list = groups.get(input.group);
    if (list) list.push(input);
    else groups.set(input.group, [input]);
  }
  return [...groups].sort(([a], [b]) => Number(a === undefined) - Number(b === undefined))
    .map(([group, list]) => ({ ...(group === undefined ? {} : { group }), inputs: list }));
}
