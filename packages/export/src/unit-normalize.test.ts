/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import {
  toStepRealScaled,
  scaleNumberLiterals,
  scaleTypedMeasures,
  rescaleEntityLengths,
  getEntityLengthPlan,
  computeNormalizeFactor,
} from './unit-normalize.js';

describe('toStepRealScaled', () => {
  it('always emits a decimal point', () => {
    expect(toStepRealScaled(3)).toBe('3.');
    expect(toStepRealScaled(2500 * 0.001)).toBe('2.5');
  });

  it('erases floating-point noise from the multiply', () => {
    // 0.3048 * 100 = 30.479999999999997 in IEEE-754.
    expect(toStepRealScaled(0.3048 * 100)).toBe('30.48');
    expect(toStepRealScaled(1.1 * 3)).toBe('3.3');
  });

  it('emits valid STEP exponent form for tiny/huge magnitudes (uppercase E, mantissa dot)', () => {
    expect(toStepRealScaled(5e-7)).toBe('5.E-7');
    expect(toStepRealScaled(1.5e-8)).toBe('1.5E-8');
    expect(toStepRealScaled(1e21)).toBe('1.E+21');
  });

  it('guards NaN/Infinity/-0', () => {
    expect(toStepRealScaled(NaN)).toBe('0.');
    expect(toStepRealScaled(Infinity)).toBe('0.');
    expect(toStepRealScaled(-0)).toBe('0.');
  });
});

describe('scaleNumberLiterals', () => {
  it('rejects lexical underflow but accepts an authored zero with an exponent (#12720)', () => {
    expect(() => scaleNumberLiterals('(1.E-400)', 0.001)).toThrow(/underflow/);
    expect(scaleNumberLiterals('(-0.E-400)', 0.001)).toBe('(0.)');
  });

  it('rejects a nonzero measure that would underflow to zero (#12720)', () => {
    expect(() => scaleNumberLiterals('(1.E-323)', 0.001)).toThrow(/underflow/);
    expect(scaleNumberLiterals('(0.)', 0.001)).toBe('(0.)');
  });

  it('scales every coordinate incl. the canonical trailing-dot form', () => {
    expect(scaleNumberLiterals('(3000.,0.,-1.5)', 0.001)).toBe('(3.,0.,-0.0015)');
  });

  it('keeps exponent and leading-dot reals intact (scales mantissa only)', () => {
    expect(scaleNumberLiterals('(1.E-5,.5,-2.5E2)', 1000)).toBe('(0.01,500.,-250000.)');
  });

  it('scales nested coordinate lists', () => {
    expect(scaleNumberLiterals('((0.,0.),(1000.,2000.))', 0.001)).toBe('((0.,0.),(1.,2.))');
  });

  it('never touches #-references or quoted strings', () => {
    expect(scaleNumberLiterals("#5,'Room (3000)',100.", 0.001)).toBe("#5,'Room (3000)',0.1");
  });

  it('leaves numeric text inside a STEP comment intact (#11329)', () => {
    expect(scaleNumberLiterals("/* room's 100. */100.", 0.001)).toBe("/* room's 100. */0.1");
  });
});

