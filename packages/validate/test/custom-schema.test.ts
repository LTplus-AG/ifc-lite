/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { runInNewContext } from 'node:vm';
import { generateValidators } from '@ifc-lite/codegen';
import ts from 'typescript';
import { expect, it } from 'vitest';
import * as zod from 'zod';
import * as runtime from '../src/runtime/index.js';
import { loadSchema, validateDataStore, validateModel, validateStepText } from '../src/index.js';
import { keyString, oracleKey, ourKey } from '../parity/normalize.js';
import { compareFile } from '../parity/compare.js';

function generated(source: string) {
  const { files, coverage } = generateValidators(source);
  const modules = new Map<string, Record<string, unknown>>([['zod', zod], ['@ifc-lite/validate/runtime', runtime]]);
  function load(name: string): Record<string, unknown> {
    const existing = modules.get(name);
    if (existing) return existing;
    const file = name.replace('./', '').replace(/\.js$/, '.ts');
    const { outputText } = ts.transpileModule(files[file], { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
    const exports = {};
    modules.set(name, exports);
    runInNewContext(outputText, { exports, require: load });
    return exports;
  }
  return { coverage, schemas: load('./zod.js') as Record<string, zod.ZodType>, schema: load('./index.js').SCHEMA as runtime.SchemaRuntime };
}

it('applies resolved ARRAY index bounds and preserves unresolved bounds in generated safeParse (#11559, #11560)', () => {
  const { schemas, coverage, schema } = generated(`SCHEMA S;
CONSTANT L : INTEGER := SIZEOF([1,2,3]); END_CONSTANT;
TYPE UnknownArray = ARRAY [L:5] OF REAL; END_TYPE;
TYPE Triple = ARRAY [3:5] OF REAL; WHERE First : EXISTS(SELF[3]) AND (SELF[3] > 0); END_TYPE;
TYPE Alias = Triple; END_TYPE; END_SCHEMA;`);
  expect(coverage.unsupported.some(u => u.label === 'UnknownArray lower bound')).toBe(true);
  expect(schema.type('UnknownArray')).toMatchObject({ underlying: { high: 5 } });
  expect(schemas.UnknownArray.safeParse([1, 0, -1]).success).toBe(true);
  for (const type of [schemas.Triple, schemas.Alias]) {
    expect(type.safeParse([1, 0, -1]).success).toBe(true);
    expect(type.safeParse([-1, 0, 1]).success).toBe(false);
    expect(type.safeParse([1, 0]).success).toBe(false);
  }
});

it('evaluates enum and SELECT WHERE rules once for each applicable STEP value (#11560)', async () => {
  const { schema } = generated(`SCHEMA S;
TYPE E = ENUMERATION OF (YES, NO); WHERE Allowed : SELF = E.YES; END_TYPE;
TYPE Choice = SELECT (E); WHERE Allowed : SELF = E.YES; END_TYPE;
ENTITY Sample; Direct : E; Selected : Choice; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=SAMPLE(.YES.,E(.YES.));#2=SAMPLE(.NO.,E(.NO.));ENDSEC;', { schema });
  const rules = report.findings.filter(f => f.category === 'simpletype_rule');
  expect(rules.map(f => [f.instance, f.rule])).toEqual([[2, 'E.Allowed'], [2, 'Choice.Allowed'], [2, 'E.Allowed']]);
  expect(report.stats.typeRuleEvaluations).toBe(6);
});

it('reads colliding attributes through the named group of a multiple-parent entity', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY A; X : REAL; END_ENTITY; ENTITY B; X : REAL; END_ENTITY;
ENTITY C SUBTYPE OF (A,B); WHERE Different : SELF\\A.X <> SELF\\B.X; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C(1.,2.);#2=C(1.,1.);ENDSEC;', { schema });
  expect(report.findings.filter(f => f.rule === 'C.Different').map(f => f.instance)).toEqual([2]);
});

it('compares entity attributes with their declared SET or LIST semantics (#11560)', async () => {
  for (const [kind, expected] of [['SET', [6]], ['LIST', [3, 6]]] as const) {
    const { schema } = generated(`SCHEMA S; TYPE Members = ${kind} [1:?] OF INTEGER; END_TYPE;
ENTITY Bucket; Items : Members; END_ENTITY;
ENTITY Pair; A : Bucket; B : Bucket; WHERE Equal : A = B; Distinct : A :<>: B; END_ENTITY; END_SCHEMA;`);
    const report = await validateStepText('DATA;#1=BUCKET((1,2));#2=BUCKET((2,1));#3=PAIR(#1,#2);#4=BUCKET((1,3));#6=PAIR(#1,#4);ENDSEC;', { schema });
    expect(report.findings.filter(f => f.rule === 'Pair.Equal').map(f => f.instance)).toEqual(expected);
    expect(report.findings.filter(f => f.rule === 'Pair.Distinct')).toEqual([]);
  }
});

it('checks declared BINARY widths in bits in generated authoring schemas', () => {
  const { schemas } = generated('SCHEMA S; TYPE Octet = BINARY(8) FIXED; END_TYPE; TYPE Short = BINARY(5); END_TYPE; END_SCHEMA;');
  expect(schemas.Octet.safeParse('0FF').success).toBe(true);
  expect(schemas.Octet.safeParse('0F').success).toBe(false);
  expect(schemas.Short.safeParse('0F').success).toBe(true);
  expect(schemas.Short.safeParse('0FF').success).toBe(false);
});

it('validates padding bits before width for STEP and generated authoring BINARY values', async () => {
  const { schemas, schema } = generated(`SCHEMA S; TYPE Bits = BINARY; END_TYPE;
TYPE Five = BINARY(5); END_TYPE; TYPE Fixed = BINARY(5) FIXED; END_TYPE;
ENTITY Sample; A : Bits; B : Five; C : Fixed; END_ENTITY; END_SCHEMA;`);
  for (const type of [schemas.Bits, schemas.Five, schemas.Fixed]) {
    expect(type.safeParse('31F').success).toBe(true);
    expect(type.safeParse('3FF').success).toBe(false);
  }
  const report = await validateStepText('DATA;#1=SAMPLE("31F","31F","31F");#2=SAMPLE("3FF","3FF","3FF");ENDSEC;', { schema });
  expect(report.findings.filter(f => f.rule === 'invalid-type').map(f => [f.instance, f.attribute])).toEqual([[2, 'Sample.A'], [2, 'Sample.B'], [2, 'Sample.C']]);
});

it('retains INTEGER for EXPRESS literals and SIZEOF results (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Sample; N : INTEGER;
WHERE LiteralInteger : 'INTEGER' IN TYPEOF(5);
LiteralReal : 'REAL' IN TYPEOF(5);
CountInteger : 'INTEGER' IN TYPEOF(SIZEOF([N]));
CountReal : 'REAL' IN TYPEOF(SIZEOF([N])); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=SAMPLE(5);ENDSEC;', { schema });
  expect(report.findings.filter(f => f.category === 'entity_rule').map(f => f.rule)).toEqual(['Sample.LiteralReal', 'Sample.CountReal']);
});

it('distinguishes integral REAL and INTEGER STEP tokens in TYPEOF (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Sample; N : NUMBER;
WHERE IsReal : 'REAL' IN TYPEOF(N); IsInteger : 'INTEGER' IN TYPEOF(N); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=SAMPLE(5.);#2=SAMPLE(5);#3=SAMPLE(5.25);ENDSEC;', { schema });
  expect(report.findings.filter(f => f.category === 'entity_rule').map(f => [f.instance, f.rule])).toEqual([
    [1, 'Sample.IsInteger'], [2, 'Sample.IsReal'], [3, 'Sample.IsInteger'],
  ]);
});

it('counts every referencing role in the USEDIN bag (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Item;
WHERE Twice : SIZEOF(USEDIN(SELF, '')) = 2;
 FirstRole : SIZEOF(USEDIN(SELF, 'S.Link.First')) = 1; END_ENTITY;
ENTITY Link; First : Item; Second : Item; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=ITEM();#2=ITEM();#3=ITEM();#4=LINK(#1,#1);#5=LINK(#2,#3);ENDSEC;', { schema });
  expect(report.findings.filter(f => f.category === 'entity_rule').map(f => [f.instance, f.rule])).toEqual([
    [2, 'Item.Twice'], [3, 'Item.Twice'], [3, 'Item.FirstRole'],
  ]);
});

it('checks aggregate-valued UNIQUE using the declared order semantics (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; TYPE Members = SET OF INTEGER; END_TYPE;
ENTITY E; Items : Members; Ordered : LIST OF INTEGER; UNIQUE US : Items; UL : Ordered; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E((1,2),(1,2));#2=E((2,1),(2,1));#3=E((3,4),(1,2));ENDSEC;', { schema });
  expect(report.findings.filter(f => f.category === 'unique_rule').map(f => [f.instance, f.rule])).toEqual([[2,'E.US'], [3,'E.UL']]);
});

it('runs authoring math and resolves the renamed explicit field (#11646)', () => {
  const { schemas } = generated(`SCHEMA S; ENTITY Point; X : REAL; END_ENTITY;
ENTITY IntPoint SUBTYPE OF (Point); SELF\\Point.X RENAMED IntegerX : INTEGER;
WHERE Positive : SIN(IntegerX) > 0.; END_ENTITY; END_SCHEMA;`);
  expect(schemas.IntPoint.safeParse({ IntegerX: 1 }).success).toBe(true);
  expect(schemas.IntPoint.safeParse({ IntegerX: 0 }).success).toBe(false);
  expect(schemas.IntPoint.safeParse({ X: 1 }).success).toBe(false);
});

it('keeps inherited WHERE rules bound to a renamed attribute when its old name is reused (#11647)', async () => {
  const { schema, schemas } = generated(`SCHEMA S; ENTITY A; X : INTEGER; WHERE Positive : X > 0; END_ENTITY;
ENTITY B SUBTYPE OF (A); SELF\\A.X RENAMED Y : INTEGER; X : INTEGER; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=B(-1,1);#2=B(1,-1);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[1, 'A.Positive']]);
  expect(schemas.B.safeParse({ Y: -1, X: 1 }).success).toBe(false);
  expect(schemas.B.safeParse({ Y: 1, X: -1 }).success).toBe(true);
});

it('retains one authoring slot through successive renames (#11646)', () => {
  const { schemas } = generated(`SCHEMA S; ENTITY A; X : INTEGER; WHERE Valid : X > 0; END_ENTITY;
ENTITY B SUBTYPE OF (A); SELF\\A.X RENAMED Y : INTEGER; WHERE ValidY : Y > 0; END_ENTITY;
ENTITY C SUBTYPE OF (B); SELF\\B.Y RENAMED Zed : INTEGER; END_ENTITY; END_SCHEMA;`);
  for (const [entity, name] of [['A', 'X'], ['B', 'Y'], ['C', 'Zed']]) {
    for (const key of ['X', 'Y', 'Zed']) expect(schemas[entity].safeParse({ [key]: 1 }).success).toBe(key === name);
    expect(schemas[entity].safeParse({ [name]: 0 }).success).toBe(false);
  }
});

it('compares SELECT tags and values consistently for SET uniqueness (#11647)', async () => {
  const { schema, schemas } = generated(`SCHEMA S; TYPE A = INTEGER; END_TYPE; TYPE B = INTEGER; END_TYPE;
TYPE Choice = SELECT (A,B); END_TYPE; ENTITY Sample; Members : SET OF Choice; END_ENTITY; END_SCHEMA;`);
  for (const [tag, value, valid] of [['B', 1, true], ['A', 1, false], ['A', 2, true]] as const) {
    const members = [{ typed: { type: 'A', value: 1 } }, { typed: { type: tag, value } }];
    expect(schemas.Sample.safeParse({ Members: members }).success).toBe(valid);
    const report = await validateStepText(`DATA;#1=SAMPLE((A(1),${tag}(${value})));ENDSEC;`, { schema, categories: ['schema'] });
    expect(report.valid).toBe(valid);
  }
});

it('executes a supported constructor attribute beside a failed unrelated DERIVE (#11646)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; ENTITY Bad; DERIVE Flag : LOGICAL := Mystery(1); END_ENTITY;
ENTITY Good; Flag : LOGICAL; END_ENTITY; ENTITY Probe; WHERE Pass : Good(TRUE).Flag;
Fail : Good(FALSE).Flag; Unsupported : Bad().Flag; END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported.map(row => [row.owner, row.label])).toEqual([['Bad','Flag'], ['Probe','Unsupported']]);
  const report = await validateStepText('DATA;#1=PROBE();ENDSEC;', {schema, categories: ['entity_rule']});
  expect(report.findings.map(f => f.rule)).toEqual(['Probe.Fail']);
});

it('preserves typed SELECT identity in compiled SET assignment (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; TYPE A = INTEGER; END_TYPE; TYPE B = INTEGER; END_TYPE;
TYPE Choice = SELECT (A,B); END_TYPE; ENTITY Sample; Items : LIST OF Choice;
WHERE W : CountItems(Items) = 2; END_ENTITY;
FUNCTION CountItems(X : SET OF Choice) : INTEGER; RETURN(SIZEOF(X)); END_FUNCTION; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=SAMPLE((A(1),B(1)));#2=SAMPLE((A(1),A(1)));#3=SAMPLE((A(1),A(2)));ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.instance,f.rule])).toEqual([[2,'Sample.W']]);
});

