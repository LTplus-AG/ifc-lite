/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractLengthUnitScale, resolveLengthUnit, SI_PREFIX_MULTIPLIERS } from './unit-extractor.js';
import { declaredPlaneAngleToRadians } from './plane-angle-unit.js';
import type { EntityIndex, EntityRef } from './types.js';

// The Rust extractor (rust/core/src/units.rs) and this TS extractor are pinned
// to ONE shared vector file so the two cannot drift. The fixture lives in the
// core crate; skip gracefully if this package is tested outside the monorepo.
const fixturePath = fileURLToPath(
  new URL('../../../rust/core/tests/fixtures/unit_scale_vectors.json', import.meta.url),
);

interface Vector {
  name: string;
  /** Minimal but complete ISO-10303-21 file containing the unit chain. */
  ifc: string;
  /** Multiplier that converts file length units to metres. */
  lengthUnitScale: number;
  /** Set when a conversion factor is unusable: the unit is then unknown and read as metres. */
  unusableFactor?: number;
  /** Set beside `unusableFactor` when the factor is a number, but the chain of units it is given in leads to no metre. */
  unfollowedChain?: true;
  /** An SI prefix that is not an `IfcSIPrefix` member: the unit is read without it, and reported. */
  unknownPrefix?: string;
}

/** Build source bytes + EntityIndex over a complete IFC STEP file string. */
function indexIfc(content: string): { source: Uint8Array; entityIndex: EntityIndex } {
  const source = new TextEncoder().encode(content);
  const byId = new Map<number, EntityRef>();
  const byType = new Map<string, number[]>();
  const re = /^#(\d+)=([A-Z0-9_]+)\(/;
  let offset = 0;
  let lineNumber = 0;
  for (const line of content.split('\n')) {
    lineNumber += 1;
    const m = re.exec(line);
    if (m) {
      const expressId = Number(m[1]);
      const type = m[2];
      const ref: EntityRef = {
        expressId,
        type,
        byteOffset: offset,
        byteLength: line.length,
        lineNumber,
      };
      byId.set(expressId, ref);
      const list = byType.get(type) ?? [];
      list.push(expressId);
      byType.set(type, list);
    }
    offset += line.length + 1; // +1 for '\n' (fixtures are pure ASCII)
  }
  return { source, entityIndex: { byId, byType } };
}

