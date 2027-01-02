/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** One product of the file to the `input` cells of its row, by the profile. */

import { exactDecimal, withSign } from './decimal.js';
import { shown } from '../param/finding.js';
import { Findings, firstOf, type Budget } from './findings.js';
import { own } from '../param/json-input.js';
import { AXES_READING, placeKey, type Axis, type Feature, type Profile, type ProfileClass } from './profile.js';
import type { XEntry, XFeature, XProduct } from './xchange.js';

/** A cell of an `input` column, as a data package writes it. */
export type Cell = null | boolean | number | { q: string; u: string } | { enum: string; member: string };

/** What the row needs to know of an input. */
export interface InputType { type: unknown }

export interface RowValues {
  cells: Record<string, Cell>;
  problems: Findings;
  notes: Findings;
  /** The readings this row needs and the user has not accepted. */
  asks: string[];
  /** The classification the row was read from. */
  entry?: XEntry;
}

export interface RowContext {
  profile: Profile;
  inputs: Readonly<Record<string, InputType>>;
  /** The ids of the readings that the user has accepted. */
  accepted: ReadonlySet<string>;
  /** For the notes. */
  budget: Budget;
}

export function readRow(product: XProduct, context: RowContext): RowValues {
  const { profile, accepted } = context;
  const row: RowValues = { cells: {}, problems: product.faults, notes: new Findings(context.budget), asks: [] };
  for (const reading of profile.readings) {
    if (reading.refuseUnlessAccepted && !reading.confirmed && !accepted.has(reading.id)) ask(row, reading.id, reading.reading, product.path);
  }
  const entry = theEntry(product, profile, row);
  if (!entry) return row;
  row.entry = entry;
  const found = features(entry, profile, row);
  for (const feature of profile.features) {
    for (const input of inputsOf(feature)) row.cells[input] = null;
    const given = found.get(`${feature.classOf} ${placeKey(feature)}`);
    if (given) convert(row, feature, given, context);
  }
  applyConditions(row, profile, found);
  for (const feature of profile.features) {
    const given = found.get(`${feature.classOf} ${placeKey(feature)}`);
    // Count only the final note. A provisional zero could itself be past the report limit.
    if (feature.type === 'number') {
      const cell = row.cells[feature.to];
      if (cell === 0 || (cell && typeof cell === 'object' && 'q' in cell && cell.q === '0')) {
        row.notes.add({ code: 'zeroKept', path: given?.path, message: `${placeKey(feature)} is zero, which is a possible value, and is taken over` });
      }
    }
    if (!feature.required) continue;
    // A code checked against an accept list fills no cell.
    const present = feature.to === undefined
      ? given?.values.EtimValueCode !== undefined
      : inputsOf(feature).every((id) => row.cells[id] !== null);
    if (present) continue;
    // A value that was refused has its own message.
    if (given && row.problems.has(({ path = '' }) => path === given.path || path.startsWith(`${given.path}/`))) continue;
    row.problems.add({ code: 'required', path: given?.path ?? entry.path, message: `${placeKey(feature)} is needed and has no value` });
  }
  return row;
}

function ask(row: RowValues, id: string, reading: string, path: string): void {
  row.asks.push(id);
  row.problems.add({ code: 'reading', path, message: `ETIM does not settle this: ${reading} If it holds for these products, import again with --accept ${id}` });
}

function inputsOf(feature: Feature): string[] {
  if (feature.to === undefined) return [];
  return typeof feature.to === 'string' ? [feature.to] : Object.values(feature.to).filter((id) => id !== undefined);
}

/** The one classification of the product in both classes, each in a version the profile knows. No other one is dropped without a word. */
function theEntry(product: XProduct, profile: Profile, row: RowValues): XEntry | undefined {
  const knows = (known: ProfileClass, given?: { code: string; version?: string }) => given?.code === known.code && given.version !== undefined
    && (given.version === known.version || known.alsoAccepted.includes(given.version));
  const refuse = (code: string, path: string, message: string): undefined => { row.problems.add({ code, path, message }); };
  const { entries } = product;
  const both = entries.filter((e) => e.product?.code === profile.product.code && e.modelling?.code === profile.modelling.code);
  if (both.length === 0) {
    const has = entries.length === 0 ? 'the product has none' : `the product has ${entries.map(named).join('; ')}`;
    return refuse('class', product.path, `no classification names both ${profile.product.code} and ${profile.modelling.code}: ${has}`);
  }
  const right = both.filter((e) => knows(profile.product, e.product) && knows(profile.modelling, e.modelling));
  if (right.length === 0) {
    const versions = (known: ProfileClass) => [known.version, ...known.alsoAccepted].join(' or ');
    return refuse('classVersion', both[0]!.path, `the profile reads ${profile.product.code} in version ${versions(profile.product)} and ${profile.modelling.code} in version ${versions(profile.modelling)}, and the file has ${both.map(named).join('; ')}`);
  }
  // Two that speak of one class are not merged, also when they do not contradict each other.
  const speaking = entries.filter((e) => knows(profile.product, e.product) || knows(profile.modelling, e.modelling));
  if (speaking.length > 1) {
    return refuse('classTwice', speaking[1]!.path, `more than one classification speaks of the class, and nothing says which one counts: ${speaking.map((e) => `${named(e)} at ${e.path}`).join('; ')}`);
  }
  const entry = right[0]!;
  for (const other of entries) if (other !== entry) row.notes.add({ code: 'classNotRead', path: other.path, message: `the classification as ${named(other)} is not read` });
  if (entry.product!.version !== profile.product.version) {
    row.notes.add({ code: 'classVersion', path: entry.path, message: `${profile.product.code} is read in version ${entry.product!.version}, and the profile is written for version ${profile.product.version}` });
  }
  return entry;
}

