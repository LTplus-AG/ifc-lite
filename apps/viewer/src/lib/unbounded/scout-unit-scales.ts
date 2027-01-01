/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The project's length and angle scale from the unit records that the scout found in the first and last bytes of a
 * file (#14664). `@ifc-lite/parser` reads them, as it does for a whole file: this module only lays the records out as a
 * small source, and says what to do when the slices lack one.
 */

import { CONVERSION_BASED_UNIT_FACTORS, declaredPlaneAngleToRadians, resolveLengthUnit } from '@ifc-lite/parser';
import { parseRefList, splitStepArgs, unescapeStepString, type DecodedStepRecord } from './step-record-decode.js';

export interface ScoutUnitScales {
  lengthScale: number;
  planeAngleToRadians: number;
  /** The length unit is declared, but a conversion factor is unusable or its units lead to no metre, so the size of the model is unknown. */
  lengthUnitRefused: boolean;
  /** The scout needs the full index to settle the project or a length reference. */
  lengthUnitPending?: true;
  /** What the parser assumed about these units, for instance about an SI prefix that IFC does not define (#14565). */
  unitReports: string[];
}

export type UnitRecord = Pick<DecodedStepRecord, 'expressId' | 'upperType' | 'body'>;

/** What the scan assumes when a record it needs lies in neither slice. */
const UNKNOWN_ANGLE = Math.PI / 180;
/** The SI size of the units whose name tells it, used when a record of their own chain lies in neither slice. */
const SIZE_BY_NAME: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  LENGTHUNIT: { ...CONVERSION_BASED_UNIT_FACTORS, 'US SURVEY FOOT': 1200 / 3937 },
  PLANEANGLEUNIT: { DEGREE: UNKNOWN_ANGLE },
};

/** The size that the name of a foot, inch, yard, mile or degree tells, whatever its conversion factor is. */
export function sizeByName(record: UnitRecord): { kind: string; size: number } | undefined {
  if (record.upperType !== 'IFCCONVERSIONBASEDUNIT') return undefined;
  const [, type = '', name = ''] = splitStepArgs(record.body);
  const kind = type.replace(/\./g, '').toUpperCase();
  const size = SIZE_BY_NAME[kind]?.[unescapeStepString(name).trim().toUpperCase()];
  return size === undefined ? undefined : { kind, size };
}

/** The record that a link of a conversion chain goes on to. */
export function nextInChain({ upperType, body }: UnitRecord): number | undefined {
  const at = upperType === 'IFCCONVERSIONBASEDUNIT' ? 3 : upperType === 'IFCMEASUREWITHUNIT' ? 1 : -1;
  return parseRefList(splitStepArgs(body)[at])[0];
}

/** Ends a read at a gap below `unit`, whose name tells its size. */
class GapBelowNamedUnit extends Error {
  constructor(readonly unit: UnitRecord) { super(); }
}

/** The records as a source and an index. `missed` and `lastMissed` tell which lookups of a read found nothing. */
class RecordSource {
  readonly bytes: Uint8Array;
  missed = false;
  lastMissed = false;
  private readonly refs = new Map<number, { expressId: number; type: string; byteOffset: number; byteLength: number; lineNumber: number }>();

  constructor(private readonly records: ReadonlyMap<number, UnitRecord>) {
    const encoder = new TextEncoder();
    const parts: Uint8Array[] = [];
    let length = 0;
    for (const { expressId, upperType, body } of records.values()) {
      const part = encoder.encode(`#${expressId}=${upperType}${body};`);
      this.refs.set(expressId, { expressId, type: upperType, byteOffset: length, byteLength: part.length, lineNumber: 0 });
      parts.push(part);
      length += part.length;
    }
    this.bytes = new Uint8Array(length);
    let at = 0;
    for (const part of parts) { this.bytes.set(part, at); at += part.length; }
  }

  /** A fresh index for one read. With `named`, a gap below a unit whose name tells its size throws {@link GapBelowNamedUnit}. */
  index(named: boolean) {
    this.missed = this.lastMissed = false;
    let last: UnitRecord | undefined;
    // The innermost such unit of the chain that the reader is following.
    let unit: UnitRecord | undefined;
    const get = (id: number) => {
      const ref = this.refs.get(id);
      if (!last || nextInChain(last) !== id) unit = undefined;
      if (!ref && unit && named) throw new GapBelowNamedUnit(unit);
      last = this.records.get(id);
      if (last && sizeByName(last)) unit = last;
      this.lastMissed = !ref;
      this.missed ||= !ref;
      return ref;
    };
    return { byId: { get }, byType: new Map<string, number[]>() };
  }
}

/**
 * The size of the length or angle unit of the project `project`, as the parser reads it from `records`, which hold all
 * that the file has of it. `undefined` when it cannot be read. `guessed` when it has an SI prefix that IFC does not
 * define: the geometry leaves that out.
 */