describe.skipIf(!existsSync(fixturePath))('extractLengthUnitScale shared parity vectors', () => {
  // Guarded read: with skipIf active (fixture absent outside the monorepo)
  // the describe body still executes at collection time, so an unguarded
  // readFileSync would hard-fail instead of skipping.
  const cases = existsSync(fixturePath)
    ? (JSON.parse(readFileSync(fixturePath, 'utf8')) as { cases: Vector[] }).cases
    : [];

  it('fixture has cases', () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  for (const c of cases) {
    it(`matches the Rust extractor: ${c.name}`, () => {
      const { source, entityIndex } = indexIfc(c.ifc);
      const reports: string[] = [];
      const unit = resolveLengthUnit(source, entityIndex, undefined, (message) => reports.push(message));
      expect(unit.scale).toBeCloseTo(c.lengthUnitScale, 12);
      if (c.unusableFactor !== undefined) {
        expect([unit.source, unit.reason]).toEqual(['default', c.unfollowedChain
          ? 'The units that the ConversionFactor is given in cannot be followed to metres'
          : 'ConversionFactor is not a positive finite number']);
      }
      if (c.unknownPrefix !== undefined) {
        expect(unit.source).toBe('default');
        // The unit of a conversion factor is read without the prefix; only the unit itself falls back to metres.
        const assumed = c.ifc.includes('IFCCONVERSIONBASEDUNIT') ? 'reading the unit without a prefix' : 'defaulting to meters';
        expect(reports).toEqual([
          `units: Unrecognized SI prefix "${c.unknownPrefix}", ${assumed} (unconfirmed — see issue #2104)`,
        ]);
      } else {
        expect(reports.join()).not.toContain('Unrecognized SI prefix');
      }
      expect(unit.unusableFactor).toBe(c.unusableFactor === undefined ? undefined : true);
    });
  }
});


it('shared IFC SI-prefix factors cannot be overwritten and corrupt later unit reads (#6587)', () => {
  expect(() => {
    // @ts-expect-error The published canonical factors are readonly, too.
    SI_PREFIX_MULTIPLIERS.MILLI = 1;
  }).toThrow(TypeError);
  const { source, entityIndex } = indexIfc(`
#1=IFCPROJECT('Project',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
`);
  expect(extractLengthUnitScale(source, entityIndex)).toBe(0.001);
});

describe('malformed # reference prefixes never follow a decoy valid #12 in unit chains (#14664)', () => {
  it('ignores #12abc, #12.5 and oversized refs in IFCUNITASSIGNMENT list despite decoy #12', () => {
    const { source, entityIndex } = indexIfc(`
#1=IFCPROJECT('Project',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#12abc,#12.5,#4294967296));
#12=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
`);
    const unit = resolveLengthUnit(source, entityIndex);
    expect(unit.scale).toBe(1.0);
    expect(unit.source).toBe('default');
    expect(unit.unusableFactor).toBeUndefined();
  });

  it('ignores malformed UnitsInContext ref #12abc on IFCPROJECT despite decoy #12 assignment', () => {
    const { source, entityIndex } = indexIfc(`
#1=IFCPROJECT('Project',$,$,$,$,$,$,$,#12abc);
#12=IFCUNITASSIGNMENT((#13));
#13=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
`);
    const unit = resolveLengthUnit(source, entityIndex);
    expect(unit.scale).toBe(1.0);
    expect(unit.source).toBe('default');
  });

  it('ignores malformed ConversionFactor ref #12.5 instead of following decoy #12 measure', () => {
    const { source, entityIndex } = indexIfc(`
#1=IFCPROJECT('Project',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCCONVERSIONBASEDUNIT(#20,.LENGTHUNIT.,'CUSTOM',#12.5);
#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.001),#13);
#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
`);
    const unit = resolveLengthUnit(source, entityIndex);
    expect(unit.scale).toBe(1.0);
    expect(unit.source).toBe('default');
    expect(unit.unusableFactor).toBeUndefined();
  });

  it('refuses malformed UnitComponent ref #12abc instead of following decoy #12 millimetres', () => {
    const { source, entityIndex } = indexIfc(`
#1=IFCPROJECT('Project',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCCONVERSIONBASEDUNIT(#20,.LENGTHUNIT.,'CUSTOM',#4);
#4=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(2.0),#12abc);
#12=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
`);
    const unit = resolveLengthUnit(source, entityIndex);
    // Neither the millimetre of #12 nor, since #15458, a metre that the file does not name.
    expect([unit.scale, unit.source, unit.unusableFactor]).toEqual([1.0, 'default', true]);
  });

  it('refuses malformed #12abc / IFCLENGTHMEASURE(#12.5) ValueComponent instead of reading 12', () => {
    for (const val of ['#12abc', 'IFCLENGTHMEASURE(#12.5)']) {
      const { source, entityIndex } = indexIfc(`
#1=IFCPROJECT('Project',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCCONVERSIONBASEDUNIT(#20,.LENGTHUNIT.,'CUSTOM',#4);
#4=IFCMEASUREWITHUNIT(${val},#12);
#12=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
`);
      const unit = resolveLengthUnit(source, entityIndex);
      expect(unit.scale).toBe(1.0);
      expect(unit.unusableFactor).toBe(true);
    }
  });

  it('ignores malformed angle unit ref #12abc despite decoy #12 angle unit', () => {
    const { source, entityIndex } = indexIfc(`
#1=IFCPROJECT('Project',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#12abc));
#12=IFCSIUNIT(*,.PLANEANGLEUNIT.,.MILLI.,.RADIAN.);
`);
    expect(declaredPlaneAngleToRadians(source, entityIndex, 1)).toBeUndefined();
  });
});