describe('scaleTypedMeasures', () => {
  it('scales each typed measure by its own dimension factor', () => {
    // length ×0.001, area unchanged, volume unchanged (the Revit case).
    expect(scaleTypedMeasures('IFCLENGTHMEASURE(100.),IFCAREAMEASURE(4.),IFCVOLUMEMEASURE(8.)', 0.001, 1, 1))
      .toBe('IFCLENGTHMEASURE(0.1),IFCAREAMEASURE(4.),IFCVOLUMEMEASURE(8.)');
  });

  it.each([
    ['/* mm */', ''],
    ["/* section's value ) */ ", ' /* IFCMOMENTOFINERTIAMEASURE(9.) */'],
  ])('scales a commented typed profile value and preserves its trivia (#11329)', (before, after) => {
    expect(scaleTypedMeasures(`IFCMOMENTOFINERTIAMEASURE(${before}2.E12${after})`, 0.001, 1, 1))
      .toBe(`IFCMOMENTOFINERTIAMEASURE(${before}2.${after})`);
  });

  it('scales area/volume when the model uses length-derived units', () => {
    expect(scaleTypedMeasures('IFCAREAMEASURE(4000000.),IFCVOLUMEMEASURE(8000000000.)', 0.001, 1e-6, 1e-9))
      .toBe('IFCAREAMEASURE(4.),IFCVOLUMEMEASURE(8.)');
  });

  it('covers the positive/non-negative length aliases', () => {
    expect(scaleTypedMeasures('IFCPOSITIVELENGTHMEASURE(5.),IFCNONNEGATIVELENGTHMEASURE(0.)', 0.001, 1, 1))
      .toBe('IFCPOSITIVELENGTHMEASURE(0.005),IFCNONNEGATIVELENGTHMEASURE(0.)');
  });

  it('never scales measure-looking text inside a quoted string', () => {
    expect(scaleTypedMeasures("IFCTEXT('e.g. IFCLENGTHMEASURE(100.)')", 0.001, 1, 1))
      .toBe("IFCTEXT('e.g. IFCLENGTHMEASURE(100.)')");
  });

  it('scales every measure in a comma-separated list (boundary handling without lookbehind)', () => {
    expect(scaleTypedMeasures('(IFCLENGTHMEASURE(1000.),IFCLENGTHMEASURE(2000.))', 0.001, 1, 1))
      .toBe('(IFCLENGTHMEASURE(1.),IFCLENGTHMEASURE(2.))');
  });

  // #3789: the keyword and its '(' may be separated by a STEP writer's line
  // wrap, the TS sibling of the Rust tokenizer's #3205 fix.
  it('scales a measure wrapped across whitespace before its "("', () => {
    expect(scaleTypedMeasures('IFCLENGTHMEASURE\r\n(100.)', 0.001, 1, 1))
      .toBe('IFCLENGTHMEASURE(0.1)');
  });

  it('two-way rule: does not treat a keyword followed by non-whitespace junk as a measure', () => {
    // 'X' between the keyword and '(' is neither whitespace nor part of the
    // keyword itself, so this must be left completely untouched.
    const input = 'IFCLENGTHMEASUREX(100.)';
    expect(scaleTypedMeasures(input, 0.001, 1, 1)).toBe(input);
  });

  // TS/Rust parity (#3789 follow-up): ISO 10303-21 permits a comment anywhere
  // whitespace is legal, including between the keyword and its '('. Rust's
  // tokenizer already skips it there; this rewriter did not, so a comment in
  // that position left the measure unscaled while every sibling measure on
  // the same line was rescaled -- an inconsistent, mixed-unit normalized file.
  it('scales a measure separated from its "(" by a block comment', () => {
    // Mirrors the whitespace case above: the rewriter drops whatever sat
    // between the keyword and '(' (whitespace or a comment) rather than
    // preserving it -- it is rebuilding the token, not patching a slice.
    expect(scaleTypedMeasures('IFCLENGTHMEASURE/* mm */(100.)', 0.001, 1, 1))
      .toBe('IFCLENGTHMEASURE(0.1)');
  });

  it('a comment containing "(" or ";" does not derail the parse (control)', () => {
    expect(scaleTypedMeasures('IFCLENGTHMEASURE/* has ( and ; inside */(100.)', 0.001, 1, 1))
      .toBe('IFCLENGTHMEASURE(0.1)');
  });

  it('retains the separator and numeric-slot trivia when requested (#11333)', () => {
    const input = 'IFCLENGTHMEASURE /* mm */ ( 100. /* value */)';
    expect(scaleTypedMeasures(input, 0.001, 1, 1, undefined, true))
      .toBe('IFCLENGTHMEASURE /* mm */ ( 0.1 /* value */)');
  });

  it('two-way rule: an unterminated comment before "(" is not treated as trivia', () => {
    const input = 'IFCLENGTHMEASURE/* never closes (100.)';
    expect(scaleTypedMeasures(input, 0.001, 1, 1)).toBe(input);
  });

  it('two-way rule: a WRAPPED keyword inside a quoted string is still left alone', () => {
    // The quoted-string alternative runs first precisely so a keyword that is
    // only text inside an IFCLABEL is never rewritten. Widening the keyword
    // branch across whitespace and comments must not reach into a string
    // literal, which spans newlines too — the case the adjacent-keyword test
    // above could not have caught.
    const wrapped = "#1=IFCPROPERTYSINGLEVALUE('IFCLENGTHMEASURE\r\n(1000.)',$);";
    expect(scaleTypedMeasures(wrapped, 0.001, 1, 1)).toBe(wrapped);
    const commented = "#1=IFCPROPERTYSINGLEVALUE('IFCLENGTHMEASURE/* mm */(1000.)',$);";
    expect(scaleTypedMeasures(commented, 0.001, 1, 1)).toBe(commented);
  });

  it('scales a real wrapped measure that sits after a quoted string on the same line', () => {
    // The string branch must consume only the string, not shadow the real
    // measure that follows it.
    expect(scaleTypedMeasures("#1=IFCX('a',IFCLENGTHMEASURE (1000.));", 0.001, 1, 1))
      .toBe("#1=IFCX('a',IFCLENGTHMEASURE(1.));");
  });
});

