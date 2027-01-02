/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite ids --json` exit-code contract.
 *
 * The human-readable path has always set `process.exitCode` from
 * `summary.failedSpecifications` so a CI step piping through this command
 * fails when the model fails IDS validation. The `--json` path returned
 * right after `printJson(...)` without ever touching `process.exitCode` --
 * a script driving this command with `--json` (the shape any script would
 * actually parse) saw a clean exit 0 even when every specification failed.
 * Proven by direct invocation: `ifc-lite ids <fail-fixture> --json` exited 0
 * while the same fixture without `--json` exited 1.
 */

import { describe, expect, it, vi, afterEach, afterAll } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { idsCommand } from './ids.js';

const here = dirname(fileURLToPath(import.meta.url));
const corpus = resolve(here, '../../../ids/src/__corpus__/buildingsmart-ids/classification');
const FAIL_IFC = resolve(corpus, 'fail-systems_should_match_exactly_2_5.ifc');
const FAIL_IDS = resolve(corpus, 'fail-systems_should_match_exactly_2_5.ids');
const PASS_IFC = resolve(corpus, 'pass-systems_should_match_exactly_1_5.ifc');
const PASS_IDS = resolve(corpus, 'pass-systems_should_match_exactly_1_5.ids');

function silenceOutput() {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
}

function capturedStdout(): string[] {
  const chunks: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  return chunks;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// Fixtures for the zero-specification and not-applicable cases, written to a
// scratch dir since the corpus only carries genuine pass/fail rulesets.
const scratchDir = mkdtempSync(join(tmpdir(), 'ids-cli-test-'));

const ZERO_SPEC_IDS = join(scratchDir, 'zero-spec.ids');
writeFileSync(
  ZERO_SPEC_IDS,
  `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info>
    <title>Zero specifications</title>
  </info>
  <specifications>
  </specifications>
</ids>
`
);

// Applicability matches an entity type absent from PASS_IFC (which has
// IFCPROJECT/IFCWALL/IFCSLAB/IFCCOLUMN/IFCBEAM but no IFCDOOR), so the one
// specification here is legitimately not-applicable -- distinct from the
// zero-specification case above. `minOccurs="0"` marks the applicability as
// optional; without it the parser defaults minOccurs to 1 (REQUIRED), which
// would make zero matches a cardinality failure rather than a vacuous pass.
const NOT_APPLICABLE_IDS = join(scratchDir, 'not-applicable.ids');
writeFileSync(
  NOT_APPLICABLE_IDS,
  `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info>
    <title>Not applicable</title>
  </info>
  <specifications>
    <specification name="No doors here" ifcVersion="IFC2X3 IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity>
          <name>
            <simpleValue>IFCDOOR</simpleValue>
          </name>
        </entity>
      </applicability>
      <requirements>
        <classification>
          <system>
            <simpleValue>Foobar</simpleValue>
          </system>
        </classification>
      </requirements>
    </specification>
  </specifications>
