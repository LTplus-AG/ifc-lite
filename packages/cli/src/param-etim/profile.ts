/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The importer profile of an ETIM class, format `ifcx-param-etim-profile/0`: which feature fills
 * which input, in which unit, and which readings of ETIM the user has to accept. The profiles of
 * the reference definitions are in the `reference/profiles` folder of LTplus-AG/ifcx-param.
 */

import { InputError, isObject, own, type JsonObject } from '../param/json-input.js';

export type Axis = 'x' | 'y' | 'z';
const AXES: readonly Axis[] = ['x', 'y', 'z'];

export interface ProfileClass { code: string; version: string; uri: string; alsoAccepted: string[] }
export interface ProfileAxis { from: Axis; sign: 1 | -1; confirmed: boolean; note: string }
export interface Reading { id: string; reading: string; confirmed: boolean; refuseUnlessAccepted: boolean; note: string }
export interface Condition { input: string; is: (string | boolean)[] }

interface Place { classOf: 'product' | 'modelling'; portCode?: string; feature: string; uri: string }
interface FeatureBase extends Place { required: boolean; onlyWhen?: Condition }
export type Feature = FeatureBase & (
  | { type: 'number'; to: string; unit?: string; zeroIsUndefined: boolean }
  | { type: 'logical'; to: string }
  | { type: 'value'; to: string; values: Record<string, string> }
  | { type: 'value'; accept: string[]; to?: undefined }
  | { type: 'range'; to: { min?: string; max?: string }; unit?: string; zeroIsUndefined: 'eachEnd' | false }
  /** `to` names the axes of the definition, `refuseUnlessAccepted` those of the class. */
  | { type: 'coordinate'; to: Partial<Record<Axis, string>>; unit?: string; refuseUnlessAccepted: Axis[] }
);

export interface Profile {
  product: ProfileClass;
  modelling: ProfileClass;
  axes: Record<Axis, ProfileAxis>;
  readings: Reading[];
  features: Feature[];
  ignored: (Place & { reason: string })[];
  otherProductFeatures: 'report' | 'refuse';
  /** Inputs that no feature of the class states. */
  notInClass: string[];
}

/** The answer that lets coordinates with an unconfirmed axis pass. */
export const AXES_READING = 'axes';

class Reader {
  constructor(private readonly name: string) {}

  fail(at: string, what: string): never {
    throw new InputError(`${this.name}: ${at} ${what}`);
  }
  object(value: unknown, at: string): JsonObject {
    return isObject(value) ? value : this.fail(at, 'is not an object');
  }
  list(value: unknown, at: string): unknown[] {
    return Array.isArray(value) ? value : this.fail(at, 'is not a list');
  }
  text(value: unknown, at: string, pattern = /./): string {
    return typeof value === 'string' && pattern.test(value) ? value : this.fail(at, 'is missing or has another form');
  }
  flag(value: unknown, at: string): boolean {
    return typeof value === 'boolean' ? value : this.fail(at, 'is neither true nor false');
  }
  /** No member that this version does not know: it could change what the rest means. */
  only(value: JsonObject, at: string, names: readonly string[]): void {
    const other = Object.keys(value).find((key) => !names.includes(key));
    if (other !== undefined) this.fail(`${at}/${other}`, 'is not known to this version');
  }
}

const FORMAT = 'ifcx-param-etim-profile/0';
const FEATURE = /^EF[0-9]{6}$/;
const VALUE = /^EV[0-9]{6}$/;
const VERSION = /^[1-9][0-9]*$/;