describe('getEntityLengthPlan (schema-derived)', () => {
  it('finds coordinate lists', () => {
    expect(getEntityLengthPlan('IFCCARTESIANPOINT').listIdx).toEqual([0]);
    expect(getEntityLengthPlan('IFCCARTESIANPOINTLIST3D').listIdx).toEqual([0]);
  });

  it('finds scalar lengths and excludes angles on shape profiles', () => {
    // I-shape: OverallWidth(3)..FlangeEdgeRadius(8) are lengths; FlangeSlope(9) is an angle.
    expect(getEntityLengthPlan('IFCISHAPEPROFILEDEF').scalarIdx).toEqual([3, 4, 5, 6, 7, 8]);
    expect(getEntityLengthPlan('IFCEXTRUDEDAREASOLID').scalarIdx).toEqual([3]);
    expect(getEntityLengthPlan('IFCBUILDINGSTOREY').scalarIdx).toEqual([9]);
    expect(getEntityLengthPlan('IFCSITE').scalarIdx).toEqual([11]);
  });

  it('classifies area/volume quantities and their unit guard', () => {
    const area = getEntityLengthPlan('IFCQUANTITYAREA');
    expect(area.areaIdx).toEqual([3]);
    expect(area.unitGuardIdx).toEqual([2]);
    const vol = getEntityLengthPlan('IFCQUANTITYVOLUME');
    expect(vol.volumeIdx).toEqual([3]);
    const len = getEntityLengthPlan('IFCQUANTITYLENGTH');
    expect(len.scalarIdx).toEqual([3]);
    expect(len.unitGuardIdx).toEqual([2]);
  });

  it('excludes unit-definition and georeferencing entities', () => {
    expect(getEntityLengthPlan('IFCSIUNIT').empty).toBe(true);
    expect(getEntityLengthPlan('IFCMEASUREWITHUNIT').empty).toBe(true);
    expect(getEntityLengthPlan('IFCMAPCONVERSION').empty).toBe(true);
  });

  it('leaves directions and pure geometry-of-directions untouched', () => {
    expect(getEntityLengthPlan('IFCDIRECTION').empty).toBe(true);
    expect(getEntityLengthPlan('IFCAXIS2PLACEMENT3D').empty).toBe(true);
  });
});

