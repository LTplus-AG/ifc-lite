/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { paramRecord, sha256Digest } from './inputs-hash.js';
import { JcsError, jcsCanonicalBytes } from './jcs.js';

/** A fault of an `ifcxparam::derived` value, with the JSON Pointer of the member at fault within it. */
export interface DerivedFault {
  code: 'invalidStamp' | 'portShape' | 'portDigest';
  pointer: string;
}

type Test = (value: unknown) => boolean;

const isString: Test = value => typeof value === 'string';
const isNumber: Test = value => typeof value === 'number' && Number.isFinite(value);
const isPositive: Test = value => isNumber(value) && (value as number) > 0;
const isObject: Test = value => paramRecord(value) !== undefined;
const isListOf = (item: Test): Test => value => Array.isArray(value) && value.every(item);
const isMapOf = (item: Test): Test => value => isObject(value) && Object.values(paramRecord(value)!).every(item);
const isOneOf = (words: string): Test => {
  const set = new Set(words.split(' '));
  return value => typeof value === 'string' && set.has(value);
};
export const isDigest: Test = value => typeof value === 'string' && /^sha256-[0-9a-f]{64}$/.test(value);

/** One name as a part of a JSON Pointer. */
export const pointerToken = (name: string) => name.replaceAll('~', '~0').replaceAll('/', '~1');

/** The first member of `record` in name order that is missing, unknown or fails its test. */
function firstFault(
  record: Record<string, unknown>, tests: Readonly<Record<string, Test>>, required: readonly string[] = [],
): string | undefined {
  // The default order of `sort` is by UTF-16 code units, as the format asks.
  return [...new Set([...Object.keys(record), ...required])].sort()
    .find(name => !Object.hasOwn(record, name) || !Object.hasOwn(tests, name) || !tests[name](record[name]));
}

const SEMVER = String.raw`(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}`
  + String.raw`(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*))*)?`
  + String.raw`(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?`;
const EVALUATOR = new RegExp(String.raw`^\S+@${SEMVER}$`);

const DEPENDENCIES: Record<string, Test> = {
  definition: isDigest,
  uses: isMapOf(isDigest),
  packages: isMapOf(isDigest),
  meshes: value => isListOf(isDigest)(value) && (value as unknown[]).length > 0
    && new Set(value as unknown[]).size === (value as unknown[]).length,
};
/** The language of the records this reader knows. */
export const RECORD_LANGUAGE = 'ifcx-param/1.0';
const HANDEDNESS = isOneOf('normal mirrored');

/** The members of an occurrence's record of release 1.0. A member of a later release, such as `cuts`, is an error in
 * it. `checkPorts` reads the two port members. */
const DERIVED: Record<string, Test> = {
  bakeProfileDigest: isDigest,
  inputsHash: isDigest,
  sourceHash: isDigest,
  dependencies: value => isObject(value)
    && firstFault(paramRecord(value)!, DEPENDENCIES, ['definition', 'uses', 'packages']) === undefined,
  outputDigest: value => isMapOf(isDigest)(value) && Object.keys(value as object).every(name => /^[^/]+$/.test(name)),
  evaluator: value => typeof value === 'string' && EVALUATOR.test(value),
  language: isString,
  ports: () => true,
  portsDigest: () => true,
  context: value => isObject(value) && Object.keys(value as object).length > 0
    && Object.entries(value as object).every(([name, item]) => (name === 'handedness' ? HANDEDNESS : isObject)(item)),
};

/**
 * Checks the members a derived record of language `ifcx-param/1.0` has, without its ports. It does not report a
 * missing member: the reader then says what it could not check, and can still evaluate the occurrence again.
 */
export function checkDerivedRecord(record: Record<string, unknown>): DerivedFault | undefined {
  const member = firstFault(record, DERIVED);
  return member === undefined ? undefined : { code: 'invalidStamp', pointer: `/${pointerToken(member)}` };
}

const square = (a: readonly number[], b: readonly number[]) => (a[0] * b[0] + a[1] * b[1]) + a[2] * b[2];
/** The smallest normal double, 2^-1022. */
const NORMAL = 2 ** -1022;
const hasLength = (v: readonly number[]) => square(v, v) >= NORMAL && Number.isFinite(square(v, v));
const isVector: Test = value => isListOf(isNumber)(value) && (value as unknown[]).length === 3;