export function parseProfile(value: unknown, name: string): Profile {
  const read = new Reader(name);
  const root = read.object(value, 'the profile');
  if (root.format !== FORMAT) read.fail('/format', `is not ${FORMAT}`);
  read.only(root, '', ['format', 'status', 'note', 'definition', 'dictionary', 'classes', 'axes', 'origin', 'readings', 'features', 'ignored', 'otherFeatures', 'notInClass']);
  const classes = read.object(root.classes, '/classes');
  read.only(classes, '/classes', ['product', 'modelling']);
  const others = read.object(root.otherFeatures, '/otherFeatures');
  read.only(others, '/otherFeatures', ['product', 'modelling']);
  if (others.modelling !== 'refuse') read.fail('/otherFeatures/modelling', 'is not refuse');
  const otherProductFeatures = others.product === 'refuse' || others.product === 'report' ? others.product
    : read.fail('/otherFeatures/product', 'is neither report nor refuse');
  const axes = read.object(root.axes, '/axes');
  read.only(axes, '/axes', AXES);
  const notInClass = root.notInClass === undefined ? undefined : read.object(root.notInClass, '/notInClass');
  if (notInClass) read.only(notInClass, '/notInClass', ['inputs', 'note']);
  const profile: Profile = {
    product: classOf(read, classes.product, '/classes/product', /^EC[0-9]{6}$/),
    modelling: classOf(read, classes.modelling, '/classes/modelling', /^MC[0-9]{6}$/),
    axes: { x: axis(read, axes.x, '/axes/x'), y: axis(read, axes.y, '/axes/y'), z: axis(read, axes.z, '/axes/z') },
    readings: read.list(root.readings, '/readings').map((r, i) => reading(read, r, `/readings/${i}`)),
    features: read.list(root.features, '/features').map((f, i) => feature(read, f, `/features/${i}`)),
    ignored: read.list(root.ignored ?? [], '/ignored').map((f, i) => {
      const at = `/ignored/${i}`;
      const entry = read.object(f, at);
      read.only(entry, at, ['classOf', 'portCode', 'feature', 'uri', 'reason']);
      return { ...place(read, entry, at), reason: read.text(entry.reason, `${at}/reason`) };
    }),
    otherProductFeatures,
    notInClass: notInClass ? Object.keys(read.object(notInClass.inputs, '/notInClass/inputs')) : [],
  };
  if (new Set(AXES.map((a) => profile.axes[a].from)).size !== 3) read.fail('/axes', 'names one axis of the class twice');
  // An accepted reading counts for one version of the modelling class.
  if (profile.modelling.alsoAccepted.length > 0) read.fail('/classes/modelling/alsoAccepted', 'is not supported');
  const ids = profile.readings.map((r) => r.id);
  if (new Set(ids).size !== ids.length || ids.includes(AXES_READING)) read.fail('/readings', `has an id twice, or the id ${AXES_READING}, which stands for the axes`);
  const places = [...profile.features, ...profile.ignored].map(placeKey);
  const twice = places.find((key, i) => places.indexOf(key) !== i);
  if (twice !== undefined) read.fail('/features', `names ${twice} twice`);
  return profile;
}

/** Where a class files a feature. */
export function placeKey({ portCode, feature }: { portCode?: string; feature: string }): string {
  return portCode === undefined ? feature : `${feature} at port ${portCode}`;
}

function classOf(read: Reader, value: unknown, at: string, code: RegExp): ProfileClass {
  const entry = read.object(value, at);
  read.only(entry, at, ['code', 'version', 'uri', 'alsoAccepted', 'note']);
  return {
    code: read.text(entry.code, `${at}/code`, code),
    version: read.text(entry.version, `${at}/version`, VERSION),
    uri: read.text(entry.uri, `${at}/uri`),
    alsoAccepted: read.list(entry.alsoAccepted ?? [], `${at}/alsoAccepted`).map((v) => read.text(v, `${at}/alsoAccepted`, VERSION)),
  };
}

function axis(read: Reader, value: unknown, at: string): ProfileAxis {
  const entry = read.object(value, at);
  read.only(entry, at, ['from', 'sign', 'confirmed', 'source', 'note']);
  if (entry.sign !== 1 && entry.sign !== -1) read.fail(`${at}/sign`, 'is neither 1 nor -1');
  return { from: axisName(read, entry.from, `${at}/from`), sign: entry.sign, confirmed: read.flag(entry.confirmed, `${at}/confirmed`), note: read.text(entry.note, `${at}/note`) };
}

function axisName(read: Reader, value: unknown, at: string): Axis {
  return AXES.find((a) => a === value) ?? read.fail(at, 'is not x, y or z');
}

function reading(read: Reader, value: unknown, at: string): Reading {
  const entry = read.object(value, at);
  read.only(entry, at, ['id', 'reading', 'confirmed', 'refuseUnlessAccepted', 'source', 'note']);
  return {
    id: read.text(entry.id, `${at}/id`, /^[A-Za-z][A-Za-z0-9]*$/),
    reading: read.text(entry.reading, `${at}/reading`),
    confirmed: read.flag(entry.confirmed, `${at}/confirmed`),
    refuseUnlessAccepted: read.flag(entry.refuseUnlessAccepted, `${at}/refuseUnlessAccepted`),
    note: read.text(entry.note, `${at}/note`),
  };
}

function place(read: Reader, entry: JsonObject, at: string): Place {
  const base = { feature: read.text(entry.feature, `${at}/feature`, FEATURE), uri: read.text(entry.uri, `${at}/uri`) };
  if (entry.classOf === 'product') {
    if (entry.portCode !== undefined) read.fail(`${at}/portCode`, 'does not belong to a product class');
    return { classOf: 'product', ...base };
  }
  if (entry.classOf !== 'modelling') read.fail(`${at}/classOf`, 'is neither product nor modelling');
  return { classOf: 'modelling', portCode: read.text(entry.portCode, `${at}/portCode`, /^(?:0|[1-9][0-9]*)$/), ...base };
}