describe('rescaleEntityLengths (full entity lines)', () => {
  it('rescales bare IFC2X3 profile measures before schema conversion (#11329)', () => {
    const line = "#5=IFCSTRUCTURALPROFILEPROPERTIES('Section',$,0.002,$,$,$,$,2.E12,$,$,$,4.E18,$,$,$,$,3.E9,$,$,$,$,$,$);";
    expect(rescaleEntityLengths(line, 'IFCSTRUCTURALPROFILEPROPERTIES', 0.001, 1, 1)).toBe(
      "#5=IFCSTRUCTURALPROFILEPROPERTIES('Section',$,2.,$,$,$,$,2.,$,$,$,4.,$,$,$,$,3.,$,$,$,$,$,$);",
    );
  });

  it.each([
    ['IFCGENERALPROFILEPROPERTIES', '$,#3,0.0045,1000.,$,$,60000.', '$,#3,4.5,1.,$,$,0.06'],
    ['IFCSTRUCTURALPROFILEPROPERTIES', '$,#3,0.0045,1000.,$,$,60000.,$,$,$,$,$,60.,-40.,5000.,4000.,$,$,$,$,$,$,$',
      '$,#3,4.5,1.,$,$,0.06,$,$,$,$,$,0.06,-0.04,0.005,0.004,$,$,$,$,$,$,$'],
  ])('keeps all geometric fields of %s in the normalized IFC2X3 units (#11329)', (type, input, expected) => {
    expect(rescaleEntityLengths(`#5=${type}(${input});`, type, 0.001, 1e-6, 1e-9))
      .toBe(`#5=${type}(${expected});`);
  });

  it('scales bare profile measures with comments on both sides of the number (#11329)', () => {
    const line = "#5=IFCGENERALPROFILEPROPERTIES($,#3,/* section's kg/mm */0.002 /* 400 */,$,$,$,$);";
    expect(rescaleEntityLengths(line, 'IFCGENERALPROFILEPROPERTIES', 0.001, 1, 1))
      .toBe(line.replace('0.002', '2.'));
    const declared = new Map([['IFCMASSPERLENGTHMEASURE', 0.1]]);
    expect(rescaleEntityLengths(line, 'IFCGENERALPROFILEPROPERTIES', 0.001, 1, 1, declared))
      .toBe(line.replace('0.002', '0.0002'));
  });

  it('normalizes implicit profile units even with comments, and keeps explicit units (#11329)', () => {
    const withUnit = "#5=IFCPROPERTYSINGLEVALUE('Warping',$,ifcwarpingconstantmeasure(4.E18),#7);";
    expect(rescaleEntityLengths(withUnit, 'IFCPROPERTYSINGLEVALUE', 0.001, 1, 1)).toBe(withUnit);
    const implicit = withUnit.replace('#7', '/* project unit */$');
    expect(rescaleEntityLengths(implicit, 'IFCPROPERTYSINGLEVALUE', 0.001, 1, 1)).toBe(
      implicit.replace('(4.E18)', '(4.)'),
    );
  });

  it('leaves a line whose argument list it cannot delimit exactly as it found it', () => {
    // `findOuterArgs` is where a malformed record stops: it tracks quotes and
    // depth to find the `)` that closes the record's own `(`, so a line that
    // never closes either has no argument span at all and is returned as-is.
    // `splitTopLevelStepArguments` returning null IS separately reachable past
    // this point — see the "refuses to guess at a malformed slot" describe
    // block below, which exercises that path directly.
    const unterminated = "#8=IFCBUILDINGSTOREY('g',$,'L1,$,$,$,$,$,.ELEMENT.,3000.);";
    expect(rescaleEntityLengths(unterminated, 'IFCBUILDINGSTOREY', 0.001, 1, 1)).toBe(unterminated);

    const unbalanced = "#8=IFCBUILDINGSTOREY('g',$,'L1',$,$,$,$,(#1,$,.ELEMENT.,3000.);";
    expect(rescaleEntityLengths(unbalanced, 'IFCBUILDINGSTOREY', 0.001, 1, 1)).toBe(unbalanced);

    // An EMPTY slot is not in that class — one empty argument is one part, so
    // the span is delimited, `Elevation` is still the tenth argument, and it is
    // still rescaled. Rejecting empty slots in the splitter would have silently
    // stopped rescaling these lines too (#2470).
    expect(rescaleEntityLengths("#8=IFCBUILDINGSTOREY('g',,'L1',$,$,$,$,$,.ELEMENT.,3000.);", 'IFCBUILDINGSTOREY', 0.001, 1, 1))
      .toBe("#8=IFCBUILDINGSTOREY('g',,'L1',$,$,$,$,$,.ELEMENT.,3.);");
  });

  it('scales cartesian point coordinates', () => {
    expect(rescaleEntityLengths('#6=IFCCARTESIANPOINT((100.,200.,300.));', 'IFCCARTESIANPOINT', 0.001, 1, 1))
      .toBe('#6=IFCCARTESIANPOINT((0.1,0.2,0.3));');
  });

  it('scales an extrusion depth without touching #-refs', () => {
    expect(rescaleEntityLengths('#7=IFCEXTRUDEDAREASOLID(#1,#2,#3,2500.);', 'IFCEXTRUDEDAREASOLID', 0.001, 1, 1))
      .toBe('#7=IFCEXTRUDEDAREASOLID(#1,#2,#3,2.5);');
  });

  it('scales a storey elevation at index 9', () => {
    expect(rescaleEntityLengths("#8=IFCBUILDINGSTOREY('g',$,'L1',$,$,$,$,$,.ELEMENT.,3000.);", 'IFCBUILDINGSTOREY', 0.001, 1, 1))
      .toBe("#8=IFCBUILDINGSTOREY('g',$,'L1',$,$,$,$,$,.ELEMENT.,3.);");
  });

  it('leaves a Revit area quantity alone (areaFactor 1) but scales a length-derived one', () => {
    expect(rescaleEntityLengths("#9=IFCQUANTITYAREA('A',$,$,120.5,$);", 'IFCQUANTITYAREA', 0.001, 1, 1))
      .toBe("#9=IFCQUANTITYAREA('A',$,$,120.5,$);");
    expect(rescaleEntityLengths("#9=IFCQUANTITYAREA('A',$,$,5000000.,$);", 'IFCQUANTITYAREA', 0.001, 1e-6, 1e-9))
      .toBe("#9=IFCQUANTITYAREA('A',$,$,5.,$);");
  });

  it('does not scale a quantity that carries its own explicit unit', () => {
    expect(rescaleEntityLengths("#10=IFCQUANTITYLENGTH('L',$,#99,2500.,$);", 'IFCQUANTITYLENGTH', 0.001, 1, 1))
      .toBe("#10=IFCQUANTITYLENGTH('L',$,#99,2500.,$);");
  });

  it('does not scale a property that carries its own explicit unit', () => {
    expect(rescaleEntityLengths("#14=IFCPROPERTYSINGLEVALUE('T',$,IFCLENGTHMEASURE(50.),#77);", 'IFCPROPERTYSINGLEVALUE', 0.001, 1, 1))
      .toBe("#14=IFCPROPERTYSINGLEVALUE('T',$,IFCLENGTHMEASURE(50.),#77);");
  });

  it('scales only the implicit column of an IfcPropertyTableValue with a DefiningUnit (#11329)', () => {
    const line = "#30=IFCPROPERTYTABLEVALUE('T',$,(IFCLENGTHMEASURE(10.)),(IFCLENGTHMEASURE(20.)),$,#88,$);";
    expect(rescaleEntityLengths(line, 'IFCPROPERTYTABLEVALUE', 0.001, 1, 1))
      .toBe("#30=IFCPROPERTYTABLEVALUE('T',$,(IFCLENGTHMEASURE(10.)),(IFCLENGTHMEASURE(0.02)),$,#88,$);");
  });

  it('scales an IfcPropertyTableValue with no explicit unit', () => {
    const line = "#31=IFCPROPERTYTABLEVALUE('T',$,(IFCLENGTHMEASURE(10.)),(IFCLENGTHMEASURE(20.)),$,$,$);";
    expect(rescaleEntityLengths(line, 'IFCPROPERTYTABLEVALUE', 0.001, 1, 1))
      .toBe("#31=IFCPROPERTYTABLEVALUE('T',$,(IFCLENGTHMEASURE(0.01)),(IFCLENGTHMEASURE(0.02)),$,$,$);");
  });

  it('scales a typed measure across a string with unbalanced parens', () => {
    expect(rescaleEntityLengths("#13=IFCPROPERTYSINGLEVALUE('A )( B',$,IFCLENGTHMEASURE(5.),$);", 'IFCPROPERTYSINGLEVALUE', 0.001, 1, 1))
      .toBe("#13=IFCPROPERTYSINGLEVALUE('A )( B',$,IFCLENGTHMEASURE(0.005),$);");
  });

  it('never rescales a direction, an angle, a count, or a name with digits', () => {
    expect(rescaleEntityLengths('#11=IFCDIRECTION((0.,0.,1.));', 'IFCDIRECTION', 0.001, 1, 1))
      .toBe('#11=IFCDIRECTION((0.,0.,1.));');
    expect(rescaleEntityLengths("#12=IFCWALL('g',#1,'Room 3000',$,$,$,$,$);", 'IFCWALL', 0.001, 1, 1))
      .toBe("#12=IFCWALL('g',#1,'Room 3000',$,$,$,$,$);");
    // A revolve's Angle (index 3) is an IfcPlaneAngleMeasure — untouched.
    expect(rescaleEntityLengths('#20=IFCREVOLVEDAREASOLID(#1,#2,#3,1.5708);', 'IFCREVOLVEDAREASOLID', 0.001, 1, 1))
      .toBe('#20=IFCREVOLVEDAREASOLID(#1,#2,#3,1.5708);');
  });

  it('never corrupts a unit-definition entity', () => {
    expect(rescaleEntityLengths('#15=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#5);', 'IFCMEASUREWITHUNIT', 0.001, 1, 1))
      .toBe('#15=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#5);');
  });

  it('is a no-op when all factors are 1', () => {
    const line = '#6=IFCCARTESIANPOINT((100.,200.,300.));';
    expect(rescaleEntityLengths(line, 'IFCCARTESIANPOINT', 1, 1, 1)).toBe(line);
  });

  it('rescales a length quantity that carries a binary literal in another slot (#4173 regression repro)', () => {
    // `isWellFormedStepSlot` (step-slot-grammar.ts, #4162) did not recognize
    // the STEP binary literal `"..."` as a value, so a well-formed line whose
    // Description happened to be a binary literal made `splitTopLevelStepArguments`
    // reject the whole split — and this function used to treat that null as
    // "nothing to do" and hand the line back with its LengthValue UNSCALED.
    const baseline = "#1=IFCQUANTITYLENGTH('Len',$,$,5000.,$);";
    expect(rescaleEntityLengths(baseline, 'IFCQUANTITYLENGTH', 0.001, 1, 1))
      .toBe("#1=IFCQUANTITYLENGTH('Len',$,$,5.,$);");

    const withBinary = '#1=IFCQUANTITYLENGTH(\'Len\',"0123ABC",$,5000.,$);';
    expect(rescaleEntityLengths(withBinary, 'IFCQUANTITYLENGTH', 0.001, 1, 1))
      .toBe('#1=IFCQUANTITYLENGTH(\'Len\',"0123ABC",$,5.,$);');
  });

  /**
   * ISO-10303-21 comment content is unrestricted: a `/* ... *​/` inside the
   * argument list can hold a comma, an unbalanced paren, or an odd number of
   * `'`, none of which are argument-list structure. `splitTopLevelStepArguments`'s
   * outer scan had no comment awareness, so each of these corrupted its
   * comma/paren/quote tracking and produced a phantom fragment beginning with
   * `/` — outside every token charset — which `isWellFormedStepSlot` then
   * rejected, turning a legal line into a null split. Before #4173 that null
   * was swallowed as "nothing to scale"; after, it throws. Either way this is
   * a legal file, so the correct behaviour is neither: rescale it cleanly.
   */
  it('rescales past a comma inside a comment without throwing', () => {
    const line = "#1=IFCQUANTITYLENGTH('Len',/* a, b */$,$,5000.,$);";
    expect(rescaleEntityLengths(line, 'IFCQUANTITYLENGTH', 0.001, 1, 1))
      .toBe("#1=IFCQUANTITYLENGTH('Len',/* a, b */$,$,5.,$);");
  });

  it('rescales past an unbalanced paren inside a comment without throwing', () => {
    const line = "#1=IFCQUANTITYLENGTH('Len',/* ( */$,$,5000.,$);";
    expect(rescaleEntityLengths(line, 'IFCQUANTITYLENGTH', 0.001, 1, 1))
      .toBe("#1=IFCQUANTITYLENGTH('Len',/* ( */$,$,5.,$);");
  });

  it('rescales past an apostrophe inside a comment without throwing', () => {
    const line = "#1=IFCQUANTITYLENGTH('Len',/* wall's edge */$,$,5000.,$);";
    expect(rescaleEntityLengths(line, 'IFCQUANTITYLENGTH', 0.001, 1, 1))
      .toBe("#1=IFCQUANTITYLENGTH('Len',/* wall's edge */$,$,5.,$);");
  });
});

