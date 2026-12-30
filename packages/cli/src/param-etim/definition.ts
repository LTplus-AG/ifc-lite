/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The definition the rows are for: its fit with the profile, and the copy a maker gets of a reference definition. */

import { plain } from '../param/finding.js';
import { InputError, isObject, own, type JsonObject } from '../param/json-input.js';
import { inputSchema } from '../param-batch/schemas.js';
import type { Feature, Profile } from './profile.js';

export interface DefinitionFacts {
  id: string;
  version: string;
  language: string;
  manufacturer?: string;
  /** The package family of the one catalogue table. */
  catalog: string;
  inputs: Record<string, JsonObject>;
}

export const DOC_ID = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*(?:\/[a-z0-9][a-z0-9-]*)+$/;
export const NAMESPACE = /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/;

/** The members the importer reads. Whether the rest is a definition is for the evaluator to say. */
export function readDefinition(value: unknown, name: string): { json: JsonObject; facts: DefinitionFacts } {
  const fail = (what: string): never => { throw new InputError(`${name}: ${plain(what)}`); };
  if (!isObject(value) || value.kind !== 'definition') return fail('is not an ifcx-param definition');
  const text = (key: string): string => (typeof value[key] === 'string' ? value[key] : fail(`${key} is missing`));
  const tables = Object.values(isObject(value.tables) ? value.tables : {}).filter((t): t is JsonObject => isObject(t) && typeof t.catalog === 'string');
  if (tables.length !== 1) fail(`needs one table with a catalog, and has ${tables.length}`);
  const inputs: Record<string, JsonObject> = {};
  for (const [id, input] of Object.entries(isObject(value.inputs) ? value.inputs : {})) inputs[id] = isObject(input) ? input : fail(`the input ${id} is not an object`);
  return {
    json: value,
    facts: {
      id: text('id'), version: text('version'), language: text('language'),
      ...(typeof value.manufacturer === 'string' ? { manufacturer: value.manufacturer } : {}),
      catalog: tables[0]!.catalog as string,
      inputs,
    },
  };
}

/** Refuses a profile written for other inputs: its values would land in the wrong ones. */
export function checkFit(definition: JsonObject, facts: DefinitionFacts, profile: Profile): void {
  const faults: string[] = [];
  const classification = Array.isArray(definition.classification) ? definition.classification.filter(isObject) : [];
  for (const known of [profile.product, profile.modelling]) {
    if (!classification.some((c) => c.code === known.code && c.version === known.version && c.uri === known.uri)) faults.push(`the definition is not classified as ${known.code} version ${known.version}`);
  }
  const enums = isObject(definition.enums) ? definition.enums : {};
  const filled = new Set(profile.notInClass);
  for (const id of profile.notInClass) {
    if (own(facts.inputs, id)?.optional !== true) faults.push(`${id} is no optional input`);
  }
  for (const feature of profile.features) {
    for (const [part, id] of targets(feature)) {
      if (filled.has(id)) faults.push(`the profile fills ${id} twice`);
      filled.add(id);
      const input = own(facts.inputs, id);
      if (!input) faults.push(`${feature.feature} fills ${id}, which is no input`);
      else faults.push(...inputFaults(feature, part, id, input, enums));
    }
  }
  for (const id of Object.keys(facts.inputs)) if (!filled.has(id)) faults.push(`the profile does not name the input ${id}`);
  for (const { feature, onlyWhen } of profile.features) if (onlyWhen && !filled.has(onlyWhen.input)) faults.push(`${feature} depends on ${onlyWhen.input}, which is no input`);
  if (faults.length > 0) throw new InputError(`the profile does not fit the definition ${facts.id}:\n  ${faults.map(plain).join('\n  ')}`);
}

function targets(feature: Feature): [string | undefined, string][] {
  if (feature.to === undefined) return [];
  if (typeof feature.to === 'string') return [[undefined, feature.to]];
  return Object.entries(feature.to).filter((e): e is [string, string] => e[1] !== undefined);
}

