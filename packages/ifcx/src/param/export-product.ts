/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a node says about its product besides its values: catalog entry, classification, ports and materials. */

import { ATTR, type ComposedNode } from '../types.js';
import type { Report } from './export-meshes.js';
import type { ExportAccessory, ExportCatalog, ExportClassification, ExportMaterial, ExportPort } from './export-scene-types.js';
import { isKnownRelease, PARAM_DERIVED, paramRecord, sha256Digest } from './inputs-hash.js';
import { jcsCanonicalBytes, JcsError } from './jcs.js';

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const byKey = <T>([a]: readonly [string, T], [b]: readonly [string, T]): number => (a < b ? -1 : a > b ? 1 : 0);

/** Reads the members of a record and reports those that are not of their type or that no reader knows. */
class MemberReader {
  private readonly lost: string[] = [];
  private readonly left: Set<string>;

  constructor(private readonly record: Record<string, unknown>) {
    this.left = new Set(Object.keys(record));
  }

  text(key: string): string | undefined {
    this.left.delete(key);
    const value = this.record[key];
    if (value !== undefined && typeof value !== 'string') this.lost.push(key);
    return text(value);
  }

  /** Texts by language tag. */
  localised(key: string): ExportCatalog['text'] {
    const entries = this.entries(key);
    this.lost.push(...entries.filter(([, value]) => typeof value !== 'string').map(([tag]) => `${key} ${tag}`));
    return entries.filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  }

  entries(key: string): [string, unknown][] {
    this.left.delete(key);
    const value = this.record[key];
    if (value !== undefined && !paramRecord(value)) this.lost.push(key);
    return Object.entries(paramRecord(value) ?? {}).sort(byKey);
  }

  /** Report what was not read, except for the members that say how the file was made. */
  finish(report: Report, what: string, known: readonly string[] = []): void {
    const others = [...this.lost, ...[...this.left].filter(key => !known.includes(key))].sort();
    if (others.length) report('notMapped', `Not written of ${what}: ${others.join(', ')}`);
  }
}

const CATALOG_TEXTS = ['manufacturer', 'uri', 'articleNumber', 'gtin', 'gln', 'status', 'successor', 'validFrom', 'validTo'] as const;

export function readCatalog(node: ComposedNode, report: Report): ExportCatalog {
  const stored = node.attributes.get('ifcxparam::catalog');
  const record = paramRecord(stored);
  if (stored !== undefined && !record) report('notMapped', 'The catalog entry cannot be read');
  const entry = new MemberReader(record ?? {});
  const accessories = entry.entries('accessories').flatMap(([id, value]): ExportAccessory[] => {
    // A slash separates the parts of a role, and two entities would share a GlobalId.
    const accessory = id.includes('/') ? undefined : paramRecord(value);
    if (!accessory) {
      report('notMapped', `Accessory ${id} has no usable id or no fields`);
      return [];
    }
    const members = new MemberReader(accessory);
    const read = { id, articleNumber: members.text('articleNumber'), gtin: members.text('gtin'), text: members.localised('text') };
    members.finish(report, `accessory ${id}`);
    return [read];
  });
  const texts = Object.fromEntries(CATALOG_TEXTS.map(key => [key, entry.text(key)])) as Pick<ExportCatalog, (typeof CATALOG_TEXTS)[number]>;
  const catalog = { ...texts, text: entry.localised('text'), disclaimer: entry.localised('disclaimer'), accessories };
  // The pin of the catalog, which the values were read from.
  entry.finish(report, 'the catalog entry', ['package', 'digest']);
  return catalog;
}

export function readClassifications(node: ComposedNode, report: Report): ExportClassification[] {
  const entries = node.attributes.get('ifcxparam::classification');
  if (!Array.isArray(entries)) {
    if (entries !== undefined) report('notMapped', 'The classification is no list');
    return [];
  }
  return entries.flatMap((entry, index) => {
    const members = new MemberReader(paramRecord(entry) ?? {});
    const system = members.text('system');
    const code = members.text('code');
    if (system === undefined || code === undefined) {
      report('notMapped', `Classification ${index} names no system or no code`);
      return [];
    }
    const read = { index, system, version: members.text('version'), code, uri: members.text('uri') };
    members.finish(report, `classification ${index}`);
    return [read];
  });
}

type Check = (value: unknown) => boolean;
const isText: Check = value => typeof value === 'string';
const isPositive: Check = value => Number.isFinite(value) && (value as number) > 0;
const isOneOf = (...members: unknown[]): Check => value => members.includes(value);
const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const isTriple = (value: unknown): value is number[] => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

const isFrame: Check = value => {
  const { origin, axis, refDirection, ...others } = paramRecord(value) ?? {};
  if (!isTriple(origin) || !isTriple(axis) || !isTriple(refDirection) || Object.keys(others).length) return false;
  const [z, x] = [axis, refDirection].map(direction => dot(direction, direction));
  return [z, x].every(square => square >= 2 ** -1022 && square < Infinity) && Math.abs(dot(axis, refDirection)) <= 2 ** -44 * Math.sqrt(z) * Math.sqrt(x);
};