describe('rescaleEntityLengths refuses to guess at a malformed slot', () => {
  it('throws rather than silently leaving length data in the wrong unit', () => {
    // `findOuterArgs` only certifies the outer span's SCAN state (balanced
    // parens/quotes) — it says nothing about whether each top-level slot is
    // itself a well-formed value. A lone comment sitting between two commas
    // is exactly such a case (step-argument-parser.test.ts's phantom-slot
    // suite): it leaves quote parity and paren depth clean but is not a
    // value, so `isWellFormedStepSlot` rejects it and
    // `splitTopLevelStepArguments` returns null even though `findOuterArgs`
    // found a clean span. This line's LengthValue (slot 3) would silently
    // keep its stale unit if that null were swallowed.
    const line = "#1=IFCQUANTITYLENGTH('Len',$,/* c */,5000.,$);";
    expect(() => rescaleEntityLengths(line, 'IFCQUANTITYLENGTH', 0.001, 1, 1)).toThrow(
      /cannot split/,
    );
  });
});

describe('computeNormalizeFactor', () => {
  it('returns the ratio metres-per-unit', () => {
    expect(computeNormalizeFactor(0.001, 1.0)).toBe(0.001); // mm into metres
    expect(computeNormalizeFactor(1.0, 0.001)).toBe(1000); // metres into mm
    expect(computeNormalizeFactor(0.3048, 1.0)).toBeCloseTo(0.3048, 10); // feet into metres
  });

  it('returns 1 for equal or invalid scales', () => {
    expect(computeNormalizeFactor(1, 1)).toBe(1);
    expect(computeNormalizeFactor(0, 1)).toBe(1);
    expect(computeNormalizeFactor(1, NaN)).toBe(1);
  });
});
