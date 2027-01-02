/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The numbers `model_audit` and `ids_validate` report.
 *
 * `read-after-write.test.ts` covers which *issues* the audit raises over a
 * mutation overlay, but nothing covered the arithmetic that turns those issues
 * into the Lighthouse-style scores an agent actually reads and reports onward —
 * `scoreFromIssues` could stop weighting warnings entirely and the suite stayed
 * green. Nor did anything cover `summarizeIdsReport`'s empty-specification rule,
 * where `specPassed = ents.length > 0` could become `= true` and a rule that
 * matched no entity at all would be counted as passed. Both failures are silent
 * in the worst way: the tool still returns a confident, plausible score.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CallToolResult } from '../protocol/index.js';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { validationTools } from './validation.js';

function guid(mnemonic: string): string {
  return (mnemonic + '0'.repeat(22)).slice(0, 22);
}

const PREAMBLE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
`;

const TAIL = `ENDSEC;
END-ISO-10303-21;
`;

/**
 * Project + Site + Building, every required entity present, one named wall.
 * The only structural finding is the missing IfcBuildingStorey, which is a
 * *warning* — which is exactly what makes this fixture able to discriminate
 * the warning weight from the error weight.
 */
const WARNING_ONLY = PREAMBLE + `#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#2= IFCSITE('${guid('SITE')}',$,'Site',$,$,#40,$,$,.ELEMENT.,$,$,$,$,$);
#3= IFCBUILDING('${guid('BLDG')}',$,'B',$,$,#40,$,$,.ELEMENT.,$,$,$);
#72= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#40,$,'tagA',$);
` + TAIL;

/** Same, but with a storey present and the Site missing — one *error*, no warning. */
const ERROR_ONLY = PREAMBLE + `#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#3= IFCBUILDING('${guid('BLDG')}',$,'B',$,$,#40,$,$,.ELEMENT.,$,$,$);
#4= IFCBUILDINGSTOREY('${guid('STOR')}',$,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#72= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#40,$,'tagA',$);
` + TAIL;

/** Everything present, but one of two walls carries no Name. */
const UNNAMED = PREAMBLE + `#1= IFCPROJECT('${guid('PROJ')}',$,'Proj',$,$,$,$,(#20),#30);
#2= IFCSITE('${guid('SITE')}',$,'Site',$,$,#40,$,$,.ELEMENT.,$,$,$,$,$);
#3= IFCBUILDING('${guid('BLDG')}',$,'B',$,$,#40,$,$,.ELEMENT.,$,$,$);
#4= IFCBUILDINGSTOREY('${guid('STOR')}',$,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#72= IFCWALL('${guid('WALA')}',$,'Wall A',$,$,#40,$,'tagA',$);
#73= IFCWALL('${guid('WALB')}',$,$,$,$,#40,$,'tagB',$);
` + TAIL;

interface AuditShape {
  overall: number;
  scores: { structure: number; identity: number; dataQuality: number };
  issues: Array<{ severity: string; category: string; rule: string; message: string }>;
  totals: { products: number; unnamed: number; duplicateGlobalIds: number };
}

interface IdsShape {
  summary: {
    totalSpecifications: number;
    passedSpecifications: number;
    failedSpecifications: number;
    notApplicableSpecifications: number;
    totalEntities: number;
    passedEntities: number;
    failedEntities: number;
    overallPassRate: number;
  };
}

function tool(name: string) {
  const found = validationTools.find((t) => t.name === name);
  if (!found) throw new Error(`${name} not registered`);
  return found;
}

let tmp: string;

async function auditOf(file: string): Promise<AuditShape> {
  return (await run(file, 'model_audit', {})).structuredContent as unknown as AuditShape;
}

async function run(file: string, name: string, input: Record<string, unknown>): Promise<CallToolResult> {
  const ctx: ToolContext = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
  };
  ctx.registry.add(await loadIfcModel(join(tmp, file), { modelId: 'm' }));
  return tool(name).handler(input, ctx);
}

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-validation-'));
  await writeFile(join(tmp, 'warning-only.ifc'), WARNING_ONLY, 'utf-8');
  await writeFile(join(tmp, 'error-only.ifc'), ERROR_ONLY, 'utf-8');
  await writeFile(join(tmp, 'unnamed.ifc'), UNNAMED, 'utf-8');
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('model_audit scoring', () => {
  it('docks a structural warning 10 points, distinctly from an error', async () => {
    const warned = await auditOf('warning-only.ifc');
    // Exactly one structural finding, and it is a warning — so the score below
    // is attributable to the warning weight and nothing else.
    expect(warned.issues.filter((i) => i.category === 'structure')).toEqual([
      expect.objectContaining({ severity: 'warning', rule: 'has-storeys' }),
    ]);
    expect(warned.scores.structure).toBe(90);
  });

  it('docks a structural error 25 points', async () => {
    const errored = await auditOf('error-only.ifc');
    expect(errored.issues.filter((i) => i.category === 'structure')).toEqual([
      expect.objectContaining({ severity: 'error', rule: 'required-entity' }),
    ]);
    // 25 ≠ 10, so the two weights cannot be collapsed into one and still
    // satisfy both tests.
    expect(errored.scores.structure).toBe(75);
  });

  it('scores dataQuality on the share of *named* products', async () => {
    const audit = await auditOf('unnamed.ifc');
    // Four products (project, site, building, storey are spatial; the two walls
    // and the spatial containers that `isProductType` accepts make up the
    // denominator) — pinned, because a denominator that silently grew to
    // include geometry primitives is the #2003-class defect this score had.
    expect(audit.totals.unnamed).toBe(1);
    expect(audit.totals.products).toBe(6);
    expect(audit.scores.dataQuality).toBe(83);
    expect(audit.issues.map((i) => i.rule)).toContain('has-name');
  });

  it('scores a clean identity at 100 and averages the three categories', async () => {
    const audit = await auditOf('warning-only.ifc');
    expect(audit.totals.duplicateGlobalIds).toBe(0);
    expect(audit.scores.identity).toBe(100);
    expect(audit.overall).toBe(
      Math.round((audit.scores.structure + audit.scores.identity + audit.scores.dataQuality) / 3),
    );
  });
});

const IDS_MATCHING_NOTHING = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS"
     xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Unmatched</title></info>
  <specifications>
    <specification name="Furniture must be named" ifcVersion="IFC4">
      <applicability>
        <entity><name><simpleValue>IFCFURNITURE</simpleValue></name></entity>
      </applicability>
      <requirements>
        <attribute><name><simpleValue>Name</simpleValue></name></attribute>
      </requirements>
    </specification>
  </specifications>
</ids>`;

