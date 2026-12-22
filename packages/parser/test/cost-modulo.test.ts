/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { ColumnarParser } from '../src/columnar-parser.js';
import { evaluateCostItem, evaluateCostValue } from '../src/cost-evaluator.js';
import { extractCostOnDemand } from '../src/cost-extractor.js';
import { StepTokenizer } from '../src/tokenizer.js';

function step(schema: string, lines: string[]): string {
  return [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('cost-modulo.ifc','2026-01-01T00:00:00',('Author'),('Org'),'Exporter','cost modulo test','');",
    `FILE_SCHEMA(('${schema}'));`, 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n');
}

async function parse(text: string) {
  const bytes = new TextEncoder().encode(text);
  const refs = [...new StepTokenizer(bytes).scanEntitiesFast()].map(ref => ({
    expressId: ref.expressId, type: ref.type, byteOffset: ref.offset,
    byteLength: ref.length, lineNumber: ref.line,
  }));
  return new ColumnarParser().parseLite(bytes.buffer.slice(0), refs, {});
}

const PROJECT = [
  "#1=IFCPROJECT('project',$,'Cost project',$,$,$,$,$,#2);",
  '#2=IFCUNITASSIGNMENT((#3,#4,#5));',
  '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
  "#5=IFCMONETARYUNIT('CHF');",
  "#6=IFCMONETARYUNIT('EUR');",
  '#7=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
];

describe('IFC4X3 cost MODULO evaluation', () => {
  it.each(['IFC4X3', 'IFC4X3_ADD2'])('evaluates exact decimal %s MODULO expressions', async (schema) => {
    const extraction = extractCostOnDemand(await parse(step(schema, [...PROJECT,
      "#10=IFCCOSTVALUE('Five CHF',$,IFCMONETARYMEASURE(5.),$,$,$,$,$,$,$);",
      "#11=IFCCOSTVALUE('Two CHF',$,IFCMONETARYMEASURE(2.),$,$,$,$,$,$,$);",
      "#12=IFCCOSTVALUE('Money mod',$,$,$,$,$,$,$,.MODULO.,(#10,#11));",
      "#13=IFCCOSTVALUE('Zero point three',$,IFCNUMERICMEASURE(0.3),$,$,$,$,$,$,$);",
      "#14=IFCCOSTVALUE('Zero point one',$,IFCNUMERICMEASURE(0.1),$,$,$,$,$,$,$);",
      "#15=IFCCOSTVALUE('Zero point two',$,IFCNUMERICMEASURE(0.2),$,$,$,$,$,$,$);",
      "#16=IFCCOSTVALUE('Exact zero mod',$,$,$,$,$,$,$,.MODULO.,(#13,#14));",
      "#17=IFCCOSTVALUE('Exact tenth mod',$,$,$,$,$,$,$,.MODULO.,(#13,#15));",
      "#18=IFCCOSTVALUE('Large int',$,IFCNUMERICMEASURE(9007199254740993.),$,$,$,$,$,$,$);",
      "#19=IFCCOSTVALUE('Ten',$,IFCNUMERICMEASURE(10.),$,$,$,$,$,$,$);",
      "#20=IFCCOSTVALUE('Large mod',$,$,$,$,$,$,$,.MODULO.,(#18,#19));",
      "#21=IFCCOSTVALUE('Zero',$,IFCNUMERICMEASURE(0.),$,$,$,$,$,$,$);",
      "#22=IFCCOSTVALUE('Zero dividend',$,$,$,$,$,$,$,.MODULO.,(#21,#19));",
      "#23=IFCCOSTVALUE('Precise',$,IFCNUMERICMEASURE(10.123456),$,$,$,$,$,$,$);",
      "#24=IFCCOSTVALUE('Three',$,IFCNUMERICMEASURE(3.),$,$,$,$,$,$,$);",
      "#25=IFCCOSTVALUE('Fractional mod',$,$,$,$,$,$,$,.MODULO.,(#23,#24));",
      "#30=IFCQUANTITYCOUNT('Count',$,$,4.,$);",
      "#40=IFCCOSTITEM('item',$,'Item',$,$,'I',$,(#12),(#30));",
    ])));

    expect(evaluateCostValue(extraction, 12)).toMatchObject({ Amount: '1', Currency: 'CHF', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 16)).toMatchObject({ Amount: '0', Dimension: 'ratio', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 17)).toMatchObject({ Amount: '0.1', Dimension: 'ratio', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 20)).toMatchObject({ Amount: '3', Dimension: 'ratio', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 22)).toMatchObject({ Amount: '0', Dimension: 'ratio', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 25)).toMatchObject({ Amount: '1.123456', Dimension: 'ratio', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 25, { Precision: 4 })).toMatchObject({
      Amount: '1.123', Dimension: 'ratio', Diagnostics: [],
    });
    expect(evaluateCostItem(extraction, 40)).toMatchObject({
      Amount: '4', Currency: 'CHF', QuantityApplied: '4', Diagnostics: [],
    });
  });

  it('uses truncated remainder retaining the dividend sign for negative operands', async () => {
    const extraction = extractCostOnDemand(await parse(step('IFC4X3_ADD2', [...PROJECT,
      "#10=IFCCOSTVALUE('Pos 5',$,IFCNUMERICMEASURE(5.),$,$,$,$,$,$,$);",
      "#11=IFCCOSTVALUE('Neg 5',$,IFCNUMERICMEASURE(-5.),$,$,$,$,$,$,$);",
      "#12=IFCCOSTVALUE('Pos 2',$,IFCNUMERICMEASURE(2.),$,$,$,$,$,$,$);",
      "#13=IFCCOSTVALUE('Neg 2',$,IFCNUMERICMEASURE(-2.),$,$,$,$,$,$,$);",
      "#14=IFCCOSTVALUE('Neg 4',$,IFCNUMERICMEASURE(-4.),$,$,$,$,$,$,$);",
      "#15=IFCCOSTVALUE('Zero',$,IFCNUMERICMEASURE(0.),$,$,$,$,$,$,$);",
      "#16=IFCCOSTVALUE('Neg 5.5',$,IFCNUMERICMEASURE(-5.5),$,$,$,$,$,$,$);",
      "#17=IFCCOSTVALUE('Pos 5.5',$,IFCNUMERICMEASURE(5.5),$,$,$,$,$,$,$);",
      "#20=IFCCOSTVALUE('neg mod pos',$,$,$,$,$,$,$,.MODULO.,(#11,#12));",
      "#21=IFCCOSTVALUE('pos mod neg',$,$,$,$,$,$,$,.MODULO.,(#10,#13));",
      "#22=IFCCOSTVALUE('neg mod neg',$,$,$,$,$,$,$,.MODULO.,(#11,#13));",
      "#23=IFCCOSTVALUE('neg exact',$,$,$,$,$,$,$,.MODULO.,(#14,#12));",
      "#24=IFCCOSTVALUE('zero mod neg',$,$,$,$,$,$,$,.MODULO.,(#15,#13));",
      "#25=IFCCOSTVALUE('neg frac mod pos',$,$,$,$,$,$,$,.MODULO.,(#16,#12));",
      "#26=IFCCOSTVALUE('pos frac mod neg',$,$,$,$,$,$,$,.MODULO.,(#17,#13));",
      "#30=IFCCOSTVALUE('Neg money',$,IFCMONETARYMEASURE(-5.),$,$,$,$,$,$,$);",
      "#31=IFCCOSTVALUE('Pos money',$,IFCMONETARYMEASURE(2.),$,$,$,$,$,$,$);",
      "#32=IFCCOSTVALUE('Neg money mod',$,$,$,$,$,$,$,.MODULO.,(#30,#31));",
      "#40=IFCCOSTITEM('neg-item',$,'Neg item',$,$,'N',$,(#32),$);",
    ])));

    expect(evaluateCostValue(extraction, 20)).toMatchObject({ Amount: '-1', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 21)).toMatchObject({ Amount: '1', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 22)).toMatchObject({ Amount: '-1', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 23)).toMatchObject({ Amount: '0', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 24)).toMatchObject({ Amount: '0', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 25)).toMatchObject({ Amount: '-1.5', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 26)).toMatchObject({ Amount: '1.5', Diagnostics: [] });
    expect(evaluateCostItem(extraction, 40)).toMatchObject({ Amount: '-1', Currency: 'CHF', Diagnostics: [] });
  });

  it('evaluates single-operand identity and left-associative multi-operand MODULO', async () => {
    const extraction = extractCostOnDemand(await parse(step('IFC4X3_ADD2', [...PROJECT,
      "#10=IFCCOSTVALUE('Five CHF',$,IFCMONETARYMEASURE(5.),$,$,$,$,$,$,$);",
      "#11=IFCCOSTVALUE('Single mod',$,$,$,$,$,$,$,.MODULO.,(#10));",
      "#12=IFCCOSTVALUE('Seventeen',$,IFCNUMERICMEASURE(17.),$,$,$,$,$,$,$);",
      "#13=IFCCOSTVALUE('Neg seventeen',$,IFCNUMERICMEASURE(-17.),$,$,$,$,$,$,$);",
      "#14=IFCCOSTVALUE('Ten',$,IFCNUMERICMEASURE(10.),$,$,$,$,$,$,$);",
      "#15=IFCCOSTVALUE('Four',$,IFCNUMERICMEASURE(4.),$,$,$,$,$,$,$);",
      "#16=IFCCOSTVALUE('Five',$,IFCNUMERICMEASURE(5.),$,$,$,$,$,$,$);",
      "#17=IFCCOSTVALUE('Three',$,IFCNUMERICMEASURE(3.),$,$,$,$,$,$,$);",
      "#18=IFCCOSTVALUE('Zero',$,IFCNUMERICMEASURE(0.),$,$,$,$,$,$,$);",
      "#20=IFCCOSTVALUE('Chain pos',$,$,$,$,$,$,$,.MODULO.,(#12,#14,#15));",
      "#21=IFCCOSTVALUE('Chain neg',$,$,$,$,$,$,$,.MODULO.,(#13,#14,#15));",
      "#22=IFCCOSTVALUE('Chain zero mid',$,$,$,$,$,$,$,.MODULO.,(#14,#16,#17));",
      "#23=IFCCOSTVALUE('Chain zero late',$,$,$,$,$,$,$,.MODULO.,(#14,#16,#18));",
    ])));

    expect(evaluateCostValue(extraction, 11)).toMatchObject({ Amount: '5', Currency: 'CHF', Diagnostics: [] });
    // Left-associative: (17 mod 10) mod 4 = 7 mod 4 = 3 (right-associative would be 17 mod 2 = 1).
    expect(evaluateCostValue(extraction, 20)).toMatchObject({ Amount: '3', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 21)).toMatchObject({ Amount: '-3', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 22)).toMatchObject({ Amount: '0', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 23)).toMatchObject({
      Amount: undefined,
      Diagnostics: expect.arrayContaining([expect.objectContaining({ Code: 'DIVISION_BY_ZERO', expressId: 23 })]),
    });
  });

  it('diagnoses zero divisors, missing operands, and sub-exponent underflow without rejecting exact zero', async () => {
    const extraction = extractCostOnDemand(await parse(step('IFC4X3_ADD2', [...PROJECT,
      "#10=IFCCOSTVALUE('Five',$,IFCNUMERICMEASURE(5.),$,$,$,$,$,$,$);",
      "#11=IFCCOSTVALUE('Zero',$,IFCNUMERICMEASURE(0.),$,$,$,$,$,$,$);",
      "#12=IFCCOSTVALUE('Exp zero',$,IFCNUMERICMEASURE(0E-3),$,$,$,$,$,$,$);",
      "#13=IFCCOSTVALUE('Mod zero',$,$,$,$,$,$,$,.MODULO.,(#10,#11));",
      "#14=IFCCOSTVALUE('Zero mod zero',$,$,$,$,$,$,$,.MODULO.,(#11,#11));",
      "#15=IFCCOSTVALUE('Mod exp zero',$,$,$,$,$,$,$,.MODULO.,(#10,#12));",
      "#16=IFCCOSTVALUE('Empty',$,$,$,$,$,$,$,.MODULO.,());",
      "#17=IFCCOSTVALUE('Dangling',$,$,$,$,$,$,$,.MODULO.,(#10,#999));",
      "#20=IFCCOSTVALUE('Tiny 1.1',$,IFCNUMERICMEASURE(1.1E-6144),$,$,$,$,$,$,$);",
      "#21=IFCCOSTVALUE('Tiny 1.0',$,IFCNUMERICMEASURE(1E-6144),$,$,$,$,$,$,$);",
      "#22=IFCCOSTVALUE('Tiny 2.0',$,IFCNUMERICMEASURE(2E-6144),$,$,$,$,$,$,$);",
      "#23=IFCCOSTVALUE('Tiny 2.2',$,IFCNUMERICMEASURE(2.2E-6144),$,$,$,$,$,$,$);",
      "#24=IFCCOSTVALUE('Underflow',$,$,$,$,$,$,$,.MODULO.,(#20,#21));",
      "#25=IFCCOSTVALUE('Underflow step',$,$,$,$,$,$,$,.MODULO.,(#20,#21,#21));",
      "#26=IFCCOSTVALUE('Exact tiny zero',$,$,$,$,$,$,$,.MODULO.,(#22,#21));",
      "#27=IFCCOSTVALUE('Exact tiny frac zero',$,$,$,$,$,$,$,.MODULO.,(#23,#20));",
    ])));

    for (const id of [13, 14, 15]) {
      expect(evaluateCostValue(extraction, id)).toMatchObject({
        Amount: undefined,
        Diagnostics: expect.arrayContaining([expect.objectContaining({ Code: 'DIVISION_BY_ZERO', expressId: id })]),
      });
    }
    expect(evaluateCostValue(extraction, 16)).toMatchObject({
      Amount: undefined,
      Diagnostics: expect.arrayContaining([expect.objectContaining({ Code: 'MISSING_VALUE', expressId: 16 })]),
    });
    expect(evaluateCostValue(extraction, 17)).toMatchObject({
      Amount: undefined,
      Diagnostics: expect.arrayContaining([expect.objectContaining({ Code: 'MISSING_REFERENCE', expressId: 999 })]),
    });
    for (const id of [24, 25]) {
      expect(evaluateCostValue(extraction, id)).toMatchObject({
        Amount: undefined,
        Diagnostics: expect.arrayContaining([expect.objectContaining({ Code: 'INVALID_NUMBER', expressId: id })]),
      });
    }
    expect(evaluateCostValue(extraction, 26)).toMatchObject({ Amount: '0', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 27)).toMatchObject({ Amount: '0', Diagnostics: [] });
  });

  it('enforces dimensional, currency, and UnitBasis compatibility rules on MODULO', async () => {
    const extraction = extractCostOnDemand(await parse(step('IFC4X3_ADD2', [...PROJECT,
      '#10=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(5500.),#7);',
      '#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(2.),#3);',
      '#12=IFCMEASUREWITHUNIT(IFCMONETARYMEASURE(5.),#5);',
      '#13=IFCMEASUREWITHUNIT(IFCMONETARYMEASURE(2.),#6);',
      '#14=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),#3);',
      '#15=IFCMEASUREWITHUNIT(IFCAREAMEASURE(1.),#4);',
      "#20=IFCCOSTVALUE('5500 mm',$,#10,$,$,$,$,$,$,$);",
      "#21=IFCCOSTVALUE('2 m',$,#11,$,$,$,$,$,$,$);",
      "#22=IFCCOSTVALUE('Length mod',$,$,$,$,$,$,$,.MODULO.,(#20,#21));",
      "#23=IFCCOSTVALUE('5 CHF',$,#12,$,$,$,$,$,$,$);",
      "#24=IFCCOSTVALUE('2 EUR',$,#13,$,$,$,$,$,$,$);",
      "#25=IFCCOSTVALUE('Mixed currency',$,$,$,$,$,$,$,.MODULO.,(#23,#24));",
      "#26=IFCCOSTVALUE('Ratio 2',$,IFCRATIOMEASURE(2.),$,$,$,$,$,$,$);",
      "#27=IFCCOSTVALUE('Money mod ratio',$,$,$,$,$,$,$,.MODULO.,(#23,#26));",
      "#28=IFCCOSTVALUE('Area 2',$,IFCAREAMEASURE(2.),$,$,$,$,$,$,$);",
      "#29=IFCCOSTVALUE('Length mod area',$,$,$,$,$,$,$,.MODULO.,(#21,#28));",
      "#30=IFCCOSTVALUE('10 CHF/m',$,IFCMONETARYMEASURE(10.),#14,$,$,$,$,$,$);",
      "#31=IFCCOSTVALUE('3 CHF/m',$,IFCMONETARYMEASURE(3.),#14,$,$,$,$,$,$);",
      "#32=IFCCOSTVALUE('3 CHF/m2',$,IFCMONETARYMEASURE(3.),#15,$,$,$,$,$,$);",
      "#33=IFCCOSTVALUE('Rate mod',$,$,$,$,$,$,$,.MODULO.,(#30,#31));",
      "#34=IFCCOSTVALUE('Rate dim mismatch',$,$,$,$,$,$,$,.MODULO.,(#30,#32));",
      "#35=IFCCOSTVALUE('Compound rate',$,$,#14,$,$,$,$,.MODULO.,(#30,#31));",
      "#36=IFCCOSTVALUE('Ratio rate',$,IFCNUMERICMEASURE(5.),#14,$,$,$,$,$,$);",
      "#37=IFCCOSTVALUE('Mixed ratio rate',$,$,$,$,$,$,$,.MODULO.,(#36,#26));",
      "#38=IFCCOSTVALUE('2 CHF',$,IFCMONETARYMEASURE(2.),$,$,$,$,$,$,$);",
      "#39=IFCCOSTVALUE('Mod with basis',$,$,#11,$,$,$,$,.MODULO.,(#23,#38));",
      "#40=IFCQUANTITYLENGTH('4 m',$,$,4.,$);",
      "#50=IFCCOSTITEM('rate-item',$,'Rate item',$,$,'R',$,(#33),(#40));",
      "#51=IFCCOSTITEM('basis-item',$,'Basis item',$,$,'B',$,(#39),(#40));",
    ])));

    expect(evaluateCostValue(extraction, 22)).toMatchObject({ Amount: '1.5', Dimension: 'length', Diagnostics: [] });
    expect(evaluateCostValue(extraction, 25)).toMatchObject({
      Amount: undefined,
      Diagnostics: expect.arrayContaining([expect.objectContaining({ Code: 'MIXED_CURRENCY', expressId: 25 })]),
    });
    for (const id of [27, 29, 34, 35, 37]) {
      expect(evaluateCostValue(extraction, id)).toMatchObject({
        Amount: undefined,
        Diagnostics: expect.arrayContaining([expect.objectContaining({ Code: 'INCOMPATIBLE_UNIT', expressId: id })]),
      });
    }
    expect(evaluateCostValue(extraction, 33)).toMatchObject({
      Amount: '1', Currency: 'CHF', Dimension: 'length', Diagnostics: [],
    });
    expect(evaluateCostItem(extraction, 50)).toMatchObject({
      Amount: '4', Currency: 'CHF', QuantityApplied: '4', Diagnostics: [],
    });
    // (5 CHF mod 2 CHF) per 2 m, applied to 4 m.
    expect(evaluateCostItem(extraction, 51)).toMatchObject({
      Amount: '2', Currency: 'CHF', QuantityApplied: '4', Diagnostics: [],
    });
  });

  it('normalizes implicit monetary operands against explicit rates and composes with category subtotals', async () => {
    const implicitRate = extractCostOnDemand(await parse(step('IFC4X3_ADD2', [
      "#1=IFCPROJECT('project',$,'Rates',$,$,$,$,$,#2);",
      '#2=IFCUNITASSIGNMENT((#3,#4));',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      "#4=IFCMONETARYUNIT('GBP');",
      '#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#6=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),#5);',
      "#10=IFCQUANTITYLENGTH('Length',$,$,3000.,$);",
      "#20=IFCCOSTVALUE('5000 per metre',$,IFCMONETARYMEASURE(5000.),#6,$,$,$,$,$,$);",
      "#21=IFCCOSTVALUE('2 per millimetre',$,IFCMONETARYMEASURE(2.),$,$,$,$,$,$,$);",
      "#22=IFCCOSTVALUE('Rate mod',$,$,$,$,$,$,$,.MODULO.,(#20,#21));",
      "#30=IFCCOSTITEM('item',$,'Item',$,$,'I',$,(#22),(#10));",
    ])));
    expect(evaluateCostItem(implicitRate, 30)).toMatchObject({
      Amount: '3000', Currency: 'GBP', QuantityApplied: '3', Diagnostics: [],
    });

    const categorized = extractCostOnDemand(await parse(step('IFC4X3_ADD2', [...PROJECT,
      "#10=IFCCOSTVALUE('Material',$,IFCMONETARYMEASURE(25.),$,$,$,'Material',$,$,$);",
      "#11=IFCCOSTVALUE('Material subtotal',$,$,$,$,$,'Material',$,$,$);",
      "#12=IFCCOSTVALUE('Bucket',$,IFCMONETARYMEASURE(10.),$,$,$,$,$,$,$);",
      "#13=IFCCOSTVALUE('Remainder',$,$,$,$,$,$,$,.MODULO.,(#11,#12));",
      "#20=IFCCOSTITEM('child',$,'Child',$,$,'C',$,(#10),$);",
      "#21=IFCCOSTITEM('parent',$,'Parent',$,$,'P',$,(#13),$);",
      "#30=IFCRELNESTS('nest',$,$,$,#21,(#20));",
    ])));
    expect(evaluateCostItem(categorized, 21)).toMatchObject({
      Amount: '5', Currency: 'CHF', Diagnostics: [],
    });

    const noCurrency = extractCostOnDemand(await parse(step('IFC4X3_ADD2', [
      "#1=IFCPROJECT('project',$,'No currency',$,$,$,$,$,$);",
      "#10=IFCCOSTVALUE('Five',$,IFCMONETARYMEASURE(5.),$,$,$,$,$,$,$);",
      "#11=IFCCOSTVALUE('Two',$,IFCMONETARYMEASURE(2.),$,$,$,$,$,$,$);",
      "#12=IFCCOSTVALUE('Mod',$,$,$,$,$,$,$,.MODULO.,(#10,#11));",
    ])));
    const evaluated = evaluateCostValue(noCurrency, 12);
    expect(evaluated).toMatchObject({
      Amount: '1', Currency: undefined, Dimension: undefined,
      Diagnostics: expect.arrayContaining([expect.objectContaining({ Code: 'MISSING_CURRENCY', Severity: 'warning' })]),
    });
    expect(evaluated.Diagnostics).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ Code: 'INCOMPATIBLE_UNIT' }),
    ]));
  });

  it.each(['IFC4', 'IFC4_ADD2_TC1', 'IFC4X1', 'IFC4X2'])(
    'preserves MODULO on %s extraction but refuses evaluation with UNSUPPORTED_APPLIED_VALUE',
    async (schema) => {
      const extraction = extractCostOnDemand(await parse(step(schema, [...PROJECT,
        "#10=IFCCOSTVALUE('Five',$,IFCMONETARYMEASURE(5.),$,$,$,$,$,$,$);",
        "#11=IFCCOSTVALUE('Two',$,IFCMONETARYMEASURE(2.),$,$,$,$,$,$,$);",
        "#12=IFCCOSTVALUE('Zero',$,IFCMONETARYMEASURE(0.),$,$,$,$,$,$,$);",
        "#13=IFCCOSTVALUE('Mod pair',$,$,$,$,$,$,$,.MODULO.,(#10,#11));",
        "#14=IFCCOSTVALUE('Mod single',$,$,$,$,$,$,$,.MODULO.,(#10));",
        "#15=IFCCOSTVALUE('Mod zero',$,$,$,$,$,$,$,.MODULO.,(#10,#12));",
        "#20=IFCCOSTITEM('item',$,'Item',$,$,'I',$,(#13),$);",
      ])));

      expect(extraction.SchemaVersion).toBe('IFC4');
      expect(extraction.CostValues.find(value => value.expressId === 13)?.ArithmeticOperator).toBe('MODULO');
      for (const id of [13, 14, 15]) {
        expect(evaluateCostValue(extraction, id)).toMatchObject({
          Amount: undefined,
          Diagnostics: expect.arrayContaining([
            expect.objectContaining({ Code: 'UNSUPPORTED_APPLIED_VALUE', Severity: 'error', expressId: id }),
          ]),
        });
      }
      expect(evaluateCostItem(extraction, 20)).toMatchObject({
        Amount: undefined,
        Diagnostics: expect.arrayContaining([
          expect.objectContaining({ Code: 'UNSUPPORTED_APPLIED_VALUE', Severity: 'error', expressId: 13 }),
        ]),
      });
    },
  );

  it('keeps IFC2X3 MODULO relationship inspectable while refusing evaluation with IFC2X3_PARTIAL_READ', async () => {
    const extraction = extractCostOnDemand(await parse(step('IFC2X3', [
      "#10=IFCCOSTVALUE('Total',$,$,$,$,$,'LABOUR',$);",
      "#11=IFCCOSTVALUE('Five',$,IFCMONETARYMEASURE(5.),$,$,$,'LABOUR',$);",
      "#12=IFCCOSTVALUE('Two',$,IFCMONETARYMEASURE(2.),$,$,$,'LABOUR',$);",
      '#20=IFCAPPLIEDVALUERELATIONSHIP(#10,(#11,#12),.MODULO.,$,$);',
    ])));

    expect(extraction.Relationships.find(row => row.expressId === 20)).toMatchObject({
      Type: 'IfcAppliedValueRelationship', ArithmeticOperator: 'MODULO',
      ComponentOfTotal: 10, Components: [11, 12],
    });
    const result = evaluateCostValue(extraction, 10);
    expect(result.Amount).toBeUndefined();
    expect(result.Diagnostics).toEqual([
      expect.objectContaining({ Code: 'IFC2X3_PARTIAL_READ', Severity: 'warning', expressId: 10 }),
    ]);
  });
});