/** The two directions of a frame each have a length and are at right angles to within 2^-44. */
const isFrame: Test = value => {
  const frame = paramRecord(value);
  if (!frame || firstFault(frame, { origin: isVector, axis: isVector, refDirection: isVector },
    ['origin', 'axis', 'refDirection']) !== undefined) return false;
  const axis = frame.axis as number[];
  const reference = frame.refDirection as number[];
  return hasLength(axis) && hasLength(reference) && Math.abs(square(axis, reference))
    <= 2 ** -44 * (Math.sqrt(square(axis, axis)) * Math.sqrt(square(reference, reference)));
};

/** The closed sets of a port, `$defs` of the common schema of ifcx-param 1.0. */
const PORT: Record<string, Test> = {
  domain: isOneOf('CABLE CABLECARRIER DUCT PIPE'),
  flow: isOneOf('SINK SOURCE SOURCEANDSINK'),
  system: isOneOf('AIRCONDITIONING AUDIOVISUAL CATENARY_SYSTEM CHEMICAL CHILLEDWATER COMMUNICATION COMPRESSEDAIR '
    + 'CONDENSERWATER CONTROL CONVEYING DATA DISPOSAL DOMESTICCOLDWATER DOMESTICHOTWATER DRAINAGE EARTHING ELECTRICAL '
    + 'ELECTROACOUSTIC EXHAUST FIREPROTECTION FIXEDTRANSMISSIONNETWORK FUEL GAS HAZARDOUS HEATING LIGHTING '
    + 'LIGHTNINGPROTECTION MOBILENETWORK MONITORINGSYSTEM MUNICIPALSOLIDWASTE OIL OPERATIONAL '
    + 'OPERATIONALTELEPHONYSYSTEM OVERHEAD_CONTACTLINE_SYSTEM POWERGENERATION RAINWATER REFRIGERATION RETURN_CIRCUIT '
    + 'SECURITY SEWAGE SIGNAL STORMWATER TELEPHONE TV VACUUM VENT VENTILATION WASTEWATER WATERSUPPLY'),
  frame: isFrame,
  code: isString,
  nominalSize: isString,
  connectionTypes: isListOf(isString),
  size: isPositive,
  height: isPositive,
};
const CABLE_PORT: Record<string, Test> = {
  ...PORT,
  voltage: isNumber,
  crossSection: isNumber,
  phases: value => value === 1 || value === 2 || value === 3,
  voltageType: isOneOf('AC ACDC DC'),
};

/**
 * Checks the `ports` and `portsDigest` of a derived record from the record alone, for a reader that has no
 * definition or no evaluator (ifcx-param `spec/hashes-records.md`, Port digest). Gives the first fault: the ports in
 * id order, the members of each in name order with a missing one in its place, and the digest last. A record with
 * neither member passes. The digest finds an accidental edit. It does not show who wrote the record.
 */
export function checkPorts(record: Record<string, unknown>): DerivedFault | undefined {
  const badDigest: DerivedFault = { code: 'portDigest', pointer: '/portsDigest' };
  if (!Object.hasOwn(record, 'ports')) return Object.hasOwn(record, 'portsDigest') ? badDigest : undefined;
  const ports = paramRecord(record.ports);
  if (!ports) return { code: 'portShape', pointer: '/ports' };
  for (const id of Object.keys(ports).sort()) {
    const pointer = `/ports/${pointerToken(id)}`;
    const port = paramRecord(ports[id]);
    if (!port) return { code: 'portShape', pointer };
    const cable = port.domain === 'CABLE';
    const member = firstFault(port, cable ? CABLE_PORT : PORT,
      ['domain', 'flow', 'frame', ...(!cable || Object.hasOwn(port, 'height') ? ['size'] : [])]);
    if (member !== undefined) return { code: 'portShape', pointer: `${pointer}/${pointerToken(member)}` };
  }
  try {
    return sha256Digest(jcsCanonicalBytes({ v: 'ifcx-param-ports/1', ports })) === record.portsDigest ? undefined : badDigest;
  } catch (error) {
    // Ports without a canonical form, such as a lone surrogate in an id, have no digest.
    if (error instanceof JcsError) return badDigest;
    throw error;
  }
}