function named({ product, modelling }: XEntry): string {
  const one = (c: { code: string; version?: string } | undefined) => (c === undefined ? [] : [`${c.code || 'no class'} version ${c.version ?? 'none'}`]);
  return [...one(product), ...one(modelling)].join(' with ');
}

/** The features of the entry that the profile maps, each once, by class and place. */
function features(entry: XEntry, profile: Profile, row: RowValues): Map<string, XFeature> {
  const mapped = new Set(profile.features.map((f) => `${f.classOf} ${placeKey(f)}`));
  const ignored = new Map(profile.ignored.map((f) => [`${f.classOf} ${placeKey(f)}`, f.reason]));
  const found = new Map<string, XFeature>();
  const seen = new Set<string>();
  const unread: string[] = [];
  const take = (classOf: 'product' | 'modelling', feature: XFeature, portCode?: string) => {
    const place = placeKey({ portCode, feature: feature.code });
    const key = `${classOf} ${place}`;
    if (seen.has(key)) {
      row.problems.add({ code: 'featureTwice', path: feature.path, message: `${place} is there twice` });
      return;
    }
    seen.add(key);
    if (mapped.has(key)) found.set(key, feature);
    else if (ignored.has(key)) row.notes.add({ code: 'ignored', path: feature.path, message: `${place} is left out. ${ignored.get(key)}` });
    else if (classOf === 'modelling' || profile.otherProductFeatures === 'refuse') row.problems.add({ code: 'featureUnknown', path: feature.path, message: `the profile does not know ${place}` });
    else unread.push(place);
  };
  for (const feature of entry.features) take('product', feature);
  // One note for all of them: a product can have many, and what was changed must not get lost among them.
  if (unread.length > 0) row.notes.add({ code: 'notImported', path: `${entry.path}/EtimFeatures`, message: `${unread.length} features are not imported: ${firstOf(unread)}` });
  const ports = new Set<string>();
  for (const port of entry.ports) {
    if (ports.has(port.code)) row.problems.add({ code: 'portTwice', path: port.path, message: `port ${port.code} is there twice` });
    ports.add(port.code);
    if (port.connectionType !== undefined) row.notes.add({ code: 'notImported', path: port.path, message: `the connection type ${port.connectionType} of port ${port.code} is not imported` });
    for (const feature of port.features) take('modelling', feature, port.code);
  }
  return found;
}

const MEMBERS: Readonly<Record<Feature['type'], readonly string[]>> = {
  number: ['EtimValueNumeric'],
  logical: ['EtimValueLogical'],
  value: ['EtimValueCode'],
  range: ['EtimValueRangeLower', 'EtimValueRangeUpper'],
  coordinate: ['EtimValueCoordinateX', 'EtimValueCoordinateY', 'EtimValueCoordinateZ'],
};