function feature(read: Reader, value: unknown, at: string): Feature {
  const entry = read.object(value, at);
  const kinds: Record<string, string[]> = {
    number: ['to', 'unit', 'zeroIsUndefined'], logical: ['to'], value: ['to', 'values', 'accept'],
    range: ['to', 'unit', 'zeroIsUndefined'], coordinate: ['to', 'unit', 'zeroIsUndefined', 'refuseUnlessAccepted'],
  };
  const type = read.text(entry.type, `${at}/type`);
  read.only(entry, at, ['classOf', 'portCode', 'feature', 'uri', 'type', 'required', 'onlyWhen', 'note', ...(own(kinds, type) ?? read.fail(`${at}/type`, 'is not known to this version'))]);
  const base: FeatureBase = { ...place(read, entry, at), required: read.flag(entry.required, `${at}/required`) };
  if (entry.onlyWhen !== undefined) {
    const when = read.object(entry.onlyWhen, `${at}/onlyWhen`);
    read.only(when, `${at}/onlyWhen`, ['input', 'is']);
    const is = read.list(when.is, `${at}/onlyWhen/is`).map((v) => (typeof v === 'boolean' ? v : read.text(v, `${at}/onlyWhen/is`)));
    base.onlyWhen = { input: read.text(when.input, `${at}/onlyWhen/input`), is };
  }
  const unit = entry.unit === undefined ? {} : { unit: read.text(entry.unit, `${at}/unit`) };
  const parts = <K extends string>(names: readonly K[]): Partial<Record<K, string>> => {
    const to = read.object(entry.to, `${at}/to`);
    read.only(to, `${at}/to`, names);
    if (Object.keys(to).length === 0) read.fail(`${at}/to`, 'names no input');
    const out: Partial<Record<K, string>> = {};
    for (const part of names) if (to[part] !== undefined) out[part] = read.text(to[part], `${at}/to/${part}`);
    return out;
  };
  switch (type) {
    case 'number':
      return { ...base, ...unit, type, to: read.text(entry.to, `${at}/to`), zeroIsUndefined: read.flag(entry.zeroIsUndefined, `${at}/zeroIsUndefined`) };
    case 'logical':
      return { ...base, type, to: read.text(entry.to, `${at}/to`) };
    case 'range': {
      const zero = entry.zeroIsUndefined;
      if (zero !== 'eachEnd' && zero !== false) read.fail(`${at}/zeroIsUndefined`, 'is neither eachEnd nor false');
      return { ...base, ...unit, type, to: parts(['min', 'max']), zeroIsUndefined: zero };
    }
    case 'coordinate':
      if (entry.zeroIsUndefined !== 'allParts') read.fail(`${at}/zeroIsUndefined`, 'is not allParts');
      return { ...base, ...unit, type, to: parts(AXES), refuseUnlessAccepted: read.list(entry.refuseUnlessAccepted, `${at}/refuseUnlessAccepted`).map((a) => axisName(read, a, `${at}/refuseUnlessAccepted`)) };
    default: {
      if (entry.accept !== undefined) {
        if (entry.to !== undefined || entry.values !== undefined) read.fail(at, 'has accept beside to or values');
        return { ...base, type: 'value', accept: read.list(entry.accept, `${at}/accept`).map((v) => read.text(v, `${at}/accept`, VALUE)) };
      }
      const values = Object.entries(read.object(entry.values, `${at}/values`)).map(([code, member]) =>
        [read.text(code, `${at}/values`, VALUE), read.text(member, `${at}/values/${code}`)] as const);
      return { ...base, type: 'value', to: read.text(entry.to, `${at}/to`), values: Object.fromEntries(values) };
    }
  }
}

/** The reading of the axes in one sentence, `x = X, y = -Y, z = Z`, with what is known about each. */
export function axesReading(profile: Profile): Reading {
  const parts = AXES.map((a) => `${a} = ${profile.axes[a].sign === -1 ? '-' : ''}${profile.axes[a].from.toUpperCase()}`);
  const open = AXES.filter((a) => !profile.axes[a].confirmed);
  return {
    id: AXES_READING,
    reading: `A point of ${profile.modelling.code} is read as ${parts.join(', ')}.`,
    confirmed: open.length === 0,
    refuseUnlessAccepted: true,
    note: open.map((a) => profile.axes[a].note).join(' '),
  };
}