const IDS_MATCHING_WALLS = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS"
     xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Walls</title></info>
  <specifications>
    <specification name="Walls must be named" ifcVersion="IFC4">
      <applicability>
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <attribute><name><simpleValue>Name</simpleValue></name></attribute>
      </requirements>
    </specification>
  </specifications>
</ids>`;

/**
 * `minOccurs="0"` opts a specification out of the IDS 1.0 default
 * (REQUIRED — at least one match). No IFCFURNITURE exists in
 * `warning-only.ifc`, so this legitimately matches zero entities and
 * must be reported as a pass, not a fail — the case the buggy
 * `entityResults.length > 0` rule got backwards.
 */
const IDS_OPTIONAL_MATCHING_NOTHING = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS"
     xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Optional furniture</title></info>
  <specifications>
    <specification name="Furniture, if present, must be named" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCFURNITURE</simpleValue></name></entity>
      </applicability>
      <requirements>
        <attribute><name><simpleValue>Name</simpleValue></name></attribute>
      </requirements>
    </specification>
  </specifications>
</ids>`;

describe('ids_validate summary', () => {
  it('counts a minOccurs="0" specification that matched no entity as passed, not failed', async () => {
    // Counter-example to the vacuous-fail test below: an explicit
    // `minOccurs="0"` makes zero matches a legitimate pass. The old
    // `summarizeIdsReport` derived `specPassed = entityResults.length > 0`
    // and ignored `spec.status` entirely, so it reported this as failed
    // regardless of cardinality — indistinguishable from the required-spec
    // case. Reading `report.summary` (which honours `spec.status`) is the
    // only way to tell the two apart.
    const out = (await run('warning-only.ifc', 'ids_validate', {
      ids_xml: IDS_OPTIONAL_MATCHING_NOTHING,
    })).structuredContent as unknown as IdsShape;
    expect(out.summary.totalSpecifications).toBe(1);
    expect(out.summary.totalEntities).toBe(0);
    expect(out.summary.passedSpecifications).toBe(1);
    expect(out.summary.failedSpecifications).toBe(0);
  });


  it('does not count a specification that matched no entity as passed', async () => {
    // The vacuous-pass rule. A spec whose applicability selects nothing has an
    // empty `entityResults`; counting it as passed is how an IDS typo turns
    // into a green report, which is the single most misleading thing this tool
    // can tell an agent.
    const out = (await run('warning-only.ifc', 'ids_validate', {
      ids_xml: IDS_MATCHING_NOTHING,
    })).structuredContent as unknown as IdsShape;
    expect(out.summary.totalSpecifications).toBe(1);
    expect(out.summary.totalEntities).toBe(0);
    expect(out.summary.passedSpecifications).toBe(0);
    expect(out.summary.failedSpecifications).toBe(1);
  });

  it('counts a specification whose matched entities all pass', async () => {
    // Counter-example: with the same requirement against a spec that *does*
    // match, the pass is real — so the failure above is about emptiness, not
    // about `passedSpecifications` being stuck at zero.
    const out = (await run('warning-only.ifc', 'ids_validate', {
      ids_xml: IDS_MATCHING_WALLS,
    })).structuredContent as unknown as IdsShape;
    expect(out.summary.totalEntities).toBeGreaterThan(0);
    expect(out.summary.failedEntities).toBe(0);
    expect(out.summary.passedSpecifications).toBe(1);
    expect(out.summary.failedSpecifications).toBe(0);
  });

  it('reports failures when a matched entity does not satisfy the requirement', async () => {
    const out = (await run('unnamed.ifc', 'ids_validate', {
      ids_xml: IDS_MATCHING_WALLS,
    })).structuredContent as unknown as IdsShape;
    expect(out.summary.totalEntities).toBe(2);
    expect(out.summary.failedEntities).toBe(1);
    expect(out.summary.passedEntities).toBe(1);
    expect(out.summary.passedSpecifications).toBe(0);
  });
});