function convert(row: RowValues, feature: Feature, given: XFeature, context: RowContext): void {
  const place = placeKey(feature);
  const { path } = given;
  const problem = (code: string, message: string) => { row.problems.add({ code, path, message: `${place} ${message}` }); };
  const note = (code: string, message: string) => { row.notes.add({ code, path, message: `${place} ${message}` }); };
  if (given.details) note('notImported', 'has a text about its value, which is not imported');
  const names = Object.keys(given.values);
  if (names.length === 0 && !given.matrix) {
    note('noValue', given.reasonNoValue === undefined ? 'has no value' : `has no value, for the reason ${given.reasonNoValue}`);
    return;
  }
  const members = MEMBERS[feature.type];
  if (given.matrix || given.reasonNoValue !== undefined || names.length !== members.length || !members.every((m) => names.includes(m))) {
    const also = [...names, ...(given.matrix ? ['EtimValueMatrix'] : []), ...(given.reasonNoValue === undefined ? [] : ['ReasonNoValue'])];
    problem('valueType', `is a ${feature.type} and needs ${members.join(', ')}; the file has ${also.join(', ')}`);
    return;
  }
  const decimal = (i: number) => exactDecimal(given.values[members[i]!] as string);
  const set = (input: string, value: string) => {
    const cell = quantity(value, 'unit' in feature ? feature.unit : undefined, own(context.inputs, input)?.type);
    if (cell === undefined) problem('notWhole', `is ${value}, and ${input} takes a whole number`);
    else row.cells[input] = cell;
  };
  switch (feature.type) {
    case 'logical':
      row.cells[feature.to] = given.values.EtimValueLogical as boolean;
      return;
    case 'value': {
      const code = given.values.EtimValueCode as string;
      if (feature.to === undefined) {
        if (!feature.accept.includes(code)) problem('valueCode', `has the value ${code}, which the definition does not support`);
        return;
      }
      const member = own(feature.values, code);
      const type = own(context.inputs, feature.to)?.type as { enum: string };
      if (member === undefined) problem('valueCode', `has the value ${code}, which the definition does not support`);
      else row.cells[feature.to] = { enum: type.enum, member };
      return;
    }
    case 'number': {
      const value = decimal(0);
      if (value === '0' && feature.zeroIsUndefined) return note('zero', 'is zero and read as not stated');
      return set(feature.to, value);
    }
    case 'range':
      (['min', 'max'] as const).forEach((end, i) => {
        const input = feature.to[end];
        const value = decimal(i);
        if (value === '0' && feature.zeroIsUndefined === 'eachEnd') note('zero', `has the ${end === 'min' ? 'lower' : 'upper'} end zero, which is read as not stated`);
        else if (input !== undefined) set(input, value);
        else note('notImported', `has the ${end === 'min' ? 'lower' : 'upper'} end ${value}, which fills no input`);
      });
      return;
    case 'coordinate': {
      const point: Record<Axis, string> = { x: decimal(0), y: decimal(1), z: decimal(2) };
      if (Object.values(point).every((v) => v === '0')) return note('zero', 'has three zeros and is read as not stated');
      const { axes, modelling } = context.profile;
      const open = feature.refuseUnlessAccepted.filter((a) => point[a] !== '0' && !axes[definitionAxis(axes, a)].confirmed);
      const reading = (['x', 'y', 'z'] as const).map((a) => `${a} = ${axes[a].sign === -1 ? '-' : ''}${axes[a].from.toUpperCase()}`).join(', ');
      if (open.length > 0 && !context.accepted.has(AXES_READING)) {
        return ask(row, AXES_READING, `the point ${place} is read as ${reading}, and here ${open.join(' and ')} is not zero.`, path);
      }
      for (const a of ['x', 'y', 'z'] as const) {
        const input = feature.to[a];
        const value = withSign(point[axes[a].from], axes[a].sign);
        if (input !== undefined) set(input, value);
        else if (value !== '0') note('notImported', `has ${a} ${value}, which fills no input`);
      }
      if (Object.values(axes).some((a) => !a.confirmed)) note('unconfirmed', `is read as ${reading}, which is not confirmed for ${modelling.code}`);
    }
  }
}

function definitionAxis(axes: Profile['axes'], from: Axis): Axis {
  return (['x', 'y', 'z'] as const).find((a) => axes[a].from === from)!;
}

/** The cell of a number, or nothing when the input takes whole numbers and this is none. */
function quantity(value: string, unit: string | undefined, type: unknown): Cell | undefined {
  if (type !== 'integer') return { q: value, u: unit ?? '1' };
  const number = Number(value);
  return !value.includes('.') && Number.isSafeInteger(number) ? number : undefined;
}

/** Drops each value that does not count for this product, such as the bolt holes of a thread. */
function applyConditions(row: RowValues, profile: Profile, found: Map<string, XFeature>): void {
  const stated = { ...row.cells };
  for (const feature of profile.features) {
    if (!feature.onlyWhen) continue;
    const other = own(stated, feature.onlyWhen.input);
    if (other === null || other === undefined) continue;
    const value = typeof other === 'object' && 'member' in other ? other.member : other;
    if (feature.onlyWhen.is.some((v) => v === value)) continue;
    for (const input of inputsOf(feature)) {
      const cell = row.cells[input];
      row.cells[input] = null;
      const path = found.get(`${feature.classOf} ${placeKey(feature)}`)?.path;
      if (cell === null || cell === undefined) continue;
      row.notes.add({ code: 'condition', path, message: `${placeKey(feature)} is left out: it counts only when ${feature.onlyWhen.input} is ${feature.onlyWhen.is.map((v) => shown(v)).join(' or ')}` });
    }
  }
}