export function declaredUnitScale(
  records: ReadonlyMap<number, UnitRecord>, project: number, kind: 'length' | 'angle',
): { scale: number; guessed: boolean } | undefined {
  const source = new RecordSource(records);
  if (kind === 'length') {
    const length = resolveLengthUnit(source.bytes, source.index(false), project);
    if (length.source === 'declared') return { scale: length.scale, guessed: false };
    // A conversion unit says what was assumed. An SI unit that was not taken as declared has such a prefix.
    const guessed = !length.unusableFactor && (length.assumption !== undefined
      || [...records.values()].some(({ upperType, body }) => upperType === 'IFCSIUNIT' && /^\.LENGTHUNIT\.$/i.test(splitStepArgs(body)[1] ?? '')));
    return guessed ? { scale: length.scale, guessed } : undefined;
  }
  let guessed = false;
  const angle = declaredPlaneAngleToRadians(source.bytes, source.index(false), project, () => { guessed = true; });
  return angle === undefined ? undefined : { scale: angle, guessed };
}

/** Indexed replay has checked every project ID, but without a project it only follows units seeded by the scout. */
export function scoutUnitScales(
  found: ReadonlyMap<number, DecodedStepRecord>, coverage: 'windows' | 'whole' | 'indexed',
): ScoutUnitScales {
  const records = new Map<number, UnitRecord>(found);
  // Records made up here must not get the number of one that the file has, or only names.
  let taken: Set<number> | undefined;
  let free = 0xffffffff;
  const add = (upperType: string, body: string): number => {
    taken ??= new Set([...found.values()].flatMap(rec => [rec.expressId, ...parseRefList(rec.body)]));
    while (taken.has(free)) free--;
    const expressId = free--;
    records.set(expressId, { expressId, upperType, body });
    return expressId;
  };
  let project: number | undefined;
  const assigned: number[] = [], loose: number[] = [];
  for (const rec of found.values()) {
    if (rec.upperType === 'IFCPROJECT') project ??= rec.expressId;
    if (rec.upperType === 'IFCUNITASSIGNMENT') for (const id of parseRefList(splitStepArgs(rec.body)[0])) assigned.push(id);
    if (rec.upperType === 'IFCSIUNIT' || rec.upperType === 'IFCCONVERSIONBASEDUNIT') loose.push(rec.expressId);
  }
  // Without the project, every assignment counts, and without one of those every unit.
  const known = project !== undefined;
  const whole = coverage === 'whole' || (coverage === 'indexed' && known);
  const units = (assigned.length ? assigned : loose).map(id => `#${id}`).join(',');
  const root = project ?? add('IFCPROJECT', `($,$,$,$,$,$,$,$,#${add('IFCUNITASSIGNMENT', `((${units}))`)})`);

  let source = new RecordSource(records);
  let usedNameAtGap = false;
  /** One read of the parser. A gap below a unit with a name gives that unit the size its name tells, and reads again. */
  const read = <T>(reader: (bytes: Uint8Array, index: ReturnType<RecordSource['index']>, project: number) => T): T => {
    for (;;) {
      try {
        return reader(source.bytes, source.index(!whole), root);
      } catch (error) {
        const unit = error instanceof GapBelowNamedUnit ? error.unit : undefined;
        const named = unit && sizeByName(unit);
        if (!named) throw error;
        usedNameAtGap = true;
        const si = add('IFCSIUNIT', `(*,.${named.kind}.,$,$)`);
        const factor = add('IFCMEASUREWITHUNIT', `(IFCRATIOMEASURE(${named.size}),#${si})`);
        records.set(unit.expressId, { ...unit, body: `($,.${named.kind}.,'BY NAME',#${factor})` });
        source = new RecordSource(records);
      }
    }
  };
  const unitReports: string[] = [];
  const report = (message: string) => { unitReports.push(message); };
  let lengthReport: string | undefined;
  let lengthWarning: string | undefined;
  const length = read((bytes, index, id) => resolveLengthUnit(bytes, index, id,
    message => { lengthReport = message; }, message => { lengthWarning = message; }));
  // A synthetic assignment can resolve without a single miss while the real project lies between the windows.
  const missingProject = coverage === 'windows' && !known;
  // Indexed replay checked the assignment's references, so a skipped sibling cannot
  // override a declared length. A scale inferred by name at a gap is still provisional.
  const pendingMiss = source.missed && (coverage === 'windows' || length.source !== 'declared');
  const lengthPending = missingProject || (!whole && (pendingMiss || usedNameAtGap));
  const lengthScale = !whole && source.lastMissed ? 1 : length.scale;
  if (!lengthPending) {
    if (lengthWarning) console.warn(lengthWarning);
    if (lengthReport) report(lengthReport);
  }
  const angle = read((bytes, index, id) => declaredPlaneAngleToRadians(bytes, index, id, message => {
    console.warn(message);
    report(message);
  }));
  const angleGap = !whole && source.lastMissed;
  // No angle unit in the project is the radian, but only when all of its units were there to look at.
  const undeclared = known && (whole || !source.missed) ? 1 : UNKNOWN_ANGLE;
  return {
    lengthScale,
    ...(lengthPending && { lengthUnitPending: true as const }),
    planeAngleToRadians: angle === undefined ? undeclared : angleGap ? UNKNOWN_ANGLE : angle,
    // A loose unit need not be the project's.
    lengthUnitRefused: !lengthPending && (known || assigned.length > 0) && length.unusableFactor === true,
    unitReports,
  };
}