it('agrees on SET size, membership and equality for typed and untagged values (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; TYPE A = INTEGER; END_TYPE; TYPE B = INTEGER; END_TYPE;
ENTITY Probe; WHERE
Mixed : (A(1) = 1) AND (1 IN [A(1)]) AND (A(1) IN [1]);
TaggedFirst : EXISTS(CountMembers([A(1),1]));
BareFirst : EXISTS(CountMembers([1,A(1)]));
DistinctTags : (A(1) <> B(1)) AND NOT (B(1) IN [A(1)]) AND (CountMembers([A(1),B(1)]) = 2);
DistinctValues : CountMembers([A(1),2]) = 2;
END_ENTITY; FUNCTION CountMembers(X : SET OF GENERIC) : INTEGER; RETURN(SIZEOF(X)); END_FUNCTION; END_SCHEMA;`);
  const report = await validateStepText('DATA;#7=PROBE();ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.notEvaluated).toEqual([]);
  expect(report.stats.entityRuleEvaluations).toBe(5);
  expect(report.findings.map(f => [f.rule, f.category])).toEqual([
    ['Probe.TaggedFirst', 'evaluation_error'], ['Probe.BareFirst', 'evaluation_error'],
  ]);
});

it('retains REAL arithmetic results in generated TYPEOF rules (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY E; N : REAL; I : INTEGER; WHERE
Quotient : 'REAL' IN TYPEOF(N / 1.); IntegerQuotient : 'REAL' IN TYPEOF(I / I);
Sum : 'REAL' IN TYPEOF(I + N); Product : 'REAL' IN TYPEOF(N * I);
Difference : 'REAL' IN TYPEOF(N - N); Negative : 'REAL' IN TYPEOF(-N);
Whole : 'INTEGER' IN TYPEOF(I + I); Truncated : 'INTEGER' IN TYPEOF(N DIV I);
Opposite : 'INTEGER' IN TYPEOF(N / 1.); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E(5.,1);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(9);
  expect(report.findings.map(f => f.rule)).toEqual(['E.Opposite']);
});

it('compares SET OF BINARY members by bit value through STEP validation (#11647)', async () => {
  const { schema } = generated('SCHEMA S; ENTITY E; Items : SET OF BINARY; END_ENTITY; END_SCHEMA;');
  const report = await validateStepText('DATA;#1=E(("0FF","0ff"));#2=E(("0FF","0fe"));#3=E(("01F","31f"));ENDSEC;', { schema, categories: ['schema'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[1, 'invalid-type']]);
});

it('applies BLENGTH in generated BINARY refinements (#11647)', () => {
  const { schemas } = generated('SCHEMA S; TYPE Bits = BINARY; WHERE Eight : BLENGTH(SELF) = 8; END_TYPE; END_SCHEMA;');
  expect(schemas.Bits.safeParse('0FF').success).toBe(true);
  expect(schemas.Bits.safeParse('0F').success).toBe(false);
});

it('indexes nested ARRAY attributes with both declared bounds (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY E; Items : ARRAY [2:3] OF ARRAY [0:1] OF INTEGER;
WHERE First : EXISTS(Items[2][0]) AND (Items[2][0] = 10); Last : EXISTS(Items[3][1]) AND (Items[3][1] = 40); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E(((10,20),(30,40)));#2=E(((99,20),(30,40)));#3=E(((10,20),(30,99)));ENDSEC;', { schema });
  expect(report.findings.filter(f => f.rule === 'E.First' || f.rule === 'E.Last').map(f => [f.instance, f.rule])).toEqual([[2, 'E.First'], [3, 'E.Last']]);
});

it('uses the declaring parent slot for UNIQUE, INVERSE and USEDIN (#11647)', async () => {
  const { schema } = generated(`SCHEMA S;
ENTITY Item;
INVERSE Links : SET [0:?] OF A FOR X;
WHERE ViaInverse : SIZEOF(Links) = 1; ViaRole : SIZEOF(USEDIN(SELF,'S.A.X')) = 1;
END_ENTITY;
ENTITY A; X : Item; UNIQUE UA : X; END_ENTITY;
ENTITY B; X : Item; UNIQUE UB : X; END_ENTITY;
ENTITY C SUBTYPE OF (A,B); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=ITEM();#2=ITEM();#3=ITEM();#4=C(#1,#3);#5=C(#2,#3);#6=C(#2,#7);#7=ITEM();ENDSEC;', { schema });
  expect(report.findings.filter(f => f.category === 'unique_rule').map(f => [f.rule, f.instance])).toEqual([['A.UA', 6], ['B.UB', 5]]);
  for (const rule of ['Item.ViaInverse', 'Item.ViaRole']) {
    expect(report.findings.filter(f => f.rule === rule).map(f => f.instance)).toEqual([2, 3, 7]);
  }
});

it('selects evaluation errors across type, entity and global rules (#11647)', async () => {
  const { schema } = generated(`SCHEMA S;
FUNCTION Probe(N : INTEGER) : BOOLEAN;
LOCAL Missing : INTEGER; END_LOCAL;
IF N = 1 THEN CASE Missing OF 1 : RETURN(TRUE); END_CASE; END_IF;
RETURN(N <> 2); END_FUNCTION;
TYPE Num = INTEGER; WHERE T : Probe(SELF); END_TYPE;
ENTITY E; N : Num; WHERE W : Probe(N); END_ENTITY;
RULE Population FOR (E); WHERE G : Probe(SIZEOF(E)); END_RULE;
END_SCHEMA;`);
  const run = (records: string) => validateStepText('DATA;' + records + 'ENDSEC;', { schema, categories: ['evaluation_error'] });
  const errors = await run('#1=E(1);');
  expect(errors.valid).toBe(false);
  expect(errors.findings.map(f => [f.category, f.rule])).toEqual([
    ['evaluation_error', 'Num.T'], ['evaluation_error', 'E.W'], ['evaluation_error', 'Population.G'],
  ]);
  const ordinary = '#1=E(2);#2=E(2);';
  const all = await validateStepText('DATA;' + ordinary + 'ENDSEC;', { schema, categories: ['simpletype_rule', 'entity_rule', 'global_rule'] });
  expect(new Set(all.findings.map(f => f.rule))).toEqual(new Set(['Num.T', 'E.W', 'Population.G']));
  for (const records of [ordinary, '#1=E(0);#2=E(0);#3=E(0);']) {
    expect(await run(records)).toMatchObject({ valid: true, findings: [] });
  }
});

it('resolves an inherited UNIQUE attribute in the rule owner context (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Root; X : INTEGER; END_ENTITY;
ENTITY A SUBTYPE OF (Root); UNIQUE UA : X; END_ENTITY;
ENTITY B; X : INTEGER; END_ENTITY;
ENTITY C SUBTYPE OF (A,B); END_ENTITY; END_SCHEMA;`);
  for (const [second, expected] of [['1,20', [2]], ['2,10', []]] as const) {
    const report = await validateStepText(`DATA;#1=C(1,10);#2=C(${second});ENDSEC;`, { schema, categories: ['unique_rule'] });
    expect(report.findings.map(f => [f.rule, f.instance])).toEqual(expected.map(id => ['A.UA', id]));
  }
});

it('validates members and their rules through a defined SELECT alias (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; TYPE A = INTEGER; WHERE Positive : SELF > 0; END_TYPE;
TYPE B = INTEGER; END_TYPE; ENTITY Node; END_ENTITY; ENTITY Other; END_ENTITY;
TYPE Choice = SELECT (A, Node); END_TYPE; TYPE FirstChoice = Choice; END_TYPE;
TYPE Alias2 = FirstChoice; END_TYPE; ENTITY E; V : Alias2; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=NODE();#2=OTHER();#3=E(A(1));#4=E(#1);#5=E(B(1));#6=E(1);#7=E(#2);#8=E(A(-1));#9=E(A(.T.));ENDSEC;', { schema, categories: ['schema', 'simpletype_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[5, 'invalid-type'], [6, 'invalid-type'], [7, 'invalid-type'], [8, 'A.Positive'], [9, 'invalid-type']]);
  expect(report.stats.typeRuleEvaluations).toBe(2);
});

it('counts LOGICAL UNKNOWN in UNIQUE while omitting unset optional values (#11647)', async () => {
  const { schema } = generated('SCHEMA S; ENTITY E; X : OPTIONAL LOGICAL; UNIQUE U : X; END_ENTITY; END_SCHEMA;');
  const report = await validateStepText('DATA;#1=E(.U.);#2=E(.T.);#3=E(.F.);#4=E($);#5=E($);#6=E(.U.);ENDSEC;', { schema, categories: ['schema', 'unique_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[6, 'E.U']]);
});

it('distinguishes LOGICAL UNKNOWN from a missing value in TYPEOF (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY E; X : OPTIONAL LOGICAL;
WHERE EmptyTypes : SIZEOF(TYPEOF(X)) = 0;
 HasLogical : 'LOGICAL' IN TYPEOF(X);
 HasBoolean : 'BOOLEAN' IN TYPEOF(X); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E(.U.);#2=E($);#3=E(.T.);#4=E(.F.);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([
    [1, 'E.EmptyTypes'], [1, 'E.HasBoolean'], [2, 'E.HasLogical'], [2, 'E.HasBoolean'],
    [3, 'E.EmptyTypes'], [4, 'E.EmptyTypes'],
  ]);
});

it('requires an explicit aggregate repetition count to be a nonnegative integer (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY E; N : OPTIONAL INTEGER; Expected : INTEGER;
WHERE Repeated : SIZEOF([9, 1:N]) = Expected;
 Singleton : SIZEOF([1]) = 1; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E($,2);#2=E(0,1);#3=E(2,3);#4=E(2,2);#5=E(-1,1);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.instance, f.category, f.rule])).toEqual([
    [1, 'evaluation_error', 'E.Repeated'], [4, 'entity_rule', 'E.Repeated'], [5, 'evaluation_error', 'E.Repeated'],
  ]);
  expect(report.stats.entityRuleEvaluations).toBe(10);
});

it('preserves UNKNOWN in defined LOGICAL authoring types and ordinary strings (#11647)', () => {
  const { schemas } = generated(`SCHEMA S; TYPE Flag = LOGICAL; END_TYPE;
TYPE OnlyUnknown = Flag; WHERE W : SELF = UNKNOWN; END_TYPE;
TYPE Label = STRING; WHERE W : SELF = 'UNKNOWN'; END_TYPE; END_SCHEMA;`);
  expect(schemas.OnlyUnknown.safeParse('UNKNOWN').success).toBe(true);
  for (const value of [true, false]) expect(schemas.OnlyUnknown.safeParse(value).success).toBe(false);
  expect(schemas.Label.safeParse('UNKNOWN').success).toBe(true);
  expect(schemas.Label.safeParse('other').success).toBe(false);
});

it('returns rule evaluation errors from generated defined-type safeParse (#11647)', () => {
  const { schemas } = generated(`SCHEMA S; FUNCTION Probe(N : INTEGER) : BOOLEAN;
LOCAL Missing : INTEGER; END_LOCAL;
IF N = 1 THEN CASE Missing OF 1 : RETURN(TRUE); END_CASE; END_IF;
RETURN(N = 0); END_FUNCTION;
TYPE Num = INTEGER; WHERE Allowed : Probe(SELF); END_TYPE; END_SCHEMA;`);
  expect(schemas.Num.safeParse(0).success).toBe(true);
  expect(schemas.Num.safeParse(2).error?.issues).toMatchObject([{ code: 'custom', message: expect.stringContaining('Num.Allowed: Probe') }]);
  expect(schemas.Num.safeParse(1).error?.issues).toMatchObject([{ code: 'custom', message: expect.stringContaining('Num.Allowed: evaluation_error: CASE selector is indeterminate') }]);
});

it('returns local entity evaluation errors alongside ordinary violations (#11647)', () => {
  const { schemas } = generated(`SCHEMA S; ENTITY E; N : OPTIONAL INTEGER; Flag : BOOLEAN;
WHERE One : SIZEOF([1:N]) = 1; Enabled : Flag; END_ENTITY; END_SCHEMA;`);
  expect(schemas.E.safeParse({ N: 1, Flag: true }).success).toBe(true);
  expect(schemas.E.safeParse({ N: 0, Flag: true }).error?.issues).toMatchObject([{ code: 'custom', message: expect.stringContaining('E.One: SIZEOF') }]);
  expect(schemas.E.safeParse({ Flag: false }).error?.issues).toMatchObject([
    { code: 'custom', message: expect.stringContaining('E.One: evaluation_error: aggregate repetition count') },
    { code: 'custom', message: expect.stringContaining('E.Enabled: Flag') },
  ]);
});