describe('ids_validate locale', () => {
  it('translates failureReason text into the requested locale, instead of ignoring the field', async () => {
    // `unnamed.ifc` has one wall with no Name, so this spec fails for it and
    // produces a failureReason string — the thing a translator rewrites.
    const en = (await run('unnamed.ifc', 'ids_validate', {
      ids_xml: IDS_MATCHING_WALLS, locale: 'en',
    })).structuredContent as unknown as IdsShape & {
      report: { specificationResults: Array<{ entityResults: Array<{ requirementResults?: Array<{ failureReason?: string }> }> }> };
    };
    const de = (await run('unnamed.ifc', 'ids_validate', {
      ids_xml: IDS_MATCHING_WALLS, locale: 'de',
    })).structuredContent as unknown as typeof en;

    const enReasons = en.report.specificationResults[0].entityResults
      .flatMap((e) => e.requirementResults ?? [])
      .map((r) => r.failureReason)
      .filter((r): r is string => r !== undefined);
    const deReasons = de.report.specificationResults[0].entityResults
      .flatMap((e) => e.requirementResults ?? [])
      .map((r) => r.failureReason)
      .filter((r): r is string => r !== undefined);

    expect(enReasons.length).toBeGreaterThan(0);
    // Before the fix, `locale` was read into a variable and immediately
    // discarded (`void input.locale`) — no translator was ever built, so
    // every locale produced byte-identical English text.
    expect(deReasons).not.toEqual(enReasons);
  });
});

describe('ids source resolution', () => {
  it('rejects a call that supplies neither ids_xml nor ids_path', async () => {
    await expect(run('warning-only.ifc', 'ids_validate', {})).rejects.toThrow(/ids_xml or ids_path/);
    await expect(run('warning-only.ifc', 'ids_explain', {})).rejects.toThrow(/ids_xml or ids_path/);
  });

  it('applies the allowedPaths guard to ids_explain, not only to ids_validate', async () => {
    // Both tools share `loadIdsXml` so both enforce the allowlist; a path
    // outside it must be refused rather than read.
    await expect(run('warning-only.ifc', 'ids_explain', { ids_path: '/etc/hosts' }))
      .rejects.toThrow(/outside allowed roots|sensitive home entry/i);
  });

  it('errors when the named specification is not in the document', async () => {
    await expect(run('warning-only.ifc', 'ids_explain', {
      ids_xml: IDS_MATCHING_WALLS, spec_name: 'No such spec',
    })).rejects.toThrow(/not found in IDS document/);
  });
});

