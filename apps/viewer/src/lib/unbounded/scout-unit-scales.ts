/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The project's length and angle scale from the unit records that the scout found in the first and last bytes of a
 * file (#14664). `@ifc-lite/parser` reads them, as it does for a whole file: this module only lays the records out as a
 * small source, and says what to do when the slices lack one.
 */

import { declaredPlaneAngleToRadians, resolveLengthUnit } from '@ifc-lite/parser';
import { parseRefList, splitStepArgs, unescapeStepString, type DecodedStepRecord } from './step-record-decode.js';

export interface ScoutUnitScales {
  lengthScale: number;
  planeAngleToRadians: number;
  /** The length unit is declared, but a conversion factor is unusable, so the size of the model is unknown. */
  lengthUnitRefused: boolean;
}

/** What the scan assumes when a record it needs lies in neither slice. */
const UNKNOWN_ANGLE = Math.PI / 180;
/** Units whose size their name tells when their factor lies in neither slice. The parser knows the names of the others. */
const FACTOR_BY_NAME: Readonly<Record<string, string>> = {
  'US SURVEY FOOT': `IFCLENGTHMEASURE(${1200 / 3937})`, DEGREE: `IFCPLANEANGLEMEASURE(${Math.PI / 180})`,
};

/** The records as a source and an index. `missed` and `lastMissed` tell which lookups of a read found nothing. */
class RecordSource {
  readonly bytes: Uint8Array;
  missed = false;
  lastMissed = false;
  private readonly refs = new Map<number, { expressId: number; type: string; byteOffset: number; byteLength: number; lineNumber: number }>();

  constructor(records: Iterable<Pick<DecodedStepRecord, 'expressId' | 'upperType' | 'body'>>) {
    const encoder = new TextEncoder();
    const parts: Uint8Array[] = [];
    let length = 0;
    for (const { expressId, upperType, body } of records) {
      const part = encoder.encode(`#${expressId}=${upperType}${body};`);
      this.refs.set(expressId, { expressId, type: upperType, byteOffset: length, byteLength: part.length, lineNumber: 0 });
      parts.push(part);
      length += part.length;
    }
    this.bytes = new Uint8Array(length);
    let at = 0;
    for (const part of parts) { this.bytes.set(part, at); at += part.length; }
  }

  /** A fresh index for one read. */
  index() {
    this.missed = this.lastMissed = false;
    const get = (id: number) => {
      const ref = this.refs.get(id);
      this.lastMissed = !ref;
      this.missed ||= !ref;
      return ref;
    };
    return { byId: { get }, byType: new Map<string, number[]>() };
  }
}

/** @param whole The records are those of the whole file, so a missing one is missing in the file. */
export function scoutUnitScales(found: ReadonlyMap<number, DecodedStepRecord>, whole: boolean): ScoutUnitScales {
  const records = new Map<number, Pick<DecodedStepRecord, 'expressId' | 'upperType' | 'body'>>(found);
  let free = 0xffffffff;
  const add = (upperType: string, body: string, id?: number): number => {
    while (id === undefined && records.has(free)) free--;
    const expressId = id ?? free;
    records.set(expressId, { expressId, upperType, body });
    return expressId;
  };
  let project: number | undefined;
  const assigned: number[] = [], loose: number[] = [];
  for (const rec of found.values()) {
    if (rec.upperType === 'IFCPROJECT') project ??= rec.expressId;
    if (rec.upperType === 'IFCUNITASSIGNMENT') for (const id of parseRefList(splitStepArgs(rec.body)[0])) assigned.push(id);
    if (rec.upperType === 'IFCSIUNIT' || rec.upperType === 'IFCCONVERSIONBASEDUNIT') loose.push(rec.expressId);
    if (!whole && rec.upperType === 'IFCCONVERSIONBASEDUNIT') {
      const [, kind, name, factor] = splitStepArgs(rec.body);
      const value = FACTOR_BY_NAME[unescapeStepString(name ?? '').trim().toUpperCase()];
      const id = Number(/^#(\d+)$/.exec(factor ?? '')?.[1]);
      if (value && id > 0 && !records.has(id)) add('IFCMEASUREWITHUNIT', `(${value},#${add('IFCSIUNIT', `(*,${kind},$,$)`)})`, id);
    }
  }
  // Without the project, every assignment counts, and without one of those every unit.
  const known = project !== undefined;
  const units = (assigned.length ? assigned : loose).map(id => `#${id}`).join(',');
  project ??= add('IFCPROJECT', `($,$,$,$,$,$,$,$,#${add('IFCUNITASSIGNMENT', `((${units}))`)})`);

  const source = new RecordSource(records.values());
  const length = resolveLengthUnit(source.bytes, source.index(), project);
  // The reader stops at the first length unit and its chain at the first gap, so a chain with a gap ends with one.
  const lengthGap = !whole && source.lastMissed;
  const angle = declaredPlaneAngleToRadians(source.bytes, source.index(), project);
  const angleGap = !whole && source.lastMissed;
  // No angle unit in the project is the radian, but only when all of its units were there to look at.
  const undeclared = known && (whole || !source.missed) ? 1 : UNKNOWN_ANGLE;
  return {
    lengthScale: lengthGap ? 1 : length.scale,
    planeAngleToRadians: angle === undefined ? undeclared : angleGap ? UNKNOWN_ANGLE : angle,
    // A loose unit need not be the project's.
    lengthUnitRefused: !lengthGap && (known || assigned.length > 0) && length.unusableFactor === true,
  };
}