const REQUIRED = ['domain', 'flow', 'frame'];
/** Closed set of port systems from the ifcx-param 1.0 common schema (`ports.json`). */
const PORT_SYSTEMS = new Set((
  'AIRCONDITIONING AUDIOVISUAL CATENARY_SYSTEM CHEMICAL CHILLEDWATER COMMUNICATION COMPRESSEDAIR '
  + 'CONDENSERWATER CONTROL CONVEYING DATA DISPOSAL DOMESTICCOLDWATER DOMESTICHOTWATER DRAINAGE EARTHING ELECTRICAL '
  + 'ELECTROACOUSTIC EXHAUST FIREPROTECTION FIXEDTRANSMISSIONNETWORK FUEL GAS HAZARDOUS HEATING LIGHTING '
  + 'LIGHTNINGPROTECTION MOBILENETWORK MONITORINGSYSTEM MUNICIPALSOLIDWASTE OIL OPERATIONAL '
  + 'OPERATIONALTELEPHONYSYSTEM OVERHEAD_CONTACTLINE_SYSTEM POWERGENERATION RAINWATER REFRIGERATION RETURN_CIRCUIT '
  + 'SECURITY SEWAGE SIGNAL STORMWATER TELEPHONE TV VACUUM VENT VENTILATION WASTEWATER WATERSUPPLY'
).split(' '));
const PORT: Readonly<Record<string, Check>> = {
  domain: isOneOf('CABLE', 'CABLECARRIER', 'DUCT', 'PIPE'), flow: isOneOf('SINK', 'SOURCE', 'SOURCEANDSINK'), frame: isFrame,
  system: value => typeof value === 'string' && PORT_SYSTEMS.has(value), code: isText, nominalSize: isText, connectionTypes: value => Array.isArray(value) && value.every(isText),
  size: isPositive, height: isPositive,
};
const CABLE: typeof PORT = {
  voltage: Number.isFinite, crossSection: Number.isFinite, phases: isOneOf(1, 2, 3), voltageType: isOneOf('AC', 'ACDC', 'DC'),
};

/** The first member of a stored port that is missing, or that no evaluator writes. */
function portFault(port: Record<string, unknown>): string | undefined {
  const isCable = port.domain === 'CABLE';
  const checks = isCable ? { ...PORT, ...CABLE } : PORT;
  const names = new Set([...Object.keys(port), ...REQUIRED, ...(!isCable || Object.hasOwn(port, 'height') ? ['size'] : [])]);
  return [...names].sort().find(name => !Object.hasOwn(checks, name) || !checks[name](port[name]));
}

function hasDigest(ports: unknown, digest: unknown): boolean {
  try {
    return sha256Digest(jcsCanonicalBytes({ v: 'ifcx-param-ports/1', ports })) === digest;
  } catch (error) {
    if (error instanceof JcsError) return false;
    throw error;
  }
}

/** The ports as they were evaluated. A record whose ports or digest are at fault gives none, as ifcx-param asks. */
export function readPorts(node: ComposedNode, report: Report): ExportPort[] {
  const { ports, portsDigest, language } = paramRecord(node.attributes.get(PARAM_DERIVED)) ?? {};
  if (ports === undefined && portsDigest === undefined) return [];
  const withhold = (why: string): ExportPort[] => {
    report('port', `The ports are left out, since ${why}`);
    return [];
  };
  if (!isKnownRelease(language)) return withhold('the release of their record is not known');
  const record = paramRecord(ports);
  if (!record) return withhold('they cannot be read');
  const entries = Object.entries(record).sort(byKey);
  for (const [id, value] of entries) {
    const port = paramRecord(value);
    const member = port && portFault(port);
    if (!port || member !== undefined) return withhold(port ? `${member} of port ${id} is missing or not valid` : `port ${id} cannot be read`);
  }
  if (!hasDigest(ports, portsDigest)) return withhold(portsDigest === undefined ? 'the record has no digest of them' : 'they do not match their digest');
  return entries.flatMap(([id, value]) => {
    // A slash separates the parts of a role, and two entities would share a GlobalId.
    if (!id || id.includes('/')) {
      report('port', `Port ${id} has no usable id`);
      return [];
    }
    const { system, code, nominalSize, connectionTypes = [], ...port } = value as Pick<ExportPort, 'domain' | 'flow' | 'frame'> & Partial<ExportPort>;
    return [{ id, ...port, system: text(system), code: text(code), nominalSize: text(nominalSize), connectionTypes }];
  });
}

export function readMaterials(nodes: Iterable<ComposedNode>, reportAt: (path: string) => Report): Map<string, ExportMaterial> {
  const materials = new Map<string, ExportMaterial>();
  for (const { path, attributes } of nodes) {
    const members = new MemberReader(paramRecord(attributes.get(ATTR.MATERIAL)) ?? {});
    materials.set(path, { path, code: members.text('code'), uri: members.text('uri') });
    members.finish(reportAt(path), 'the material');
  }
  return materials;
}