describe('ids_validate incomplete checks (#15686)', () => {
  it('distinguishes unreadable values in text and structured output', async () => {
    const xml = IDS_MATCHING_WALLS.replace('</attribute>', '<value><xs:restriction base="xs:integer"><xs:minInclusive value="bad"/></xs:restriction></value></attribute>');
    const out = await run('warning-only.ifc', 'ids_validate', { ids_xml: xml });
    expect(out.content[0]).toMatchObject({ text: expect.stringContaining('0/1 specs passed, 1 not evaluated') });
    expect(out.structuredContent).toMatchObject({
      summary: { notEvaluatedSpecifications: 1, failedSpecifications: 1 },
      report: { specificationResults: [{ notEvaluated: [{ expressId: 72, reason: expect.stringContaining('bad') }] }] },
    });
  });

  it('warns about unknown classes while keeping the optional zero-match pass', async () => {
    const out = await run('warning-only.ifc', 'ids_validate', {
      ids_xml: IDS_OPTIONAL_MATCHING_NOTHING.replace('IFCFURNITURE', 'IFCWALLL'),
    });
    expect(out.content[0]).toMatchObject({ text: expect.stringMatching(/warning.*IFCWALLL/i) });
    expect(out.structuredContent).toMatchObject({ summary: { passedSpecifications: 1 } });
  });

  it('warns about misspelled properties and unknown reserved sets as the CLI does', async () => {
    const xml = IDS_MATCHING_WALLS.replace(/<attribute>.*<\/attribute>/, `
      <property><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
        <baseName><simpleValue>IsExternall</simpleValue></baseName></property>
      <property><propertySet><simpleValue>Pset_NotPublishedByBSI</simpleValue></propertySet>
        <baseName><simpleValue>SomeProperty</simpleValue></baseName></property>`);
    const out = await run('warning-only.ifc', 'ids_validate', { ids_xml: xml });
    expect(out.structuredContent).toMatchObject({ warnings: expect.arrayContaining([
      expect.stringContaining('IsExternall'), expect.stringContaining('Pset_NotPublishedByBSI'),
    ]) });
  });

  it('stops at the next progress boundary when the caller cancels', async () => {
    const controller = new AbortController();
    let calls = 0;
    const registry = new InMemoryModelRegistry();
    registry.add(await loadIfcModel(join(tmp, 'warning-only.ifc'), { modelId: 'm' }));
    try {
      await expect(tool('ids_validate').handler({ ids_xml: IDS_MATCHING_WALLS }, {
        registry, scope: fullScope(), signal: controller.signal, log: SILENT_LOGGER,
        config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
        progress: { report() { calls++; controller.abort(); } },
      })).rejects.toMatchObject({ name: 'AbortError' });
      expect(calls).toBe(1);
    } finally {
      registry.remove('m');
    }
  });

  it('refuses unreadable STEP models with PARSE_FAILED and returns optional notEvaluated gently for unread records', async () => {
    const base = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);",
      "#10=IFCWALL('0Wall0000000000000000a',$,'Wall A',$,$,$,$,$,$);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');

    await writeFile(join(tmp, 'unreadable-audit.ifc'), base.replace('DATA;', 'DATA;\n/*\0*/'));
    await expect(run('unreadable-audit.ifc', 'model_audit', {})).rejects.toMatchObject({ code: 'PARSE_FAILED' });
    await expect(run('unreadable-audit.ifc', 'ids_validate', { ids_xml: IDS_MATCHING_WALLS })).rejects.toMatchObject({ code: 'PARSE_FAILED' });

    await writeFile(join(tmp, 'unread-audit.ifc'), base.replace('DATA;', "DATA;\n#999999999999=IFCDOOR('0Door0000000000000000a',$,'D',$,$,$,$,$,$);"));
    const auditOut = await run('unread-audit.ifc', 'model_audit', {});
    expect(auditOut.content[0]).toMatchObject({ text: expect.stringMatching(/Could not be checked completely/i) });
    expect(auditOut.structuredContent).toMatchObject({
      notEvaluated: [expect.objectContaining({ expressId: 999999999999 })],
    });
  });
});