it('combines parent constructors into their declared subtype slots (#11647)', async () => {
  const { schema } = generated(`SCHEMA S;
ENTITY A; X : INTEGER; END_ENTITY;
ENTITY B; Y : INTEGER; END_ENTITY;
ENTITY C SUBTYPE OF (A,B); Z : INTEGER; END_ENTITY;
FUNCTION MakeC(I, J : INTEGER) : C; RETURN(C(30) || A(I) || B(J)); END_FUNCTION;
ENTITY Probe; First : INTEGER; Second : INTEGER;
WHERE FromA : NVL(MakeC(1,2).X, -1) = First;
 FromB : NVL(MakeC(1,2).Y, -1) = Second;
 FromC : MakeC(1,2).Z = 30; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=PROBE(1,2);#2=PROBE(2,1);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(6);
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[2, 'Probe.FromA'], [2, 'Probe.FromB']]);
});

it('evaluates local enum comparisons through direct and aliased authoring attributes (#11647)', () => {
  const { schemas } = generated(`SCHEMA S; TYPE E = ENUMERATION OF (YES, NO); END_TYPE;
TYPE FirstChoice = E; END_TYPE; TYPE SecondChoice = FirstChoice; END_TYPE;
ENTITY Direct; Item : E; WHERE Allowed : Item = E.YES; END_ENTITY;
ENTITY Indirect; Item : SecondChoice; WHERE Allowed : Item = E.YES; END_ENTITY; END_SCHEMA;`);
  for (const name of ['Direct', 'Indirect']) {
    expect(schemas[name].safeParse({ Item: 'YES' }).success).toBe(true);
    expect(schemas[name].safeParse({ Item: 'NO' }).error?.issues).toMatchObject([{ message: expect.stringContaining(name + '.Allowed') }]);
  }
});

it('distinguishes an unset USEDIN role from the explicit empty role (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Item; Role : OPTIONAL STRING; Expected : INTEGER;
WHERE Count : SIZEOF(USEDIN(SELF, Role)) = Expected; END_ENTITY;
ENTITY Link; Target : Item; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText("DATA;#1=ITEM($,0);#2=ITEM('',1);#3=ITEM('S.LINK.TARGET',1);#4=ITEM('S.LINK.OTHER',0);#5=ITEM($,1);#6=LINK(#1);#7=LINK(#2);#8=LINK(#3);#9=LINK(#4);#10=LINK(#5);ENDSEC;", { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(5);
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[5, 'Item.Count']]);
});

it('preserves REAL and INTEGER types and values through ABS (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Sample; R : REAL; I : INTEGER;
WHERE RealType : 'REAL' IN TYPEOF(ABS(R)); IntegerType : 'INTEGER' IN TYPEOF(ABS(I));
 WrongReal : 'INTEGER' IN TYPEOF(ABS(R)); WrongInteger : 'REAL' IN TYPEOF(ABS(I));
 Magnitudes : (ABS(R) = 5) AND (ABS(I) = 5); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=SAMPLE(-5.,-5);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(5);
  expect(report.findings.map(f => f.rule)).toEqual(['Sample.WrongReal', 'Sample.WrongInteger']);
});

it('evaluates both TYPEOF forms on SELECT WHERE SELF entity references (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Node; END_ENTITY; ENTITY Child SUBTYPE OF (Node); END_ENTITY;
ENTITY Other; END_ENTITY; TYPE Choice = SELECT (Node, Other);
WHERE Fast : 'S.NODE' IN TYPEOF(SELF); Full : SIZEOF(TYPEOF(SELF) * ['S.NODE']) = 1; END_TYPE;
ENTITY E; V : Choice; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=NODE();#2=CHILD();#3=OTHER();#4=E(#1);#5=E(#2);#6=E(#3);ENDSEC;', { schema, categories: ['schema', 'simpletype_rule'] });
  expect(report.stats.typeRuleEvaluations).toBe(6);
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[6, 'Choice.Fast'], [6, 'Choice.Full']]);
});

it('validates and reads each parent’s same-named inverse independently (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY A; INVERSE Links : SET [1:?] OF RA FOR Target; END_ENTITY;
ENTITY B; INVERSE Links : SET [1:?] OF RB FOR Target; END_ENTITY;
ENTITY C SUBTYPE OF (A,B); WHERE AHas : SIZEOF(SELF\\A.Links) > 0; BHas : SIZEOF(SELF\\B.Links) > 0; END_ENTITY;
ENTITY RA; Target : A; END_ENTITY; ENTITY RB; Target : B; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C();#2=C();#3=C();#4=C();#5=RA(#1);#6=RB(#2);#7=RA(#3);#8=RB(#3);ENDSEC;', { schema, categories: ['entity_rule', 'schema'] });
  expect(report.findings.filter(f => f.rule === 'inverse-cardinality').map(f => [f.instance, f.message.split(' OF ')[1]])).toEqual([
    [1, 'RB FOR Target has 0'], [2, 'RA FOR Target has 0'], [4, 'RA FOR Target has 0'], [4, 'RB FOR Target has 0'],
  ]);
  expect(report.findings.filter(f => f.category === 'entity_rule').map(f => [f.instance, f.rule])).toEqual([
    [1, 'C.BHas'], [2, 'C.AHas'], [4, 'C.AHas'], [4, 'C.BHas'],
  ]);
  expect(report.findings.filter(f => f.rule === 'inverse-cardinality').map(f => f.attribute)).toEqual([
    'B.Links', 'A.Links', 'A.Links', 'B.Links',
  ]);
  expect(report.findings.filter(f => f.rule === 'inverse-cardinality').map(f => ourKey(f).rule)).toEqual([
    'inverse-cardinality:b.links', 'inverse-cardinality:a.links',
    'inverse-cardinality:a.links', 'inverse-cardinality:b.links',
  ]);
});

it('resolves an intermediate parent’s inherited inverse in its own group (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY A; INVERSE Links : SET [1:?] OF RA FOR Target; END_ENTITY;
ENTITY Mid SUBTYPE OF (A); END_ENTITY;
ENTITY B; INVERSE Links : SET [1:?] OF RB FOR Target; END_ENTITY;
ENTITY C SUBTYPE OF (Mid,B); WHERE MidHas : SIZEOF(SELF\\Mid.Links) > 0; BHas : SIZEOF(SELF\\B.Links) > 0; END_ENTITY;
ENTITY RA; Target : A; END_ENTITY; ENTITY RB; Target : B; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C();#2=C();#3=C();#4=RA(#1);#5=RB(#2);#6=RA(#3);#7=RB(#3);ENDSEC;', { schema, categories: ['entity_rule', 'schema'] });
  expect(report.stats.entityRuleEvaluations).toBe(6);
  expect(report.findings.filter(f => f.category === 'entity_rule').map(f => [f.instance, f.rule])).toEqual([[1, 'C.BHas'], [2, 'C.MidHas']]);
  expect(report.findings.filter(f => f.rule === 'inverse-cardinality').map(f => [f.instance, f.message.split(' OF ')[1]])).toEqual([
    [1, 'RB FOR Target has 0'], [2, 'RA FOR Target has 0'],
  ]);
});

it('reads qualified derived attributes through direct and intermediate parents (#11647)', async () => {
  const { schema } = generated(`SCHEMA S;
ENTITY A; LeftValue : BOOLEAN; DERIVE Flag : BOOLEAN := LeftValue; END_ENTITY;
ENTITY Mid SUBTYPE OF (A); END_ENTITY;
ENTITY B; RightValue : BOOLEAN; DERIVE Flag : BOOLEAN := RightValue; END_ENTITY;
ENTITY C SUBTYPE OF (Mid,B);
WHERE Different : SELF\\B.Flag <> SELF\\A.Flag;
 LeftSet : SELF\\Mid.Flag;
 RightSet : SELF\\B.Flag;
END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C(.T.,.F.);#2=C(.F.,.T.);#3=C(.T.,.T.);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(9);
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[1, 'C.RightSet'], [2, 'C.LeftSet'], [3, 'C.Different']]);
});

it('checks both bounds before indexed assignment in a generated function (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; FUNCTION WriteAt(I : INTEGER) : INTEGER;
LOCAL A : ARRAY [3:4] OF INTEGER := [1,2]; END_LOCAL;
A[I] := 9; RETURN(A[3] + A[4]); END_FUNCTION;
ENTITY E; I : INTEGER; Expected : INTEGER; WHERE W : EXISTS(WriteAt(I)) AND (WriteAt(I) = Expected); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E(2,3);#2=E(5,3);#3=E(3,11);#4=E(4,10);#5=E(4,11);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(5);
  expect(report.findings.map(f => [f.instance, f.rule, f.category])).toEqual([
    [1, 'E.W', 'evaluation_error'], [2, 'E.W', 'evaluation_error'], [5, 'E.W', 'entity_rule'],
  ]);
});

it('preserves declared REAL results for numeric builtins in generated rules (#11647)', async () => {
  const calls = ['SQRT(N)', 'SIN(0)', 'COS(0)', 'TAN(0)', 'ASIN(0)', 'ACOS(1)', 'ATAN(0,1)', 'EXP(0)', 'LOG(1)', 'LOG2(1)', 'LOG10(1)'];
  const checks = calls.map((call, i) => `W${i} : 'REAL' IN TYPEOF(${call});`).join('\n');
  const { schema } = generated(`SCHEMA S; ENTITY E; N : REAL; WHERE ${checks}
ValueOK : SQRT(N) = 2; WrongType : 'INTEGER' IN TYPEOF(SQRT(N)); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E(4.);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(calls.length + 2);
  expect(report.findings.map(f => f.rule)).toEqual(['E.WrongType']);
});

it('counts Unicode characters in generated LENGTH rules (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY E; Text : STRING; Expected : INTEGER;
WHERE Count : LENGTH(Text) = Expected; Kind : 'INTEGER' IN TYPEOF(LENGTH(Text)); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText("DATA;#1=E('😀',1);#2=E('a😀b',3);#3=E('',0);#4=E('😀',2);ENDSEC;", { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(8);
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[4, 'E.Count']]);
});

it('enforces the declared length when initializing a local ARRAY (#11647)', async () => {
  for (const [initializer, index, invalid] of [
    ['[1,2,3]', 5, true], ['[1]', 3, true], ['[1,2]', 3, false], ['[1,2]', 4, false], ['[?,2]', 3, false],
  ] as const) {
    const { schema } = generated(`SCHEMA S; FUNCTION WriteAt(I : INTEGER) : INTEGER;
LOCAL A : ARRAY [3:4] OF ${initializer.includes('?') ? 'OPTIONAL ' : ''}INTEGER := ${initializer}; END_LOCAL;
A[I] := 9; RETURN(A[I]); END_FUNCTION;
ENTITY E; WHERE W : EXISTS(WriteAt(${index})) AND (WriteAt(${index}) = 9); END_ENTITY; END_SCHEMA;`);
    const report = await validateStepText('DATA;#1=E();ENDSEC;', { schema, categories: ['entity_rule'] });
    expect(report.stats.entityRuleEvaluations).toBe(1);
    expect(report.findings.map(f => [f.category, f.rule])).toEqual(invalid ? [['evaluation_error', 'E.W']] : []);
  }
});

it('applies EXPRESS IN precedence and instance equality in public WHERE rules (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Node; N : INTEGER; END_ENTITY;
ENTITY Probe; A : Node; B : Node; WHERE
  Pending : 1 IN [?,2]; UnknownResult : (1 IN [?,2]) = UNKNOWN;
  MissingLeft : (? IN []) = UNKNOWN; MissingRight : (1 IN ?) = UNKNOWN;
  MatchLast : (1 IN [?,1]) = TRUE; MatchFirst : (1 IN [1,?]) = TRUE;
  Miss : (1 IN [2,3]) = FALSE; Empty : (1 IN []) = FALSE;
  SameInstance : A IN [A]; DistinctInstances : NOT (A IN [B]);
  FalseControl : 1 IN [2,3]; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=NODE(1);#2=NODE(1);#3=PROBE(#1,#2);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(11);
  expect(report.findings.map(f => f.rule)).toEqual(['Probe.FalseControl']);
});

it('respects OPTIONAL ARRAY elements in entity constructors and assignments (#11647)', async () => {
  const { schema } = generated(`SCHEMA S;
TYPE Sparse = ARRAY [1:2] OF OPTIONAL INTEGER; END_TYPE;
ENTITY Box; Items : Sparse; END_ENTITY;
ENTITY Full; Items : ARRAY [1:2] OF INTEGER; END_ENTITY;
FUNCTION EditBox : Box; LOCAL V : Box := Box([1,1]); END_LOCAL;
V.Items := [?,2]; RETURN(V); END_FUNCTION;
FUNCTION EditFull : Full; LOCAL V : Full := Full([1,1]); END_LOCAL;
V.Items := [?,2]; RETURN(V); END_FUNCTION;
ENTITY Probe; WHERE
 SparseCtor : (NOT EXISTS(Box([?,2]).Items[1])) AND EXISTS(Box([?,2]).Items[2]) AND (Box([?,2]).Items[2] = 2);
 SparseEdit : (NOT EXISTS(EditBox().Items[1])) AND EXISTS(EditBox().Items[2]) AND (EditBox().Items[2] = 2);
 DenseCtor : EXISTS(Full([1,2]).Items[2]) AND (Full([1,2]).Items[2] = 2);
 BadCtor : Full([?,2]).Items[2] = 2;
 BadEdit : EditFull().Items[2] = 2;
END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=PROBE();ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(5);
  expect(report.findings.map(f => [f.rule, f.category])).toEqual([['Probe.BadCtor', 'evaluation_error'], ['Probe.BadEdit', 'evaluation_error']]);
});

it('reports a failing derived UNIQUE tuple and continues the population (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; FUNCTION KeyOf(N : INTEGER) : INTEGER;
CASE N OF 1 : RETURN(1); OTHERWISE : RETURN(2); END_CASE; END_FUNCTION;
ENTITY E; N : OPTIONAL INTEGER; DERIVE K : INTEGER := KeyOf(N); UNIQUE U : K; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E($);#2=E(1);#3=E(1);ENDSEC;', { schema, categories: ['unique_rule'] });
  expect(report.findings.map(f => [f.category, f.rule, f.instance])).toEqual([
    ['evaluation_error', 'E.U', 1], ['unique_rule', 'E.U', 3],
  ]);
});

it('resolves entity references inside typed aggregate SELECT members (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Item; N : INTEGER; END_ENTITY;
TYPE Items = LIST OF Item; END_TYPE; TYPE Choice = SELECT (Items, Item); END_TYPE;
ENTITY E; X : Choice; WHERE Different : EXISTS(X[1].N) AND EXISTS(X[2].N) AND (X[1].N <> X[2].N); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=ITEM(1);#2=ITEM(1);#3=ITEM(2);#4=E(ITEMS((#1,#2)));#5=E(ITEMS((#1,#3)));ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.rule, f.instance])).toEqual([['E.Different', 4]]);
});

it('intersects and subtracts entity SET members by instance identity (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Item; N : INTEGER; END_ENTITY;
ENTITY E; A : SET OF Item; B : SET OF Item; X : Item; WHERE
 Intersection : SIZEOF(A * B) = 0; Difference : SIZEOF(A - B) = 1;
 ScalarDifference : SIZEOF(A - X) = 1; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=ITEM(1);#2=ITEM(1);#3=E((#1),(#2),#2);#4=E((#1),(#1),#1);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.rule, f.instance])).toEqual([
    ['E.Intersection', 4], ['E.Difference', 4], ['E.ScalarDifference', 4],
  ]);
});

it('checks element optionality on indexed writes (#11647)', async () => {
  for (const optional of [true, false]) {
    const { schema } = generated(`SCHEMA S; TYPE Pair = ARRAY [1:2] OF ${optional ? 'OPTIONAL ' : ''}INTEGER; END_TYPE;
FUNCTION Clear : BOOLEAN; LOCAL A : Pair := [1,2]; END_LOCAL;
A[1] := ?; RETURN((NOT EXISTS(A[1])) AND EXISTS(A[2]) AND (A[2] = 2)); END_FUNCTION;
ENTITY E; WHERE W : Clear(); END_ENTITY; END_SCHEMA;`);
    const report = await validateStepText('DATA;#1=E();ENDSEC;', { schema, categories: ['entity_rule'] });
    expect(report.stats.entityRuleEvaluations).toBe(1);
    expect(report.findings.map(f => f.category)).toEqual(optional ? [] : ['evaluation_error']);
  }
});

it('checks mandatory elements inside nested ARRAY values (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; TYPE Row = ARRAY [1:2] OF INTEGER; END_TYPE;
ENTITY Matrix; Rows : ARRAY [1:2] OF OPTIONAL Row; END_ENTITY;
ENTITY E; WHERE Valid : EXISTS(Matrix([?,[3,4]]).Rows[2][1]) AND (Matrix([?,[3,4]]).Rows[2][1] = 3);
Invalid : Matrix([[?,2],[3,4]]).Rows[2][1] = 3; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E();ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.category, f.rule])).toEqual([['evaluation_error', 'E.Invalid']]);
});

it('preserves indeterminate aggregate comparisons in IN (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY E; WHERE
  Uncertain : ([1,2] IN [[?,2],[3,4]]) = UNKNOWN;
  Negated : (NOT ([1,2] IN [[?,2]])) = UNKNOWN;
  MatchLast : [1,2] IN [[?,2],[1,2]];
  Miss : ([1,2] IN [[3,4]]) = FALSE; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E();ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(4);
  expect(report.findings).toEqual([]);
});

it('uses the same character positions for LENGTH, string indexing and substrings (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY E; Text : STRING; Expected : STRING; WHERE
  Count : LENGTH(Text) = 3; Middle : EXISTS(Text[2]) AND (Text[2] = Expected);
  Tail : EXISTS(Text[2:3]) AND (Text[2:3] = Expected + 'b'); Last : EXISTS(Text[3]) AND (Text[3] = 'b');
  Outside : NOT EXISTS(Text[4]); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText("DATA;#1=E('a😀b','😀');ENDSEC;", { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(5);
  expect(report.findings).toEqual([]);
});

it('keeps missing aggregate elements and entity attributes indeterminate in comparisons (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Item; N : OPTIONAL INTEGER; END_ENTITY;
ENTITY E; A : Item; B : Item; WHERE
  Holes : ([?,2] IN [[?,2]]) = UNKNOWN; Mismatch : ([?,2] = [?,3]) = FALSE;
  Distinct : (A = B) = UNKNOWN; Identical : A = A; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=ITEM($);#2=ITEM($);#3=E(#1,#2);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(4);
  expect(report.findings).toEqual([]);
});