</ids>
`
);

afterAll(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

describe('idsCommand --json exit code', () => {
  it('sets a non-zero exit code when the JSON report contains a failed specification', async () => {
    silenceOutput();
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = 0;
      await idsCommand([FAIL_IFC, FAIL_IDS, '--json']);
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('leaves the exit code at 0 for a fully passing --json run', async () => {
    silenceOutput();
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = 0;
      await idsCommand([PASS_IFC, PASS_IDS, '--json']);
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('agrees with the non-JSON path on the same failing input', async () => {
    silenceOutput();
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = 0;
      await idsCommand([FAIL_IFC, FAIL_IDS]);
      const humanExit = process.exitCode;

      process.exitCode = 0;
      await idsCommand([FAIL_IFC, FAIL_IDS, '--json']);
      const jsonExit = process.exitCode;

      expect(jsonExit).toBe(humanExit);
      expect(jsonExit).toBe(1);
    } finally {
      process.exitCode = previousExitCode;
    }
  });
});

describe('idsCommand zero-specification ruleset (#5190)', () => {
  it('human path: exits non-zero with a message distinguishing an empty ruleset from a failure', async () => {
    const chunks = capturedStdout();
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = 0;
      await idsCommand([PASS_IFC, ZERO_SPEC_IDS]);
      expect(process.exitCode).not.toBe(0);
      const out = chunks.join('');
      expect(out).toContain('declares zero specifications');
      expect(out).not.toContain('Result: PASS');
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('--json path: exits non-zero and carries a machine-readable error field', async () => {
    const chunks = capturedStdout();
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = 0;
      await idsCommand([PASS_IFC, ZERO_SPEC_IDS, '--json']);
      expect(process.exitCode).not.toBe(0);
      const parsed = JSON.parse(chunks.join(''));
      expect(parsed.error).toBe('declares zero specifications');
      expect(parsed.summary.totalSpecifications).toBe(0);
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('no-regression pin: a ruleset whose specifications all pass still exits 0', async () => {
    silenceOutput();
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = 0;
      await idsCommand([PASS_IFC, PASS_IDS]);
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('no-regression pin: specifications that exist but match no entities (not-applicable) still exit 0', async () => {
    const chunks = capturedStdout();
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = 0;
      await idsCommand([PASS_IFC, NOT_APPLICABLE_IDS]);
      expect(process.exitCode).toBe(0);
      expect(chunks.join('')).toContain('Result: PASS');
    } finally {
      process.exitCode = previousExitCode;
    }
  });
});

// #15686: an unreadable restriction is neither a clean pass nor proof of a violation.
const unresolved = `<specification name="Unreadable" ifcVersion="IFC4">
  <applicability><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
  <requirements><attribute cardinality="prohibited"><name><simpleValue>Name</simpleValue></name>
    <value><xs:restriction base="xs:integer"><xs:minInclusive value="9007199254740993"/></xs:restriction></value>
  </attribute></requirements></specification>`;
function prohibition(entity: string, props = '') {
  return `<specification name="Prohibited" ifcVersion="IFC4"><applicability minOccurs="0" maxOccurs="0">
    <entity><name><simpleValue>${entity}</simpleValue></name></entity>${props}</applicability></specification>`;
}
async function validateText(rules: string, json = false) {
  const file = join(scratchDir, 'input.ids');
  writeFileSync(file, `<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
    <info><title>Probe</title></info><specifications>${rules}</specifications></ids>`);
  const chunks = capturedStdout();
  const previous = process.exitCode;
  try {
    await idsCommand([PASS_IFC, file, ...(json ? ['--json'] : [])]);
    return { code: process.exitCode, text: chunks.join('') };
  } finally {
    process.exitCode = previous;
  }
}

describe('IDS evaluation gaps', () => {
  // #4259: this fixture has a GlobalId but no Name, so check the populated attribute.
  const refused = `<specification name="Refused pattern" ifcVersion="IFC4">
    <applicability><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
    <requirements><attribute><name><simpleValue>GlobalId</simpleValue></name>
      <value><xs:restriction base="xs:string"><xs:pattern value="(a+)+b"/></xs:restriction></value>
    </attribute></requirements></specification>`;

  it('exits 2 for a refused pattern and explains the incomplete check', async () => {
    const out = await validateText(refused);
    expect(out.code).toBe(2);
    expect(out.text).toContain('Result: NOT EVALUATED');
    expect(out.text).toContain('unsafe regex pattern rejected');
  });

  it('reports a refused pattern as a rule-wide gap in JSON', async () => {
    const out = await validateText(refused, true);
    expect(out.code).toBe(2);
    expect(JSON.parse(out.text)).toMatchObject({
      summary: { failedSpecifications: 1, notEvaluatedSpecifications: 1 },
      report: { specificationResults: [{ notEvaluated: [
        { expressId: null, reason: expect.stringContaining('unsafe regex pattern rejected') },
      ] }] },
    });
  });

  it('reports the reason and exits 2 when only verification failed', async () => {
    const out = await validateText(unresolved);
    expect(out.code).toBe(2);
    expect(out.text).toContain('0/1 passed, 1 not evaluated');
    expect(out.text).toContain('9007199254740993');
    expect(out.text).toContain('Result: NOT EVALUATED');
  });

  it('retains evidence in JSON and gives proven failures priority', async () => {
    const out = await validateText(unresolved + prohibition('IFCWALL'), true);
    expect(out.code).toBe(1);
    const json = JSON.parse(out.text);
    expect(json.summary).toMatchObject({ failedSpecifications: 2, notEvaluatedSpecifications: 1 });
    expect(json.report.specificationResults[0].notEvaluated[0].reason).toContain('9007199254740993');
  });

  it('warns on unknown names without changing an empty prohibition', async () => {
    const out = await validateText(prohibition('IFCWALLL') + prohibition('IFCWALL',
      '<property><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet><baseName><simpleValue>IsExternall</simpleValue></baseName></property>'));
    expect(out.code).toBe(0);
    expect(out.text).toMatch(/warning.*IFCWALLL/i);
    expect(out.text).toMatch(/warning.*IsExternall/i);
  });

  it('handles readable unread classes gently (0 unaffected, 2 affected, 1 definite fail beats 2) and exits 2 on unreadable files', async () => {
    const wallRule = `<specification name="Walls named" ifcVersion="IFC4">
      <applicability minOccurs="1" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
      <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
    </specification>`;
    const doorRule = `<specification name="Doors named" ifcVersion="IFC4">
      <applicability minOccurs="1" maxOccurs="unbounded"><entity><name><simpleValue>IFCDOOR</simpleValue></name></entity></applicability>
      <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
    </specification>`;
    const doorFailRule = `<specification name="Doors description" ifcVersion="IFC4">
      <applicability minOccurs="1" maxOccurs="unbounded"><entity><name><simpleValue>IFCDOOR</simpleValue></name></entity></applicability>
      <requirements><attribute cardinality="required"><name><simpleValue>Description</simpleValue></name></attribute></requirements>
    </specification>`;

    const runWithModel = async (ifcBody: string, rules: string, json = false) => {
      const modelFile = join(scratchDir, `unread-${Math.random().toString(36).slice(2)}.ifc`);
      const idsFile = join(scratchDir, `unread-${Math.random().toString(36).slice(2)}.ids`);
      writeFileSync(modelFile, ifcBody);
      writeFileSync(idsFile, `<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
        <info><title>Unread</title></info><specifications>${rules}</specifications></ids>`);
      const chunks = capturedStdout();
      const previous = process.exitCode;
      try {
        await idsCommand([modelFile, idsFile, ...(json ? ['--json'] : [])]);
        return { code: process.exitCode, text: chunks.join('') };
      } finally {
        process.exitCode = previous;
      }
    };

    const unreadDoorModel = `ISO-10303-21;\nHEADER;FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n`
      + `#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);\n`
      + `#10=IFCWALL('0Wall00000000000000001',$,'Wall A',$,$,$,$,$,$);\n`
      + `#20=IFCDOOR('0Door00000000000000001',$,'Door A',$,$,$,$,$,$);\n`
      + `#999999999999=IFCDOOR('0Door00000000000000002',$,'Oversized',$,$,$,$,$,$);\n`
      + `ENDSEC;\nEND-ISO-10303-21;\n`;

    const wallOnly = await runWithModel(unreadDoorModel, wallRule);
    expect(wallOnly.code).toBe(0);

    const doorOnly = await runWithModel(unreadDoorModel, doorRule, true);
    expect(doorOnly.code).toBe(2);
    expect(JSON.parse(doorOnly.text).summary.notEvaluatedSpecifications).toBe(1);

    const mixed = await runWithModel(unreadDoorModel, doorRule + doorFailRule, true);
    expect(mixed.code).toBe(1);

    const unreadableModel = unreadDoorModel.replace('#999999999999=IFCDOOR', '/*\0*/\n#99=IFCDOOR');
    const refused = await runWithModel(unreadableModel, wallRule, true);
    expect(refused.code).toBe(2);
    expect(JSON.parse(refused.text).error).toContain('NOT EVALUATED');
  });
});