function inputFaults(feature: Feature, part: string | undefined, id: string, input: JsonObject, enums: JsonObject): string[] {
  const faults: string[] = [];
  const differs = (what: string) => faults.push(`${feature.feature} and the input ${id} have another ${what}`);
  if (input.uri !== feature.uri) differs('uri');
  if ((input.portCode ?? '0') !== (feature.portCode ?? '0')) differs('port code');
  if (input.part !== part) differs('part');
  if (feature.required !== (input.default !== undefined)) faults.push(`${id} ${feature.required ? 'has no default, and' : 'has a default, and'} ${feature.feature} is ${feature.required ? '' : 'not '}required`);
  const enumName = isObject(input.type) && typeof input.type.enum === 'string' ? input.type.enum : undefined;
  const dataType = inputSchema(input.type)?.value.dataType;
  const kind = enumName !== undefined ? 'value' : dataType === 'Boolean' ? 'logical'
    : dataType === 'Real' || dataType === 'Integer' ? 'number' : undefined;
  const wants = feature.type === 'range' || feature.type === 'coordinate' ? 'number' : feature.type;
  if (kind !== wants) differs('type');
  else if (kind === 'number' && (!('unit' in feature) ? undefined : feature.unit) !== input.displayUnit) differs('unit');
  else if (feature.type === 'value' && feature.to !== undefined) {
    const members = Array.isArray(enums[enumName!]) ? (enums[enumName!] as unknown[]).filter(isObject) : [];
    for (const [code, member] of Object.entries(feature.values)) {
      if (!members.some((m) => m.id === member && m.code === code)) faults.push(`${enumName} has no member ${member} with the code ${code}`);
    }
  }
  return faults;
}

export interface CopyOptions {
  id: string;
  uri: string;
  manufacturer: string;
  licence: string;
  outputGrant: string;
  /** Takes the place of the example namespace in property keys. */
  namespace: string;
}

const EXAMPLE_KEY = 'org.example::prop::';

/** What a reference definition says about its invented products, and what the copy says instead. */
const OPENING: Readonly<Record<string, readonly [string, (from: string) => string]>> = {
  en: ['Reference definition with invented products, not tested on real manufacturer data.', (from) => `Made from the reference definition ${from}, which was not tested on real manufacturer data.`],
  de: ['Referenzdefinition mit erfundenen Produkten, nicht an echten Herstellerdaten geprüft.', (from) => `Erstellt aus der Referenzdefinition ${from}, die nicht an echten Herstellerdaten geprüft ist.`],
};

/** The maker's copy of a reference definition. The inputs, the geometry and the checks stay as they are. */
export function copyDefinition(definition: JsonObject, options: CopyOptions): { json: JsonObject; unchangedTexts: string[] } {
  const from = `${String(definition.id)}@${String(definition.version)}`;
  const copy = renameKeys(definition, options.namespace) as JsonObject;
  copy.id = options.id;
  copy.uri = options.uri;
  copy.manufacturer = options.manufacturer;
  copy.licence = options.licence;
  copy.outputGrant = options.outputGrant;
  for (const table of Object.values(copy.tables as JsonObject)) if (isObject(table) && typeof table.catalog === 'string') table.catalog = `${options.id}-catalog`;
  const unchangedTexts: string[] = [];
  const description = isObject(copy.description) ? copy.description : {};
  for (const [language, text] of Object.entries(description)) {
    const opening = own(OPENING, language);
    if (opening && typeof text === 'string' && text.startsWith(opening[0])) description[language] = opening[1](from) + text.slice(opening[0].length);
    else unchangedTexts.push(language);
  }
  return { json: copy, unchangedTexts };
}

function renameKeys(value: unknown, namespace: string): unknown {
  if (Array.isArray(value)) return value.map((v) => renameKeys(v, namespace));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [
    key.startsWith(EXAMPLE_KEY) ? `${namespace}::prop::${key.slice(EXAMPLE_KEY.length)}` : key, renameKeys(v, namespace),
  ]));
}