it('validates nested ARRAY elements before an indexed assignment (#11647)', async () => {
  for (const optional of [false, true]) {
    const { schema } = generated(`SCHEMA S; TYPE Row = ARRAY [1:2] OF ${optional ? 'OPTIONAL ' : ''}INTEGER; END_TYPE;
FUNCTION WriteRow : BOOLEAN; LOCAL Rows : ARRAY [1:2] OF Row := [[1,2],[3,4]]; END_LOCAL;
Rows[1] := [?,9]; RETURN((NOT EXISTS(Rows[1][1])) AND EXISTS(Rows[1][2]) AND (Rows[1][2] = 9)); END_FUNCTION;
ENTITY E; WHERE W : WriteRow(); END_ENTITY; END_SCHEMA;`);
    const report = await validateStepText('DATA;#1=E();ENDSEC;', { schema, categories: ['entity_rule'] });
    expect(report.stats.entityRuleEvaluations).toBe(1);
    expect(report.findings.map(f => [f.rule, f.category])).toEqual(optional ? [] : [['E.W', 'evaluation_error']]);
  }
});

it.each([
  ['ARRAY [3:4] OF INTEGER', '[1,2]', '[1,2,3]'],
  ['ARRAY [1:2] OF INTEGER', '[1,2]', '[1]'],
  ['LIST [1:2] OF INTEGER', '[1,1]', '[]'],
  ['LIST [1:2] OF INTEGER', '[1,1]', '[1,2,3]'],
  ['BAG [1:2] OF INTEGER', '[1,1]', '[]'],
  ['BAG [1:2] OF INTEGER', '[1,1]', '[1,2,3]'],
  ['SET [1:2] OF INTEGER', '[1,2]', '[]'],
  ['SET [1:2] OF INTEGER', '[1,2]', '[1,2,3]'],
  ['LIST [1:?] OF INTEGER', '[1,2,3,4]', '[1,?]'],
  ['LIST [1:?] OF INTEGER', '[1]', '[1.]'],
  ['ARRAY [3:4] OF INTEGER', '[1,2]', 'FirstPair([1,2])'],
  ['ARRAY [1:2] OF OPTIONAL INTEGER', '[?,2]', "[?,'x']"],
  ['ARRAY [1:2] OF ARRAY [1:2] OF INTEGER', '[[1,2],[3,4]]', '[[1],[3,4]]'],
  ['LIST [1:?] OF UNIQUE INTEGER', '[1,2]', '[1,1]'],
  ['ARRAY [1:3] OF OPTIONAL UNIQUE INTEGER', '[?,?,2]', '[?,2,2]'],
  ['LIST [1:?] OF UNIQUE SET [1:?] OF INTEGER', '[[1,2],[1,3]]', '[[1,2],[2,1]]'],
  ['SET [1:?] OF Item', '[A,B]', '[A,A]'],
  ['LIST [1:?] OF Choice', '[A,Label(\'x\')]', '[Other(1)]'],
])('checks %s storing %s and %s through every write path (#11647)', async (type, good, bad) => {
  const checks = ['Ctor', 'Attribute', 'Indexed'];
  const methods = [good, bad].flatMap((value, i) => [
    `FUNCTION Ctor${i}(A,B : Item) : BOOLEAN; RETURN(EXISTS(Box(${value}).Items)); END_FUNCTION;`,
    `FUNCTION Attribute${i}(A,B : Item) : BOOLEAN; LOCAL V : Box := Box(${good}); END_LOCAL;
V.Items := ${value}; RETURN(EXISTS(V.Items)); END_FUNCTION;`,
    `FUNCTION Indexed${i}(A,B : Item) : BOOLEAN; LOCAL V : ARRAY [1:1] OF Items := [${good}]; END_LOCAL;
V[1] := ${value}; RETURN(EXISTS(V[1])); END_FUNCTION;`,
  ]);
  const rules = [0, 1].flatMap(i => checks.map(path => `W${path}${i} : ${path}${i}(A,B);`));
  const { schema, coverage } = generated(`SCHEMA S;
ENTITY Item; N : INTEGER; END_ENTITY; ENTITY Other; N : INTEGER; END_ENTITY;
TYPE Label = STRING; END_TYPE; TYPE Choice = SELECT (Item,Label); END_TYPE;
TYPE FirstPair = ARRAY [1:2] OF INTEGER; END_TYPE;
TYPE Items = ${type}; END_TYPE; ENTITY Box; Items : Items; END_ENTITY;
${methods.join('\n')}
ENTITY Probe; A : Item; B : Item; WHERE ${rules.join('\n')} END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=ITEM(1);#2=ITEM(1);#3=PROBE(#1,#2);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(6);
  expect(report.findings.map(f => [f.rule, f.category])).toEqual(checks.map(path => [`Probe.W${path}1`, 'evaluation_error']));
});

it('checks enclosing UNIQUE declarations on indexed writes, including nested writes (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; TYPE Row = ARRAY [3:3] OF INTEGER; END_TYPE;
ENTITY Box; Rows : LIST [1:?] OF UNIQUE Row; END_ENTITY;
FUNCTION Edit(I : INTEGER) : BOOLEAN; LOCAL B : Box := Box([[1],[2]]); END_LOCAL;
B.Rows[2][3] := I; RETURN(EXISTS(B.Rows[2][3]) AND (B.Rows[2][3] = I)); END_FUNCTION;
FUNCTION LocalEdit(I : INTEGER) : BOOLEAN; LOCAL A : ARRAY [3:4] OF UNIQUE INTEGER := [1,2]; END_LOCAL;
A[4] := I; RETURN(EXISTS(A[4]) AND (A[4] = I)); END_FUNCTION;
ENTITY E; WHERE Valid : Edit(3) AND LocalEdit(3); Nested : Edit(1); DirectEdit : LocalEdit(1); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E();ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.rule, f.category])).toEqual([['E.Nested', 'evaluation_error'], ['E.DirectEdit', 'evaluation_error']]);
});

it('copies constructor arguments and enforces a dynamic bound in a nested local ARRAY (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Box; Values : LIST [1:?] OF INTEGER; END_ENTITY;
FUNCTION CopyTest : BOOLEAN; LOCAL A : LIST [1:?] OF INTEGER := [1,2]; B : Box := Box(A); END_LOCAL;
A[1] := 3; RETURN(EXISTS(B.Values[1]) AND (B.Values[1] = 1)); END_FUNCTION;
FUNCTION Sized(N : INTEGER) : BOOLEAN; LOCAL A : ARRAY [1:1] OF ARRAY [3:N] OF INTEGER := [[1,2]]; END_LOCAL;
RETURN(EXISTS(A[1][3]) AND (A[1][3] = 1)); END_FUNCTION;
ENTITY E; WHERE CopyOK : CopyTest(); BoundsOK : Sized(4); BadBounds : Sized(5); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=E();ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(3);
  expect(report.findings.map(f => [f.rule, f.category])).toEqual([['E.BadBounds', 'evaluation_error']]);
});

it.each([
  ['constant bound', 'CONSTANT H : INTEGER := 2; END_CONSTANT; TYPE Pair = ARRAY [1:H] OF INTEGER; END_TYPE; FUNCTION Bad : BOOLEAN; LOCAL A : Pair := [1,2,3]; END_LOCAL; RETURN(TRUE); END_FUNCTION;', 'W : Bad();', 'E()', 'evaluation_error'],
  ['typed SELECT bounds', 'TYPE Row = ARRAY [2:3] OF INTEGER; END_TYPE; TYPE Pick = SELECT(Row); END_TYPE;', 'W : X[2] <> 10;', 'E(ROW((10,20)))', 'entity_rule'],
  ['substring range', '', "W : EXISTS('a😀b'[2:4]);", 'E()', 'entity_rule'],
  ['integer division', '', 'W : (5 DIV 2.9 <> 2) OR (5 MOD 2.9 <> 1) OR EXISTS(5 DIV 0.5);', 'E()', 'entity_rule'],
  ['string order', '', "W : '😀' < '';", 'E()', 'entity_rule'],
  ['schema role', 'ENTITY Link; Target : E; END_ENTITY;', "W : SIZEOF(USEDIN(SELF,'OTHER.LINK.TARGET')) > 0;", 'E();#2=LINK(#1)', 'entity_rule'],
  ['instance list', 'ENTITY Node; N : INTEGER; END_ENTITY;', 'W : [A] :=: [B];', 'E(#2,#3);#2=NODE(1);#3=NODE(1)', 'entity_rule'],
  ['cyclic equality', 'ENTITY Node; Next : Node; N : INTEGER; END_ENTITY;', 'W : A <> B;', 'E(#2,#3);#2=NODE(#2,1);#3=NODE(#3,1)', 'entity_rule'],
  ['possible pairing', 'ENTITY Node; X : OPTIONAL INTEGER; Y : OPTIONAL INTEGER; END_ENTITY;', 'W : (A = B) = UNKNOWN;', 'E((#2,#3),(#4,#5));#2=NODE(1,$);#3=NODE(2,$);#4=NODE($,0);#5=NODE(3,1)', 'entity_rule'],
])('exercises %s in a generated rule (#11647)', async (label, defs, rule, records, category) => {
  const attrs = label === 'typed SELECT bounds' ? 'X : Pick;' : label === 'possible pairing' ? 'A,B : SET OF Node;'
    : label === 'instance list' || label === 'cyclic equality' ? 'A,B : Node;' : '';
  const { schema, coverage } = generated(`SCHEMA S; ${defs} ENTITY E; ${attrs} WHERE ${rule} END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText(`DATA;#1=${records};ENDSEC;`, { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.rule, f.category])).toEqual([['E.W', category]]);
});

it.each(['DATA;#1=E(1E2);ENDSEC;', 'DATA;#1=E(1.E2)', 'DATA;#1=E(1.E2) /* unfinished;'])('reports invalid STEP record syntax in %s (#11647)', async text => {
  const { schema } = generated('SCHEMA S; ENTITY E; N : REAL; END_ENTITY; END_SCHEMA;');
  const options = { schema, categories: ['schema' as const] };
  expect((await validateStepText('DATA;#1=E(1.E2);ENDSEC;', options)).valid).toBe(true);
  expect((await validateStepText(text, options)).findings.map(f => f.rule)).toEqual(['record-syntax']);
});

it('enforces fixed and maximum STRING widths in STEP and authoring by code point (#11647)', async () => {
  const { schema, schemas } = generated(`SCHEMA S; TYPE Exact = STRING(3) FIXED; END_TYPE;
TYPE Bounded = STRING(3); END_TYPE; ENTITY E; A : Exact; B : Bounded; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText("DATA;#1=E('abcd','abcd');#2=E('ab','ab');#3=E('abc','abc');ENDSEC;",
    { schema, categories: ['schema'] });
  expect(report.findings.map(f => [f.instance, f.attribute])).toEqual([[1, 'E.A'], [1, 'E.B'], [2, 'E.A']]);
  for (const type of [schemas.Exact, schemas.Bounded]) {
    expect(type.safeParse('a😀b').success).toBe(true);
    expect(type.safeParse('abcd').success).toBe(false);
  }
});

it('makes out-of-range aggregate slices indeterminate relative to the declared index base (#11647)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; ENTITY E; Items : ARRAY [3:4] OF INTEGER;
WHERE Valid : EXISTS(Items[3:4]) AND (SIZEOF(Items[3:4]) = 2); Low : NOT EXISTS(Items[2:3]);
High : NOT EXISTS(Items[4:5]); Reversed : NOT EXISTS(Items[4:3]); END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=E((8,9));ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings).toEqual([]);
});

it('redeclares only the qualified explicit slot as DERIVE under multiple inheritance (#11647)', async () => {
  const { schema, schemas } = generated(`SCHEMA S; ENTITY A; X : INTEGER; END_ENTITY;
ENTITY B; X : INTEGER; END_ENTITY;
ENTITY C SUBTYPE OF (A,B); DERIVE SELF\\A.X : INTEGER := 7;
WHERE Values : (SELF\\A.X = 7) AND (SELF\\B.X = 5); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C(*,5);#2=C(7,*);ENDSEC;', { schema, categories: ['schema', 'entity_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[2, 'derived-in-subtype'], [2, 'invalid-derived-marker']]);
  expect(schemas.C.safeParse({ X: 5 }).success).toBe(true);
});

it('narrows only the qualified explicit role and keeps its renamed slot (#11647)', async () => {
  const { schema, schemas } = generated(`SCHEMA S; ENTITY A; X : NUMBER; END_ENTITY;
ENTITY B; X : NUMBER; END_ENTITY; ENTITY C SUBTYPE OF (A,B); SELF\\A.X RENAMED LeftX : INTEGER;
WHERE LeftValue : LeftX = SELF\\A.X; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C(1,2.5);#2=C(1.5,2);ENDSEC;', { schema, categories: ['schema', 'entity_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule, f.attribute])).toEqual([[2, 'invalid-type', 'C.LeftX']]);
  expect(schemas.C.safeParse({ LeftX: 1, X: 2.5 }).success).toBe(true);
});

it('refines one inverse role without replacing the same-named role of another parent (#11647)', async () => {
  const { schema } = generated(`SCHEMA S;
ENTITY A; INVERSE Links : SET [0:?] OF R FOR LeftEnd; END_ENTITY;
ENTITY B; INVERSE Links : SET [1:?] OF R FOR RightEnd; END_ENTITY;
ENTITY C SUBTYPE OF (A,B); INVERSE SELF\\A.Links : SET [0:1] OF R FOR LeftEnd;
WHERE Separate : SIZEOF(SELF\\A.Links) <> SIZEOF(SELF\\B.Links); END_ENTITY;
ENTITY R; LeftEnd : A; RightEnd : B; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C();#2=C();#3=R(#1,#2);ENDSEC;', { schema, categories: ['schema', 'entity_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[1, 'inverse-cardinality']]);
});

it('writes a SELECT-held ARRAY through a local copy with its original tag and bounds (#11647)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; TYPE Row = ARRAY [2:3] OF INTEGER; END_TYPE;
TYPE Choice = SELECT (Row); END_TYPE;
FUNCTION Edited(X : Choice) : BOOLEAN; LOCAL Y : Row; END_LOCAL; Y := X; Y[2] := 99;
RETURN(EXISTS(Y[2]) AND (Y[2] = 99) AND EXISTS(X[2]) AND (X[2] = 10) AND ('S.ROW' IN TYPEOF(Y))); END_FUNCTION;
ENTITY E; X : Choice; WHERE Copied : Edited(X); END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=E(ROW((10,20)));ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings).toEqual([]);
});

it.each(['Choice', 'Outer'])('qualifies the actual member of a %s local before reading or writing (#11647)', async (choice) => {
  const { schema, coverage } = generated(`SCHEMA S;
TYPE Row = ARRAY [2:3] OF INTEGER; END_TYPE;
TYPE Words = ARRAY [2:3] OF OPTIONAL STRING; END_TYPE;
ENTITY Node; N : INTEGER; END_ENTITY;
TYPE NamedNode = Node; END_TYPE;
TYPE Choice = SELECT (Row, Words, NamedNode); END_TYPE;
TYPE Outer = SELECT (Choice); END_TYPE;
FUNCTION Put(X : ${choice}) : BOOLEAN;
LOCAL Y : ${choice} := X; END_LOCAL; Y[2] := 'bad'; RETURN(EXISTS(Y[2]) AND (Y[2] = 'bad')); END_FUNCTION;
FUNCTION Clear(X : ${choice}) : BOOLEAN;
LOCAL Y : ${choice} := X; END_LOCAL; Y[2] := ?; RETURN(NOT EXISTS(Y[2])); END_FUNCTION;
FUNCTION ReadRow(X : ${choice}) : BOOLEAN;
LOCAL Y : ${choice} := X; END_LOCAL; Y[3] := 99;
RETURN(EXISTS(Y[2]) AND (Y[2] = 10) AND EXISTS(Y[2:3]) AND (Y[2:3] = [10,99])
 AND NOT EXISTS(Y[1:2]) AND EXISTS(X[3]) AND (X[3] = 20)); END_FUNCTION;
FUNCTION ReadNode(X : ${choice}) : BOOLEAN;
LOCAL Y : ${choice} := X; END_LOCAL; IF NOT EXISTS(Y.N) OR (Y.N <> 7) THEN RETURN(FALSE); END_IF;
Y.N := 8; RETURN(EXISTS(Y.N) AND (Y.N = 8)); END_FUNCTION;
ENTITY Probe; WHERE
  BadType : Put(Row([10,20])); BadHole : Clear(Row([10,20]));
  GoodType : Put(Words(['a','b'])); GoodHole : Clear(Words(['a','b']));
  Indices : ReadRow(Row([10,20])); AttributeAccess : ReadNode(NamedNode(Node(7)));
END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE();ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.stats.entityRuleEvaluations).toBe(6);
  expect(report.findings.map(f => [f.rule, f.category])).toEqual([
    ['Probe.BadType', 'evaluation_error'], ['Probe.BadHole', 'evaluation_error'],
  ]);
});

it('preserves both EXPRESS attribute identities through a diamond in authoring, DERIVE and UNIQUE (#11647)', async () => {
  const { schema, schemas, coverage } = generated(`SCHEMA S; ENTITY Root; Seed : INTEGER; END_ENTITY;
ENTITY A SUBTYPE OF (Root); X : INTEGER; END_ENTITY; ENTITY B SUBTYPE OF (Root); X : STRING; END_ENTITY;
ENTITY C SUBTYPE OF (A,B); INVERSE Incoming : SET [0:?] OF Both FOR LeftRef.Target; UNIQUE U : SELF\\A.X;
WHERE Positive : SELF\\A.X > 0; Text : LENGTH(SELF\\B.X) > 0; END_ENTITY;
ENTITY D SUBTYPE OF (C); DERIVE SELF\\A.X : INTEGER := Seed; END_ENTITY;
ENTITY LeftRef; Target : C; END_ENTITY; ENTITY RightRef; Target : C; END_ENTITY;
ENTITY Both SUBTYPE OF (LeftRef,RightRef); END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const input = { Seed: 1, 'SELF\\A.X': 7, 'SELF\\B.X': 'a' };
  expect(schemas.C.safeParse(input).success).toBe(true);
  expect(schemas.C.safeParse({ ...input, 'SELF\\A.X': -1 }).success).toBe(false);
  expect(schemas.C.safeParse({ ...input, 'SELF\\B.X': 7 }).success).toBe(false);
  expect(schemas.C.safeParse({ Seed: 1, X: 'a' }).success).toBe(false);
  expect(schemas.D.safeParse({ Seed: 9, X: 'c' }).success).toBe(true);
  const report = await validateStepText("DATA;#1=C(1,7,'a');#2=C(2,7,'b');#3=C(3,8,'b');#4=D(9,*,'c');#5=D(9,*,'d');ENDSEC;",
    { schema, categories: ['schema', 'entity_rule', 'unique_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[2, 'C.U'], [5, 'C.U']]);
  const model = runtime.Model.fromStepText("DATA;#1=C(1,1,'a');#2=C(2,2,'b');#3=BOTH(#1,#2);ENDSEC;", schema);
  expect(runtime.sizeof(runtime.attr(model.get(1), 'INCOMING'))).toBe(1);
  expect(runtime.sizeof(runtime.attr(model.get(2), 'INCOMING'))).toBe(0);
});

it('reports unavailable provider text even for an entity with zero attributes (#11647)', () => {
  const { schema } = generated('SCHEMA S; ENTITY Empty; END_ENTITY; END_SCHEMA;');
  const model = new runtime.Model(schema, { ids: () => [1, 2], type: () => 'EMPTY', text: id => id === 2 ? '#2=EMPTY();' : undefined });
  const report = validateModel(model, { categories: ['schema'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[1, 'record-syntax']]);
});

it('uses the declaring scope for inherited rules in both Zod and STEP (#11647)', async () => {
  const { schema, schemas } = generated(`SCHEMA S; ENTITY A; X : INTEGER; WHERE Positive : X > 0; ExplicitSelf : SELF.X > 0; END_ENTITY;
ENTITY B; X : INTEGER; END_ENTITY; ENTITY C SUBTYPE OF (A,B); UNIQUE U : SELF\\A.X; END_ENTITY;
ENTITY D SUBTYPE OF (C); Seed : INTEGER; DERIVE SELF\\A.X : INTEGER := Seed; END_ENTITY; END_SCHEMA;`);
  for (const [entity, input, record, valid] of [
    ['C', { 'SELF\\A.X': -1, 'SELF\\B.X': 1 }, 'C(-1,1)', false],
    ['C', { 'SELF\\A.X': 1, 'SELF\\B.X': -1 }, 'C(1,-1)', true],
    ['D', { X: 1, Seed: -1 }, 'D(*,1,-1)', false],
  ] as const) {
    const result = await validateStepText(`DATA;#1=${record};ENDSEC;`, { schema, categories: ['entity_rule', 'unique_rule'] });
    expect(result.findings.map(f => f.rule)).toEqual(valid ? [] : ['A.Positive', 'A.ExplicitSelf']);
    expect(schemas[entity].safeParse(input).success).toBe(valid);
  }
});

it('binds constants, functions, type constructors and enumeration items consistently in Zod and STEP (#11647)', async () => {
  const { schema, schemas, coverage } = generated(`SCHEMA S; CONSTANT L : INTEGER := 1; END_CONSTANT;
TYPE Num = INTEGER; END_TYPE; TYPE Flag = ENUMERATION OF (Yes, No); END_TYPE;
FUNCTION Above(X : INTEGER) : BOOLEAN; RETURN(X > L); END_FUNCTION;
ENTITY E; N : INTEGER; F : Flag; WHERE Positive : N > L; Call : Above(Num(N));
QualifiedEnum : F = Flag.Yes; BareEnum : F = Yes; END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  for (const [n, f, expected] of [[0, 'YES', ['E.Positive', 'E.Call']], [2, 'NO', ['E.QualifiedEnum', 'E.BareEnum']], [2, 'YES', []]] as const) {
    const step = await validateStepText(`DATA;#1=E(${n},.${f}.);ENDSEC;`, { schema, categories: ['entity_rule'] });
    const authored = schemas.E.safeParse({ N: n, F: f });
    expect(step.findings.map(issue => issue.rule)).toEqual(expected);
    expect(authored.error?.issues.map(issue => issue.message.split(':')[0]) ?? []).toEqual(expected);
  }
});

it('checks the same UNIQUE members in authoring and STEP, and qualified keys across authored rows (#11647)', async () => {
  const { schema, schemas } = generated(`SCHEMA S; ENTITY A; X : INTEGER; END_ENTITY;
ENTITY B; X : INTEGER; END_ENTITY; ENTITY C SUBTYPE OF (A,B); Members : LIST [1:?] OF UNIQUE INTEGER;
UNIQUE U : SELF\\A.X; END_ENTITY; END_SCHEMA;`);
  const rows = [
    { 'SELF\\A.X': 1, 'SELF\\B.X': 2, Members: [1, 2] },
    { 'SELF\\A.X': 1, 'SELF\\B.X': 3, Members: [2] },
    { 'SELF\\A.X': 2, 'SELF\\B.X': 3, Members: [1, 1] },
  ];
  const records = rows.map((r, i) => `#${i + 1}=C(${r['SELF\\A.X']},${r['SELF\\B.X']},(${r.Members.join(',')}));`);
  const report = await validateStepText(`DATA;${records.join('')}ENDSEC;`, { schema, categories: ['schema', 'unique_rule'] });
  const authored = rows.map(row => schemas.C.safeParse(row).success);
  expect(authored).toEqual([true, true, false]);
  expect(rows.map((_, i) => !report.findings.some(f => f.category === 'schema' && f.instance === i + 1))).toEqual(authored);
  expect(report.findings.filter(f => f.category === 'unique_rule').map(f => [f.instance, f.rule])).toEqual([[2, 'C.U']]);
});

it('compares authored entity references by what their identifiers establish (#11647)', async () => {
  const { schema, schemas } = generated(`SCHEMA S; ENTITY Node; N : INTEGER; END_ENTITY;
ENTITY Pair; A : Node; B : Node; WHERE SameValue : A = B; SameInstance : A :=: B; END_ENTITY; END_SCHEMA;`);
  for (const [right, local, population] of [
    [1, [], []],
    [2, ['Pair.SameInstance'], ['Pair.SameInstance']],
    [3, ['Pair.SameInstance'], ['Pair.SameValue', 'Pair.SameInstance']],
  ] as const) {
    const authored = schemas.Pair.safeParse({ A: { ref: 1 }, B: { ref: right } });
    expect(authored.error?.issues.map(issue => issue.message.split(':')[0]) ?? []).toEqual(local);
    const report = await validateStepText(`DATA;#1=NODE(7);#2=NODE(7);#3=NODE(8);#4=PAIR(#1,#${right});ENDSEC;`,
      { schema, categories: ['entity_rule'] });
    expect(report.findings.map(issue => issue.rule)).toEqual(population);
  }
});

it('reports missing provider type metadata as record syntax (#11647)', () => {
  const { schema } = generated('SCHEMA S; ENTITY Empty; END_ENTITY; END_SCHEMA;');
  const model = new runtime.Model(schema, { ids: () => [1], type: () => undefined, text: () => '#1=;' });
  const report = validateModel(model, { categories: ['schema'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[1, 'record-syntax']]);
});

it('subtracts one occurrence per BAG member by instance identity (#11886, ISO 10303-11 §12.6.4)', async () => {
  const { schema, coverage } = generated(`SCHEMA S;
ENTITY Item; N : INTEGER; END_ENTITY;
TYPE Members = BAG OF Item; END_TYPE;
ENTITY Probe; A, B : BAG OF Item; Expected : INTEGER; Survivor : Item;
WHERE Count : EXISTS(A - B) AND (SIZEOF(A - B) = Expected);
CommonCount : EXISTS(A * B) AND (SIZEOF(A * B) = SIZEOF(A) - Expected);
Qualified : EXISTS(Members(A) - Members(B)) AND (SIZEOF(Members(A) - Members(B)) = Expected);
Remains : Survivor IN (A - B); END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=ITEM(1);#2=ITEM(1);#3=ITEM(2);' +
    '#4=PROBE((#1,#1,#2),(#1,#3),2,#1);#5=PROBE((#1,#1,#2),(#1,#1,#1),1,#2);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings).toEqual([]);
});

it('compares unordered BAGs one member at a time through WHERE and entity equality (#11886, ISO 10303-11 §12.2.1.6)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; TYPE Numbers = BAG OF INTEGER; END_TYPE;
TYPE Selection = SELECT (Numbers); END_TYPE;
ENTITY Bucket; Items : Numbers; Selected : Selection; END_ENTITY;
FUNCTION Counts(N : Numbers) : Numbers; RETURN(N); END_FUNCTION;
ENTITY Probe; A, B : Bucket;
WHERE Values : A = B; Members : A.Items = B.Items; Literal : Counts([1,2,1]) = B.Items;
Initializer : B.Items = [1,2,1]; Identity : A.Items :=: B.Items; END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=BUCKET((1,2,1),NUMBERS((1,2,1)));#2=BUCKET((2,1,1),NUMBERS((2,1,1)));#3=BUCKET((2,1,2),NUMBERS((2,1,2)));' +
    '#4=PROBE(#1,#2);#5=PROBE(#1,#3);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([
    [5, 'Probe.Values'], [5, 'Probe.Members'], [5, 'Probe.Literal'], [5, 'Probe.Initializer'], [5, 'Probe.Identity'],
  ]);
});

it('preserves multiplicity and result kind for BAG operations (#11647, ISO 10303-11 §12.6)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; TYPE Numbers = BAG OF INTEGER; END_TYPE;
ENTITY Probe; A, B : Numbers; S : SET OF INTEGER;
WHERE Intersect : EXISTS(A * B) AND ((A * B) = [2,1]);
Reverse : EXISTS(B * A) AND ((B * A) = [1,2]);
Typed : EXISTS(Numbers(A) * Numbers(B)) AND ((Numbers(A) * Numbers(B)) = [1,2]);
UnionBag : EXISTS(Numbers(A) + Numbers(B)) AND ((Numbers(A) + Numbers(B)) = [2,2,2,1,1,1]);
Unequal : A <> B;
BagFirst : EXISTS(A + S) AND ((A + S) = [3,2,1,1,1]);
SetFirst : EXISTS(S + A) AND ((S + A) = [3,2,1]);
BothWays : EXISTS(A * S) AND EXISTS(S * A) AND ((A * S) = [1]) AND ((S * A) = [1]);
IntersectionKind : EXISTS((A * S) + [1,1]) AND (SIZEOF((A * S) + [1,1]) = 1);
BagKind : EXISTS((A * B) + [1,1]) AND (SIZEOF((A * B) + [1,1]) = 4);
Difference : EXISTS(A - S) AND EXISTS(S - A) AND ((A - S) = [2,1]) AND ((S - A) = [3]);
END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE((1,1,2),(2,1,2),(1,3));ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => f.rule)).toEqual([]);
});

it('defers entity-dependent operations on detached authoring references (#11647)', async () => {
  const { schemas, schema, coverage } = generated(`SCHEMA S; ENTITY Node; N : INTEGER; END_ENTITY; ENTITY Other; N : INTEGER; END_ENTITY;
TYPE Choice = SELECT (Node, Other); WHERE IsNode : 'S.NODE' IN TYPEOF(SELF); HasTypes : SIZEOF(TYPEOF(SELF)) > 0;
Positive : SELF.N > 0; OneUser : SIZEOF(USEDIN(SELF,'S.PROBE.TARGET')) = 1; END_TYPE;
ENTITY Probe; Target : Choice; END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  for (const id of [1, 2]) expect(schemas.Probe.safeParse({ Target: { ref: id } }).success).toBe(true);
  const text = 'DATA;#1=NODE(1);#2=OTHER(-1);#3=PROBE(#1);#4=PROBE(#2);#5=PROBE(#2);ENDSEC;';
  const report = await validateStepText(text, { schema, categories: ['simpletype_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([4, 5].flatMap(id =>
    ['Choice.IsNode', 'Choice.Positive', 'Choice.OneUser'].map(rule => [id, rule])));
  const model = runtime.Model.fromStepText(text, schema);
  for (const [id, count] of [[1, 1], [2, 2], [99, undefined]] as const) {
    const ref = new runtime.Ref(id);
    expect(runtime.sizeof(runtime.usedIn(model, ref, 'S.PROBE.TARGET'))).toBe(count);
    expect(runtime.typeIs(model, ref, 'NODE')).toBe(id === 99 ? runtime.UNKNOWN : id === 1);
    expect(runtime.typeOf(model, ref)).toEqual(id === 99 ? undefined : id === 1 ? ['S.NODE'] : ['S.OTHER']);
  }
});

it('reports qualified DERIVE cycles and preserves genuine indeterminate values (#11647)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY Probe; Known : OPTIONAL BOOLEAN;
DERIVE X : BOOLEAN := X; Y : BOOLEAN := Z; Z : BOOLEAN := Y; Missing : BOOLEAN := Known;
WHERE Direct : X; Mutual : Y; OptionalValue : Missing; DirectAgain : X; END_ENTITY; END_SCHEMA;`);
  const text = 'DATA;#1=PROBE($);#2=PROBE(.F.);ENDSEC;';
  const report = await validateStepText(text, { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.instance, f.category, f.rule])).toEqual([1, 2].flatMap(id => [
    [id, 'evaluation_error', 'Probe.Direct'], [id, 'evaluation_error', 'Probe.Mutual'],
    ...(id === 2 ? [[id, 'entity_rule', 'Probe.OptionalValue']] : []), [id, 'evaluation_error', 'Probe.DirectAgain'],
  ]));
  expect(report.findings.filter(f => f.category === 'evaluation_error').every(f => /cycle.*Probe\.(X|Y)/i.test(f.message))).toBe(true);
  // A transient authoring instance has the same recursion guard as a STEP instance.
  const model = runtime.Model.fromStepText(text, schema);
  const transient = runtime.construct(model, 'PROBE', [undefined]);
  expect(() => runtime.attr(transient, 'X')).toThrow(/cycle.*Probe\.X/i);
});

it('agrees across Zod, STEP and indexed stores for generated aggregate shapes (#11647)', async () => {
  const shapes = [
    ['List', 'LIST [1:?] OF UNIQUE'], ['Bag', 'BAG [1:?] OF'],
    ['Set', 'SET [1:?] OF'], ['Arr', 'ARRAY [1:2] OF OPTIONAL UNIQUE'],
  ] as const;
  const inner = { List: 'LIST [1:?] OF', Bag: 'BAG [1:?] OF', Set: 'SET [1:?] OF', Arr: 'ARRAY [1:2] OF OPTIONAL' };
  const probes = shapes.flatMap(([outer, declaration]) => shapes.map(([member]) =>
    `ENTITY ${outer}${member}; V : ${declaration} ${inner[member]} INTEGER; END_ENTITY;`));
  const { schemas, schema, coverage } = generated(`SCHEMA S; ENTITY Node; END_ENTITY;
TYPE IntSet = SET OF INTEGER; END_TYPE; TYPE Choice = SELECT (Node, IntSet); END_TYPE;
ENTITY Selections; V : LIST OF UNIQUE Choice; END_ENTITY; ${probes.join('\n')} END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);

  type Input = number | null | { ref: number } | { typed: { type: string; value: Input } } | Input[];
  function step(v: Input): string {
    if (v === null) return '$';
    if (typeof v === 'number') return String(v);
    if (Array.isArray(v)) return '(' + v.map(step).join(',') + ')';
    return 'ref' in v ? '#' + v.ref : v.typed.type.toUpperCase() + '(' + step(v.typed.value) + ')';
  }
  const cases: { entity: string; v: Input; valid: boolean }[] = [];
  for (const [outer] of shapes) {
    for (const [member] of shapes) {
      const entity = outer + member;
      const duplicatesAllowed = outer === 'Bag';
      const ordered = member === 'List' || member === 'Arr';
      cases.push(
        { entity, v: [[1, 2], [2, 1]], valid: duplicatesAllowed || ordered },
        { entity, v: [[1, 2], [1, 2]], valid: duplicatesAllowed },
        { entity, v: [[1, 1], [1, 2]], valid: member !== 'Set' },
        { entity, v: [[null, 2], [null, 2]], valid: member === 'Arr' },
        { entity, v: [null, [1, 2]], valid: outer === 'Arr' },
        { entity, v: [[1, 2]], valid: outer !== 'Arr' },
      );
    }
  }
  const typedSet = (...values: number[]): Input => ({ typed: { type: 'IntSet', value: values } });
  cases.push(
    { entity: 'Selections', v: [{ ref: 1 }, { ref: 2 }], valid: true },
    { entity: 'Selections', v: [{ ref: 1 }, { ref: 1 }], valid: false },
    { entity: 'Selections', v: [typedSet(1, 2), typedSet(2, 1)], valid: false },
    { entity: 'Selections', v: [typedSet(1, 2), { ref: 1 }], valid: true },
  );
  const text = 'DATA;#1=NODE();#2=NODE();' + cases.map(({ entity, v }, i) => `#${i + 3}=${entity.toUpperCase()}(${step(v)});`).join('') + 'ENDSEC;';
  const expected = cases.map(c => c.valid);
  const failures = (verdicts: boolean[]) => cases.flatMap(({ entity, v }, i) => verdicts[i] === expected[i] ? [] : [entity + ' ' + step(v)]);
  const direct = await validateStepText(text, { schema, categories: ['schema'] });
  const verdicts = (report: typeof direct) => cases.map((_, i) => !report.findings.some(f => f.instance === i + 3));
  expect(failures(verdicts(direct))).toEqual([]);
  expect.soft(failures(cases.map(({ entity, v }) => schemas[entity].safeParse({ V: v }).success)), 'Zod').toEqual([]);
  for (const includeType of [true, false]) {
    const byId = new Map(Array.from(text.matchAll(/#(\d+)=(\w+)\([^;]*;/g), m =>
      [Number(m[1]), { byteOffset: m.index, byteLength: m[0].length, ...(includeType ? { type: m[2] } : {}) }] as const));
    expect(byId.size).toBe(cases.length + 2);
    const source = { byteLength: text.length, decodeUtf8: (start: number, end: number) => text.slice(start, end) };
    const parsed = await validateDataStore({ source, entityIndex: { byId } }, { schema, categories: ['schema'] });
    expect.soft(failures(verdicts(parsed)), includeType ? 'typed index' : 'index without types').toEqual([]);
    expect.soft(parsed.findings.map(f => [f.rule, f.instance])).toEqual(direct.findings.map(f => [f.rule, f.instance]));
  }
});

it('enforces SET membership recursively for returns, parameters and assignment (#11647)', async () => {
  const { schema, coverage } = generated(`SCHEMA S;
TYPE Rows = LIST OF SET OF INTEGER; END_TYPE;
FUNCTION Make(N : INTEGER) : Rows; RETURN([[1,N]]); END_FUNCTION;
FUNCTION CountRows(R : Rows) : INTEGER; RETURN(SIZEOF(R[1])); END_FUNCTION;
FUNCTION Stored(N : INTEGER) : INTEGER;
LOCAL R : Rows; END_LOCAL; R := [[1,N]]; RETURN(SIZEOF(R[1])); END_FUNCTION;
FUNCTION Members(N : INTEGER) : SET OF INTEGER; RETURN([1,N]); END_FUNCTION;
ENTITY Probe; N : INTEGER; WHERE
  Returned : EXISTS(Make(N)[1]) AND (SIZEOF(Make(N)[1]) = 2);
  Passed : EXISTS(CountRows([[1,N]])) AND (CountRows([[1,N]]) = 2);
  Assigned : EXISTS(Stored(N)) AND (Stored(N) = 2);
  DirectSet : EXISTS(Members(N)) AND (SIZEOF(Members(N)) = 2);
END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE(1);#2=PROBE(2);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule, f.category])).toEqual(
    ['Returned', 'Passed', 'Assigned', 'DirectSet'].map(label => [1, 'Probe.' + label, 'evaluation_error']),
  );
});

it('retains FALSE labels before and after a failing global WHERE label (#11647)', async () => {
  const { schema, coverage } = generated(`SCHEMA S;
FUNCTION CheckN(N : INTEGER) : BOOLEAN;
CASE N OF 1 : RETURN(TRUE); OTHERWISE : RETURN(FALSE); END_CASE; END_FUNCTION;
ENTITY Probe; END_ENTITY;
RULE AllProbes FOR (Probe); WHERE
  First : FALSE; Broken : CheckN(?); Last : FALSE;
END_RULE; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE();ENDSEC;', { schema, categories: ['global_rule'] });
  expect(report.findings.map(f => [f.rule, f.category]).sort()).toEqual([
    ['AllProbes.Broken', 'evaluation_error'], ['AllProbes.First', 'global_rule'], ['AllProbes.Last', 'global_rule'],
  ]);
});

it('checks function-local declaration bounds before selecting authoring refinements (#11647)', async () => {
  const { schemas, schema, coverage } = generated(`SCHEMA S;
ENTITY Node; END_ENTITY;
FUNCTION Count(X : Node) : INTEGER;
LOCAL A : LIST [0:NVL(SIZEOF(USEDIN(X,'')),0)] OF INTEGER := [1]; END_LOCAL;
RETURN(SIZEOF(A)); END_FUNCTION;
FUNCTION LocalCount : INTEGER;
LOCAL A : LIST [0:1] OF INTEGER := [1]; END_LOCAL; RETURN(SIZEOF(A)); END_FUNCTION;
ENTITY Probe; Link : Node; N : INTEGER;
WHERE ModelBound : Count(Link) = 1; LiteralBound : LocalCount() = N; END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  expect(schemas.Probe.safeParse({ Link: { ref: 1 }, N: 1 }).success).toBe(true);
  expect(schemas.Probe.safeParse({ Link: { ref: 1 }, N: 2 }).success).toBe(false);
  const report = await validateStepText('DATA;#1=NODE();#2=PROBE(#1,1);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings).toEqual([]);
});

it('honors ARRAY bounds in a SELECT stored in transient attributes and aggregates (#11647)', () => {
  const { schema } = generated(`SCHEMA S; TYPE Row = ARRAY [2:3] OF INTEGER; END_TYPE;
TYPE Choice = SELECT (Row); END_TYPE; ENTITY Box; Item : Choice; Items : LIST OF Choice; END_ENTITY; END_SCHEMA;`);
  const model = runtime.Model.fromStepText('DATA;#1=BOX(ROW((10,20)),(ROW((10,20))));ENDSEC;', schema);
  const row = new runtime.Typed('Row', [10,20]);
  const copy = runtime.construct(model, 'Box', [row, [row]]);
  for (const box of [model.get(1), copy] as const) {
    for (const member of [runtime.attr(box, 'ITEM'), runtime.index(runtime.attr(box, 'ITEMS'), 1)] as const) {
      expect(runtime.int(runtime.index(member, 2))).toBe(10);
      expect(runtime.int(runtime.index(member, 3))).toBe(20);
    }
  }
});

it('inserts typed aggregate members in empty and populated LISTs and concatenates compatible LISTs (#11647)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; TYPE Row = LIST OF INTEGER; END_TYPE;
TYPE Rows = LIST OF Row; END_TYPE;
FUNCTION AppendRow(R : Rows; V : Row) : Rows; RETURN(R + V); END_FUNCTION;
ENTITY Box; R : Rows;
WHERE Appended : EXISTS((R + Row([3,4]))[SIZEOF(R)+1][2]) AND ((R + Row([3,4]))[SIZEOF(R)+1][2] = 4);
Prepended : EXISTS((Row([3,4]) + R)[1][2]) AND ((Row([3,4]) + R)[1][2] = 4);
Parameter : EXISTS(AppendRow([],Row([3,4]))[1][2]) AND (AppendRow([],Row([3,4]))[1][2] = 4);
Chained : EXISTS(((R + Row([3,4])) + Row([5,6]))[SIZEOF(R)+2][2]);
Flat : EXISTS((Row([1,2]) + Row([3]))[3]) AND ((Row([1,2]) + Row([3]))[3] = 3);
END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=BOX(());#2=BOX(((1,2)));ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings).toEqual([]);
});

it('uses EXPRESS instance ids in SET unions of detached authoring refs (#11647)', () => {
  const { schema } = generated('SCHEMA S; ENTITY Node; END_ENTITY; END_SCHEMA;');
  const ref = (id: number) => runtime.fromAuthoring(schema, { k: 'named', name: 'Node' }, { ref: id });
  const first = ref(1);
  const result = runtime.add(runtime.assignSet([first]), [ref(1), ref(2)]);
  expect(runtime.sizeof(result)).toBe(2);
  expect(runtime.isIn(new runtime.Ref(2), result)).toBe(true);
});

it('keeps indices in ARRAY QUERY and compacts LIST QUERY (#11647)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; ENTITY Probe;
A : ARRAY [2:3] OF INTEGER; L : LIST OF INTEGER;
WHERE Position : (LOINDEX(QUERY(X <* A | X = 20)) = 2) AND (HIINDEX(QUERY(X <* A | X = 20)) = 3)
AND NOT EXISTS(QUERY(X <* A | X = 20)[2]) AND EXISTS(QUERY(X <* A | X = 20)[3]) AND (QUERY(X <* A | X = 20)[3] = 20);
Compact : (SIZEOF(QUERY(X <* L | X = 20)) = 1) AND EXISTS(QUERY(X <* L | X = 20)[1]) AND (QUERY(X <* L | X = 20)[1] = 20);
END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE((10,20),(10,20));ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings).toEqual([]);
});

it('uses the declared order of each level of a derived UNIQUE key (#11886, ISO 10303-11 §9.2.2.1)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; TYPE Numbers = BAG OF INTEGER; END_TYPE;
ENTITY Probe; A, B : INTEGER;
DERIVE Members : SET OF INTEGER := [A,B]; Counts : Numbers := [A,B,A+B];
Repeated : Numbers := [A,B,A]; Rows : LIST OF Numbers := [[A,B],[A+B]]; Ordered : LIST OF INTEGER := [A,B];
UNIQUE BySet : Members; ByBag : Counts; ByRepeated : Repeated; ByRows : Rows; ByList : Ordered; END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE(1,2);#2=PROBE(2,1);#3=PROBE(1,2);ENDSEC;', { schema, categories: ['unique_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toEqual([
    [2, 'Probe.BySet'], [3, 'Probe.BySet'], [2, 'Probe.ByBag'], [3, 'Probe.ByBag'],
    [3, 'Probe.ByRepeated'], [2, 'Probe.ByRows'], [3, 'Probe.ByRows'], [3, 'Probe.ByList'],
  ]);
});

it('rejects duplicate derived SET members after applying their declared BAG ordering (#11886)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; TYPE Numbers = BAG OF INTEGER; END_TYPE;
TYPE Rows = SET OF Numbers; END_TYPE;
FUNCTION CountRows(V : Rows) : INTEGER; RETURN(SIZEOF(V)); END_FUNCTION;
FUNCTION MakeRows(A,B : INTEGER) : Rows; RETURN([[A,B],[B,A]]); END_FUNCTION;
ENTITY Probe; A, B : INTEGER; DERIVE Singles : SET OF INTEGER := [A,A]; Groups : Rows := [[A,B],[B,A]];
WHERE SingleCount : SIZEOF(Singles) = 1; GroupCount : SIZEOF(Groups) = 1;
ParamCount : CountRows([[A,B],[B,A]]) = 1; ReturnCount : SIZEOF(MakeRows(A,B)) = 1;
END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE(1,2);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.rule, f.category])).toEqual(
    ['SingleCount', 'GroupCount', 'ParamCount', 'ReturnCount'].map(label => ['Probe.' + label, 'evaluation_error']),
  );
});

it.each([
  ['SET OF INTEGER', '1,2', '2,1', true],
  ['BAG OF INTEGER', '1,2,1', '2,1,1', true],
  ['BAG OF INTEGER', '1,2,1', '2,1,2', false],
  ['LIST OF INTEGER', '1,2', '2,1', false],
  ['ARRAY [1:2] OF INTEGER', '1,2', '2,1', false],
] as const)('uses the concrete %s kind under generic aggregate declarations (#11886)', async (kind, a, b, equal) => {
  const { schema, coverage } = generated(`SCHEMA S;
TYPE Row = ${kind}; END_TYPE;
TYPE GenericRow = AGGREGATE OF INTEGER; END_TYPE;
ENTITY Box; Items : AGGREGATE OF INTEGER; END_ENTITY;
FUNCTION UniquePair(A,B : AGGREGATE OF INTEGER) : BOOLEAN;
LOCAL U : LIST OF UNIQUE AGGREGATE OF INTEGER; END_LOCAL; U := [A,B]; RETURN(SIZEOF(U) = 2); END_FUNCTION;
ENTITY Sample; Items : Row; DERIVE Key : GenericRow := GenericRow(Items); UNIQUE U : Key; END_ENTITY;
ENTITY Pair; A, B : Sample; WHERE EqualBoxes : Box(A.Items) = Box(B.Items); DistinctRows : UniquePair(A.Items,B.Items); END_ENTITY;
END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText(`DATA;#1=SAMPLE((${a}));#2=SAMPLE((${b}));#3=PAIR(#1,#2);ENDSEC;`,
    { schema, categories: ['entity_rule', 'unique_rule'] });
  expect(report.findings.map(f => [f.category, f.rule, f.instance])).toEqual(equal
    ? [['evaluation_error', 'Pair.DistinctRows', 3], ['unique_rule', 'Sample.U', 2]]
    : [['entity_rule', 'Pair.EqualBoxes', 3]]);
  const row = schema.aggregateType({ k: 'named', name: 'Row' })!;
  const tagged = [a, b].map(input => runtime.aggregateResult(input.split(',').map(Number), [row.kind]));
  expect(runtime.uniqueItems(tagged, schema, { k: 'named', name: 'GenericRow' })).toBe(!equal);
});

it('retains runtime SET ordering when resolving references for a generic UNIQUE key (#11898)', () => {
  const { schema } = generated(`SCHEMA S; ENTITY Node; END_ENTITY;
ENTITY Box; Items : AGGREGATE OF Node; UNIQUE U : Items; END_ENTITY; END_SCHEMA;`);
  for (const kind of ['SET', 'LIST'] as const) {
    const model = runtime.Model.fromStepText('DATA;#1=BOX((#3,#4));#2=BOX((#4,#3));#3=NODE();#4=NODE();ENDSEC;', schema);
    // The generic declaration leaves the kind to the value supplied by the model.
    for (const id of [1, 2]) {
      const values = model.get(id)!.attributes;
      values[0] = runtime.aggregateResult(values[0], [kind]);
    }
    const report = validateModel(model, { categories: ['unique_rule'] });
    expect(report.findings.map(f => [f.rule, f.instance]), kind).toEqual(kind === 'SET' ? [['Box.U', 2]] : []);
  }
});

it('includes concrete aggregate kinds in derived and nested UNIQUE keys (#11898)', async () => {
  const { schema, coverage } = generated(`SCHEMA S;
TYPE Ordered = LIST OF INTEGER; END_TYPE; TYPE Members = SET OF INTEGER; END_TYPE;
ENTITY Sample; Flag : BOOLEAN; Seq : Ordered; Grouped : Members;
DERIVE K : AGGREGATE OF INTEGER := Pick(Flag,Seq,Grouped); UNIQUE U : K; END_ENTITY;
FUNCTION Pick(F : BOOLEAN; A : Ordered; B : Members) : AGGREGATE OF INTEGER;
IF F THEN RETURN(A); END_IF; RETURN(B); END_FUNCTION; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=SAMPLE(.T.,(1,2),());#2=SAMPLE(.F.,(),(2,1));#3=SAMPLE(.F.,(),(1,2));#4=SAMPLE(.T.,(1,2),());ENDSEC;', { schema, categories: ['unique_rule'] });
  expect(report.findings.map(f => [f.rule, f.instance, f.message])).toEqual([
    ['Sample.U', 3, 'K must be unique; also used by #2'], ['Sample.U', 4, 'K must be unique; also used by #1'],
  ]);
  const list = runtime.aggregateResult([1,2], ['LIST']);
  const set = runtime.aggregateResult([2,1], ['SET']);
  expect(runtime.uniqueItems([[list],[set]], schema)).toBe(true);
});

it('requires mandatory own constructor attributes while accepting partial parent constructors (#11647)', async () => {
  const { schema } = generated(`SCHEMA S;
ENTITY Box; N : INTEGER; END_ENTITY;
ENTITY Child SUBTYPE OF (Box); Extra : OPTIONAL INTEGER; END_ENTITY;
ENTITY Probe; WHERE Missing : EXISTS(Box()); Present : EXISTS((Box(5) || Child()).N);
END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=PROBE();ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.rule, f.category])).toEqual([['Probe.Missing', 'evaluation_error']]);
});

it.each(['SET', 'BAG', 'LIST', 'ARRAY'])('enforces declared %s bounds on function returns (#11647)', async kind => {
  const bounds = kind === 'ARRAY' ? '[3:4]' : '[2:2]';
  const { schema } = generated(`SCHEMA S;
FUNCTION Short : ${kind} ${bounds} OF INTEGER; RETURN([1]); END_FUNCTION;
FUNCTION Fits : ${kind} ${bounds} OF INTEGER; RETURN([1,2]); END_FUNCTION;
ENTITY Probe; WHERE TooShort : EXISTS(Short()); Present : EXISTS(Fits()) AND (SIZEOF(Fits()) = 2);
END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=PROBE();ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings.map(f => [f.rule, f.category])).toEqual([['Probe.TooShort', 'evaluation_error']]);
});

it.each(['LIST OF INTEGER', 'ARRAY [3:4] OF INTEGER', 'LIST OF ARRAY [3:4] OF INTEGER'])(
  'matches stored and initialized derived %s keys (#11898)', async kind => {
    const nested = kind.startsWith('LIST OF ARRAY');
    const { schema, coverage } = generated(`SCHEMA S; TYPE Row = ${kind}; END_TYPE;
ENTITY Probe; Items : OPTIONAL Row; A, B : INTEGER;
DERIVE Key : Row := NVL(Items,${nested ? '[[A,B]]' : '[A,B]'}); UNIQUE U : Key; END_ENTITY; END_SCHEMA;`);
    expect(coverage.unsupported).toEqual([]);
    const items = nested ? '((1,2))' : '(1,2)';
    const report = await validateStepText(`DATA;#1=PROBE(${items},9,9);#2=PROBE($,1,2);#3=PROBE($,2,1);ENDSEC;`,
      { schema, categories: ['unique_rule'] });
    expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[2, 'Probe.U']]);
  },
);

it('uses the same SET/BAG equality for comparisons, unique items and derived UNIQUE rules (#11886)', async () => {
  const { schema, coverage } = generated(`SCHEMA S;
ENTITY Sample; Grouped : SET OF INTEGER; Counted : BAG OF INTEGER; UseBag : BOOLEAN;
DERIVE Key : AGGREGATE OF INTEGER := Choose(UseBag,Grouped,Counted); UNIQUE U : Key; END_ENTITY;
FUNCTION Choose(UseBag : BOOLEAN; Members : SET OF INTEGER; Counts : BAG OF INTEGER) : AGGREGATE OF INTEGER;
IF UseBag THEN RETURN(Counts); END_IF; RETURN(Members); END_FUNCTION; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const set = runtime.aggregateResult([1,2], ['SET']);
  for (const [members, equal] of [[[2,1], true], [[1,1], false], [[2,1,1], false]] as const) {
    const bag = runtime.aggregateResult([...members], ['BAG']);
    for (const [left, right] of [[set, bag], [bag, set]] as const) {
      expect(runtime.eq(left, right)).toBe(equal);
      expect(runtime.uniqueItems([left, right], schema)).toBe(!equal);
      expect(runtime.uniqueItems([[left], [right]], schema)).toBe(!equal);
    }
  }
  const report = await validateStepText('DATA;#1=SAMPLE((1,2),(),.F.);#2=SAMPLE((),(2,1),.T.);#3=SAMPLE((),(1,1),.T.);ENDSEC;',
    { schema, categories: ['unique_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule, f.message])).toEqual([[2, 'Sample.U', 'Key must be unique; also used by #1']]);
});

it('compares untagged aggregate initializers with every prior UNIQUE value (#11898)', async () => {
  const { schema, coverage } = generated(`SCHEMA S;
ENTITY Probe; F : BOOLEAN; Items : SET OF INTEGER; A,B : INTEGER;
DERIVE K : AGGREGATE OF INTEGER := Pick(F,Items,A,B); UNIQUE U : K; END_ENTITY;
FUNCTION Pick(F : BOOLEAN; Items : SET OF INTEGER; A,B : INTEGER) : AGGREGATE OF INTEGER;
IF F THEN RETURN(Items); END_IF; RETURN([A,B]); END_FUNCTION; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const raw = [1,2];
  const set = runtime.aggregateResult([2,1], ['SET']);
  expect(runtime.eq(raw, set)).toBe(true);
  expect(runtime.uniqueItems([raw,set])).toBe(false);
  expect(() => runtime.aggregateResult([raw,set], ['SET'])).toThrow(/duplicate/i);
  const report = await validateStepText('DATA;#1=PROBE(.F.,(),1,2);#2=PROBE(.T.,(2,1),0,0);#3=PROBE(.F.,(),2,1);ENDSEC;',
    { schema, categories: ['unique_rule'] });
  expect(report.findings.map(f => [f.instance, f.message])).toEqual([
    [2, 'K must be unique; also used by #1'], [3, 'K must be unique; also used by #2'],
  ]);
});

it('agrees on pairwise equality in unique items, SET initialization and union (#11898)', () => {
  const { schema } = generated('SCHEMA S; TYPE N = INTEGER; END_TYPE; TYPE M = INTEGER; END_TYPE; END_SCHEMA;');
  const inputs: unknown[] = [undefined, 1, { typed: { type: 'N', value: 1 } }, { typed: { type: 'M', value: 1 } },
    { ref: 1 }, { ref: 2 }, [{ ref: 2 }, { ref: 1 }]];
  for (const members of [[1,2], [2,1], [1,1]]) {
    inputs.push(members);
    for (const kind of ['SET', 'BAG', 'LIST', 'ARRAY'] as const) {
      if (kind === 'SET' && members[0] === members[1]) continue;
      const value = runtime.aggregateResult(members, [kind]);
      inputs.push(value, [value]);
    }
  }
  const values = inputs.map(input => runtime.fromAuthoring(schema, undefined, input));
  for (const [i, left] of values.entries()) for (const [j, right] of values.entries()) {
    const duplicate = runtime.eq(left, right) === true;
    expect(runtime.uniqueItems([inputs[i], inputs[j]], schema)).toBe(!duplicate);
    const construct = () => runtime.aggregateResult([left, right], ['SET']);
    if (duplicate) expect(construct).toThrow(/duplicate/i);
    else expect(construct()).toHaveLength(2);
    const union = runtime.add(runtime.markSet([left]), [right]);
    expect(union).toHaveLength(duplicate ? 1 : 2);
  }
});

it('matches an exhaustive comparison for bucketed population UNIQUE tuples (#11898)', () => {
  const { schema } = generated(`SCHEMA S; ENTITY Node; END_ENTITY;
ENTITY Probe; A, B : GENERIC; UNIQUE Single : A; Pair : A, B; END_ENTITY; END_SCHEMA;`);
  const values: runtime.Value[] = [1, new runtime.StepInteger(1), new runtime.StepReal(1), new runtime.StepReal(2.5),
    '1', 'E', true, runtime.UNKNOWN, new runtime.EnumValue('E'), new runtime.BinaryValue('0F'),
    new runtime.Ref(1), new runtime.Ref(2), new runtime.Ref(1),
    new runtime.Typed('A', 7), 7, new runtime.Typed('B', 7), undefined];
  for (const items of [[1,2], [2,1], [1,1], [new runtime.Ref(1), new runtime.Ref(2)]]) {
    values.push(items, [items]);
    for (const kind of ['LIST', 'ARRAY', 'SET', 'BAG'] as const) {
      if (kind === 'SET' && items[0] === items[1]) continue;
      const tagged = runtime.aggregateResult(items, [kind]);
      values.push(tagged, [tagged]);
    }
  }
  const tuples = values.flatMap((value): runtime.Value[][] => [[value, 'a'], [value, 'b'], ['a', value], [value, 'a']]);
  const text = 'DATA;#1=NODE();#2=NODE();' + tuples.map((_,i) => `#${i+3}=PROBE($,$);`).join('') + 'ENDSEC;';
  const model = runtime.Model.fromStepText(text, schema);
  const rows = tuples.map(([a,b], i): runtime.Value[] => {
    const inst = model.get(i + 3)!;
    inst.attributes[0] = a; inst.attributes[1] = b;
    return [runtime.attr(inst, 'A'), runtime.attr(inst, 'B')];
  });
  const findings = validateModel(model, { categories: ['unique_rule'] }).findings;
  for (const [rule, width] of [['Probe.Single', 1], ['Probe.Pair', 2]] as const) {
    const expected = rows.flatMap((row, i) => {
      const first = rows.findIndex((prior,j) => j < i && row.slice(0,width).every((v,k) => runtime.same(v, prior[k]) === true));
      return first < 0 ? [] : [[i+3, `${width === 1 ? 'A' : 'A, B'} must be unique; also used by #${first+3}`]];
    });
    expect(findings.filter(f => f.rule === rule).map(f => [f.instance, f.message])).toEqual(expected);
  }
});

it('copies aggregate FUNCTION parameters on entry before indexed writes (#11904)', async () => {
  const { schema, coverage } = generated(`SCHEMA S;
FUNCTION ReplaceFirst(Values : LIST OF INTEGER) : INTEGER;
Values[1] := 99; RETURN(Values[1]); END_FUNCTION;
ENTITY Probe; Values : LIST OF INTEGER;
WHERE FunctionRan : ReplaceFirst(Values) = 99; CallerUnchanged : Values[1] = 1;
END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE((1,2));ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings).toEqual([]);
});

it('copies a LIST OF SELECT entity alias for detached authoring refinements (#11904)', async () => {
  const { schema, schemas, coverage } = generated(`SCHEMA S; ENTITY Node; END_ENTITY;
TYPE NodeChoice = SELECT (Node); END_TYPE; TYPE Nodes = LIST OF NodeChoice;
WHERE NonEmpty : CountNodes(SELF) > 0; PopulationRule : HasReferrer(SELF); END_TYPE;
ENTITY Probe; Target : Node; END_ENTITY; ENTITY Holder; Values : Nodes; END_ENTITY;
FUNCTION CountNodes(Values : Nodes) : INTEGER; RETURN(SIZEOF(Values)); END_FUNCTION;
FUNCTION HasReferrer(Values : Nodes) : BOOLEAN;
RETURN(SIZEOF(USEDIN(Values[1], 'S.PROBE.TARGET')) = 0); END_FUNCTION;
TYPE Positive = INTEGER; WHERE PositiveValue : IsPositive(SELF); END_TYPE;
FUNCTION IsPositive(Value : INTEGER) : BOOLEAN; RETURN(Value > 0); END_FUNCTION;
END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  expect(schemas.Nodes.safeParse([{ ref: 7 }]).success).toBe(true);
  const report = await validateStepText('DATA;#1=NODE();#2=PROBE(#1);#3=HOLDER((#1));ENDSEC;', { schema, categories: ['simpletype_rule'] });
  expect(report.findings.map(f => [f.instance, f.rule])).toContainEqual([3, 'Nodes.PopulationRule']);
  expect(schemas.Positive.safeParse(1).success).toBe(true);
  expect(schemas.Positive.safeParse(-1).success).toBe(false);
});

it('preserves both typed LIST members when appending a nested SELECT leaf (#11904)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; TYPE Row = LIST OF INTEGER; END_TYPE;
TYPE Inner = SELECT (Row); END_TYPE; TYPE Choice = SELECT (Inner); END_TYPE;
ENTITY Probe; Items : LIST OF Choice;
WHERE AppendedSize : SIZEOF(Items + Row([7])) = 2;
AppendedFirst : (Items + Row([7]))[1] = Row([1]);
AppendedSecond : (Items + Row([7]))[2] = Row([7]);
END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE((ROW((1))));ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings).toEqual([]);
});

it('retains nested LIST metadata through BAG conversion, DERIVE and parameter passing (#11904)', async () => {
  const { schema, coverage } = generated(`SCHEMA S; TYPE Row = LIST OF INTEGER; END_TYPE;
TYPE Rows = BAG OF Row; END_TYPE;
FUNCTION MakeRows(N : INTEGER) : Rows; RETURN([Row([N])]); END_FUNCTION;
FUNCTION AppendRow(Values : Rows; Value : Row) : Rows; RETURN(Values + Value); END_FUNCTION;
ENTITY Probe; N : INTEGER; DERIVE Values : Rows := MakeRows(N);
WHERE AppendsDefinedList : (SIZEOF(QUERY(Appended <* AppendRow(Values, Row([9])) | Appended = Row([1]))) = 1)
AND (SIZEOF(QUERY(Appended <* AppendRow(Values, Row([9])) | Appended = Row([9]))) = 1);
END_ENTITY; END_SCHEMA;`);
  expect(coverage.unsupported).toEqual([]);
  const report = await validateStepText('DATA;#1=PROBE(1);ENDSEC;', { schema, categories: ['entity_rule'] });
  expect(report.findings).toEqual([]);
});

it('compares aggregate kinds and ARRAY lower bounds in generic UNIQUE values (#11904)', () => {
  const list = runtime.aggregateResult([1, 2], ['LIST']);
  const arrayAtOne = runtime.assignArray([1, 2], 1, 2);
  const arrayAtZero = runtime.assignArray([1, 2], 0, 1);
  expect(runtime.eq(list, arrayAtOne)).toBe(false);
  expect(runtime.uniqueItems([list, arrayAtOne])).toBe(true);
  expect(runtime.eq(arrayAtOne, arrayAtZero)).toBe(true);
  expect(runtime.uniqueItems([arrayAtOne, arrayAtZero])).toBe(false);
  const { schema } = generated('SCHEMA S; ENTITY Box; Items : AGGREGATE OF INTEGER; UNIQUE U : Items; END_ENTITY; END_SCHEMA;');
  const model = runtime.Model.fromStepText('DATA;#1=BOX((1,2));#2=BOX((1,2));#3=BOX((1,2));ENDSEC;', schema);
  model.get(1)!.attributes[0] = list;
  model.get(2)!.attributes[0] = arrayAtOne;
  model.get(3)!.attributes[0] = arrayAtZero;
  const report = validateModel(model, { categories: ['unique_rule'] });
  expect(report.findings.map(f => [f.rule, f.instance, f.message])).toEqual([['Box.U', 3, 'Items must be unique; also used by #2']]);
});

it('keeps qualified type-rule value attributes distinct in parity normalization (#11904)', () => {
  const expected = oracleKey({ type: 'simpletype_rule', instance: 1, attribute: 'Choice.Rule', valueAttribute: 'B.X', message: '' });
  const actual = ourKey({ category: 'simpletype_rule', instance: 1, rule: 'Choice.Rule', attribute: 'A.X', message: '' });
  expect(actual.valueAttribute).toBe('a.x');
  const actualKeys = new Set([keyString(actual)]);
  const expectedKeys = new Set([keyString(expected)]);
  expect([...actualKeys].filter(key => !expectedKeys.has(key))).toHaveLength(1);
  expect([...expectedKeys].filter(key => !actualKeys.has(key))).toHaveLength(1);
});

it('uses the actual entity as fallback when an oracle finding lacks instanceText (#11904)', () => {
  const comparison = compareFile('custom.ifc', 'crafted', 'S', [
    { category: 'simpletype_rule', instance: 1, entity: 'C', rule: 'Choice.Rule', attribute: 'C.X', message: 'failed' },
  ], [{ type: 'simpletype_rule', instance: 1, attribute: 'Choice.Rule', valueAttribute: 'C.X', message: '' }], 0);
  expect(comparison.tp).toEqual(['choice.rule|1|x']);
  expect(comparison.fp).toEqual([]);
  expect(comparison.fn).toEqual([]);
});

it('matches a sole inherited type-rule attribute under its declaring entity (#11904)', async () => {
  const { schema } = generated(`SCHEMA S; TYPE Positive = INTEGER; WHERE AboveZero : SELF > 0; END_TYPE;
ENTITY A; X : Positive; END_ENTITY; ENTITY C SUBTYPE OF (A); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C(-1);ENDSEC;', { schema, categories: ['simpletype_rule'] });
  expect(report.findings.map(f => [f.entity, f.attribute])).toEqual([['C', 'C.X']]);
  const comparison = compareFile('custom.ifc', 'crafted', 'S', report.findings, [
    { type: 'simpletype_rule', instance: 1, attribute: 'Positive.AboveZero', valueAttribute: 'A.X', instanceText: '#1=C(-1)', message: '' },
  ], 0, undefined, undefined, schema);
  expect(comparison.tp).toEqual(['positive.abovezero|1|x']);
  expect(comparison.fp).toEqual([]);
  expect(comparison.fn).toEqual([]);
});

it('matches a sole inherited inverse under its declaring entity (#11904)', async () => {
  const { schema } = generated(`SCHEMA S; ENTITY A; INVERSE Links : SET [2:?] OF Ref FOR Target; END_ENTITY;
ENTITY C SUBTYPE OF (A); END_ENTITY; ENTITY Ref; Target : A; END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C();#2=REF(#1);ENDSEC;', { schema, categories: ['schema'] });
  expect(report.findings.map(f => [f.instance, f.entity, f.attribute])).toContainEqual([1, 'C', 'C.Links']);
  const comparison = compareFile('custom.ifc', 'crafted', 'S', report.findings, [{
    type: 'schema', instance: 1, attribute: 'A.Links', instanceText: '#1=C()', message: 'With inverse: Links has too few values',
  }], 0, undefined, undefined, schema);
  expect(comparison.tp).toEqual(['inverse-cardinality:links|1']);
  expect(comparison.fp).toEqual([]);
  expect(comparison.fn).toEqual([]);
});

it('matches inherited inverse qualifiers without schema metadata (#11904)', () => {
  const comparison = compareFile('custom.ifc', 'crafted', 'S', [
    { category: 'schema', instance: 1, entity: 'C', rule: 'inverse-cardinality', attribute: 'C.Links', message: 'too few values' },
  ], [{
    type: 'schema', instance: 1, attribute: 'A.Links', instanceText: '#1=C()', message: 'With inverse: Links has too few values',
  }], 0);
  expect(comparison.tp).toEqual(['inverse-cardinality:links|1']);
  expect(comparison.fp).toEqual([]);
  expect(comparison.fn).toEqual([]);
});

it('distinguishes two declaring inverse qualifiers without schema metadata (#11904)', () => {
  const comparison = compareFile('custom.ifc', 'crafted', 'S', [
    { category: 'schema', instance: 4, entity: 'C', rule: 'inverse-cardinality', attribute: 'A.Links', message: 'too few values' },
  ], [{
    type: 'schema', instance: 4, attribute: 'B.Links', instanceText: '#4=C()', message: 'With inverse: Links has too few values',
  }], 0);
  expect(comparison.tp).toEqual([]);
  expect(comparison.fp).toEqual(['inverse-cardinality:a.links|4']);
  expect(comparison.fn).toEqual(['inverse-cardinality:b.links|4']);
});

it('retains both declaring attributes in custom multi-parent type-rule findings (#11904)', async () => {
  const { schema } = generated(`SCHEMA S; TYPE Positive = INTEGER; WHERE AboveZero : SELF > 0; END_TYPE;
ENTITY A; X : Positive; END_ENTITY; ENTITY B; X : Positive; END_ENTITY;
ENTITY C SUBTYPE OF (A,B); END_ENTITY; END_SCHEMA;`);
  const report = await validateStepText('DATA;#1=C(-1,1);ENDSEC;', { schema, categories: ['simpletype_rule'] });
  expect(report.findings.map(f => [f.attribute, ourKey(f).valueAttribute])).toEqual([
    ['A.X', 'a.x'],
  ]);
  const oracle = oracleKey({ type: 'simpletype_rule', instance: 1, attribute: 'Positive.AboveZero', valueAttribute: 'B.X', message: '' });
  const actual = ourKey(report.findings[0]);
  const ours = [keyString(actual)], references = [keyString(oracle)];
  expect([
    ours.filter(key => !references.includes(key)).length,
    references.filter(key => !ours.includes(key)).length,
  ]).toEqual([1, 1]);
  const comparison = compareFile('custom.ifc', 'crafted', 'S', report.findings, [{
    type: 'simpletype_rule', instance: 1, attribute: 'Positive.AboveZero', valueAttribute: 'B.X', instanceText: '#1=C(-1,1)', message: '',
  }], 0, undefined, undefined, schema);
  expect(comparison.tp).toEqual([]);
  expect(comparison.fp).toEqual(['positive.abovezero|1|a.x']);
  expect(comparison.fn).toEqual(['positive.abovezero|1|b.x']);
});

it('does not reuse resolved points across IFC4 validations (#14239)', async () => {
  const model = runtime.Model.fromStepText(`DATA;
    #1=IFCCARTESIANPOINT((0.,0.));
    #2=IFCCARTESIANPOINT((1.,1.));
    #3=IFCCARTESIANPOINT((1.,1.,1.));
    #4=IFCPOLYLINE((#1,#3));
    ENDSEC;`, await loadSchema('IFC4'));
  const polyline = model.get(4)!;
  const rules = () => validateModel(model, { categories: ['entity_rule'] }).findings.map(f => f.rule);
  expect(rules()).toEqual(['IfcPolyline.SameDim']);
  runtime.setIndex(runtime.attr(polyline, 'POINTS'), 2, model.get(2));
  expect(rules()).toEqual(['IfcPolyline.SameDim']);
  polyline.attributes[0] = [new runtime.Ref(1), new runtime.Ref(2)];
  expect(rules()).toEqual([]);
  polyline.attributes[0] = [new runtime.Ref(1), new runtime.Ref(3)];
  expect(rules()).toEqual(['IfcPolyline.SameDim']);
});

it('resolves an aggregate once per validation and respects transient changes (#14239)', () => {
  const checks = Array.from({ length: 128 }, (_, i) => `WR${i}: SIZEOF(Items) = 1;`).join(' ');
  const { schema } = generated(`SCHEMA S; ENTITY Item; END_ENTITY; ENTITY Box; Items : LIST OF Item; WHERE ${checks} END_ENTITY; END_SCHEMA;`);
  const model = runtime.Model.fromStepText('DATA;#1=ITEM();#2=BOX((#1));ENDSEC;', schema);
  const box = model.get(2)!;
  const item = model.get(1)!;
  let reads = 0;
  const raw = box.attributes[0];
  if (!runtime.isAggregate(raw)) throw new Error('Expected a list');
  const ref = raw[0];
  Object.defineProperty(raw, 0, { get() { reads++; return ref; } });
  for (let run = 0; run < 2; run++) {
    reads = 0;
    const report = validateModel(model, { categories: ['entity_rule'] });
    expect(report.stats.entityRuleEvaluations).toBe(128);
    expect(report.findings).toEqual([]);
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(2);
  }
  const transient = new runtime.EntityInstance(model, 0, box.entity, [[item]], true);
  expect(runtime.index(runtime.attr(transient, 'ITEMS'), 1)).toBe(item);
  runtime.setAttr(transient, 'ITEMS', []);
  expect(runtime.attr(transient, 'ITEMS')).toHaveLength(0);
});
