/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFirstArgGuid, parseEntityHeader } from './tile-real-ifc-step.mjs';

const CLI_PATH = fileURLToPath(new URL('./tile-real-ifc.mjs', import.meta.url));
const IFC_GUID_RE = /^[0-3][0-9A-Za-z_$]{21}$/;

const SHARED_ORIGIN_IFC = `ISO-10303-21;
HEADER;
/* Example comment mentioning FILE_DESCRIPTION(('fake'),'2;1'); before real header record */
FILE_DESCRIPTION (
  ('ViewDefinition [CoordinationView]'),
  '2;1');
FILE_NAME('mini''s.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
/* comment before aggregates */
#6=IFCRELAGGREGATES('2QuYkH5Hn1oOlgk0OYiOp8',$,$,$,#1,(#5,#99));
#16=IFCRELAGGREGATES('3QuYkH5Hn1oOlgk0OYiOp9',$,$,$,#1,(#98));
/* multi-line
   comment before project */
#1=IFCPROJECT('033Ij_6zrF1A$9VrCZJBVg',$,
  'Proj',$,$,$,$,$,#20);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.lengthunit.,.milli.,.metre.);
#2=IFCCARTESIANPOINT((0.,0.,0.));#3=IFCAXIS2PLACEMENT3D(#2,$,$);
/* comment before root placement */
  #5000 = IFCLOCALPLACEMENT ($, #3); /* (root site) */
#5001=IFCLOCALPLACEMENT(/* site note */$,#3);
#5=IFCSITE('1agYHi$sn9YRZHYv5blz1H',$,'Site, #42',$,$,#5000,$,$,.ELEMENT.,$,$,$,$,$);
#8=IFCLOCALPLACEMENT(#5000,#3);
#9=IFCBUILDING('1000000000000000000001',$,'20260101_Wall_Type_001',$,$,#8,$,$,.ELEMENT.,$,$,$);
#10=IFCRELDECLARES('2000000000000000000002',$,'Decl',$,
  #1,(#9),'20260101_Wall_Type_001');
#11=IFCWALL('30ZWCgJUDEBg2JHAwBEUZv',$,'Wall ''#99'' /* keep #1 */ #12',/* don't break */$,$,#8,$,$,$);
#12=IFCWALL('0123456789abcdefghijkl''tail #1',$,'EscGuidGuard',$,$,#8,$,$,$);
#13=IFCMATERIAL('20260101_Wall_Type_001');
#14=IFCGRIDAXIS('20260101_Wall_Type_001',#2,.T.);
#15=IFCCOLOURRGB($,1.,1.,1.);
#17=IFCLIGHTSOURCEAMBIENT('0123456789abcdefghijkl',#15,$,$);
#19=IFCREFERENCE('0123456789abcdefghijkl',$,$,$,$);
#18=IFCRELAGGREGATES('3QuYkH5Hn1oOlgk0OYiOpA',$,$,$,#5,(#9));
#98=IFCSITE('2agYHi$sn9YRZHYv5blz1H',$,'Site2',$,$,#5001,$,$,.ELEMENT.,$,$,$,$,$);
/* comment before highest ID */
#5002=IFCBUILDING('3000000000000000000003',$,'Extra',$,$,#5001,$,$,.ELEMENT.,$,$,$);
#99=IFCBUILDING('3000000000000000000004',$,'Extra2',$,$,#5001,$,$,.ELEMENT.,$,$,$);
/* comment before ENDSEC */
ENDSEC;
END-ISO-10303-21;
`;

const SCIENTIFIC_UNIT_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION($,'2;1');
FILE_NAME('sci.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('033Ij_6zrF1A$9VrCZJBVg',$,'Proj',$,$,$,$,$,#10);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E-3),#2);
#4=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'CUSTOM_MM',#3);
#5=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#10=IFCUNITASSIGNMENT((#4));
#11=IFCCARTESIANPOINT((0.,0.,0.));
#12=IFCAXIS2PLACEMENT3D(#11,$,$);
#13=IFCLOCALPLACEMENT($,#12);
#14=IFCSITE('1agYHi$sn9YRZHYv5blz1H',$,'Site',$,$,#13,$,$,.ELEMENT.,$,$,$,$,$);
#15=IFCRELAGGREGATES('2QuYkH5Hn1oOlgk0OYiOp8',$,$,$,#1,(#14));
ENDSEC;
END-ISO-10303-21;
`;

/**
 * Parse complete STEP records from emitted output and assert:
 * - zero duplicate express IDs and zero dangling #refs
 * - exact DATA `ENDSEC;` count (1) followed by `END-ISO-10303-21;` with no trailing non-whitespace
 */
function parseAndValidateStepGraph(stepOutput) {
  const byId = new Map();
  const byType = new Map();
  let inData = false;
  let endsecCount = 0;
  let sawTrailer = false;
  let trailingNonWhitespace = false;
  let cur = '';
  const records = [];
  for (const line of stepOutput.split('\n')) {
    const trimmed = line.trim();
    if (sawTrailer) {
      if (trimmed.length > 0) trailingNonWhitespace = true;
      continue;
    }
    if (!inData) {
      // @source-text-assertion-ok parsing generated IFC output in tmpdir, not a source file
      if (trimmed === 'DATA;' || trimmed.endsWith('DATA;')) inData = true;
      continue;
    }
    if (trimmed === 'ENDSEC;') { endsecCount++; continue; }
    if (trimmed === 'END-ISO-10303-21;') {
      assert.equal(endsecCount, 1, 'END-ISO-10303-21; must appear after DATA ENDSEC;');
      sawTrailer = true;
      continue;
    }
    if (!trimmed) continue;
    assert.equal(endsecCount, 0, `unexpected content between DATA ENDSEC; and trailer: ${trimmed}`);
    cur = cur ? `${cur}\n${line}` : line;
    // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
    if (cur.trimEnd().endsWith(';') || /;\s*\/\*[\s\S]*\*\/\s*$/.test(cur)) {
      records.push(cur);
      cur = '';
    }
  }
  assert.equal(endsecCount, 1, 'exactly one DATA ENDSEC; must appear in tiled output');
  assert.equal(sawTrailer, true, 'generated IFC must end with END-ISO-10303-21; trailer');
  assert.equal(trailingNonWhitespace, false, 'no non-whitespace content may follow END-ISO-10303-21;');
  assert.equal(cur, '', 'no unclosed multi-line STEP fragment should remain');

  const refEdges = [];
  for (const recStr of records) {
    const m = /^\s*#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*)\)\s*;/.exec(recStr);
    assert.ok(m, `every DATA record must be a valid entity definition: ${recStr}`);
    const id = Number(m[1]);
    assert.equal(byId.has(id), false, `duplicate express ID #${id}`);
    const rec = { id, type: m[2], args: m[3], raw: recStr };
    byId.set(id, rec);
    const list = byType.get(rec.type) ?? [];
    list.push(rec);
    byType.set(rec.type, list);

    const stripped = m[3].replace(/'(?:''|[^'])*'|\/\*[\s\S]*?\*\//g, '');
    for (const rm of stripped.matchAll(/#(\d+)/g)) refEdges.push([id, Number(rm[1])]);
  }
  for (const [from, to] of refEdges) {
    assert.equal(byId.has(to), true, `dangling reference #${to} from #${from}`);
  }
  return { byId, byType };
}

function extractRequiredGuid(byId, id) {
  assert.equal(byId.has(id), true, `expected entity #${id} to exist in tiled output`);
  // @source-text-assertion-ok parsing generated IFC output record in tmpdir
  const m = /^\s*'([^']+)'/.exec(byId.get(id).args);
  // @source-text-assertion-ok validating generated IFC GlobalId format from tmpdir output
  assert.ok(m && IFC_GUID_RE.test(m[1]), `entity #${id} must have a valid 22-char IFC GlobalId, got ${byId.get(id).args}`);
  return m[1];
}

describe('tile-real-ifc CLI', () => {
  it('handles comments, commented root placements, schema IfcRoot check, multi-statement lines, and full graph integrity', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tile-real-ifc-test-'));
    try {
      const input = join(dir, "mini'$'s.ifc");
      const output = join(dir, 'mini-3x.ifc');
      writeFileSync(input, SHARED_ORIGIN_IFC, 'latin1');

      assert.ok(existsSync(CLI_PATH), 'tile-real-ifc CLI script must exist');
      const run = spawnSync(process.execPath, [
        CLI_PATH, '--input', input, '--output', output, '--tiles', '3', '--spacing', '100000', '--cols', '2',
      ], { encoding: 'utf8' });
      assert.equal(run.status, 0, `CLI exited with status ${run.status}: ${run.stderr}`);
      const res = JSON.parse(run.stdout);
      const emitted = readFileSync(output, 'latin1');
      const { byId, byType } = parseAndValidateStepGraph(emitted);

      assert.equal(res.tiles, 3);
      assert.equal(res.info.maxId, 5002, 'comment before #5002 must not undercount maxId');
      assert.equal(res.info.rootPlacementCount, 2, 'both plain and inline-commented root placements must be counted');
      // Header comment with fake FILE_DESCRIPTION stays intact while real FILE_DESCRIPTION gets the marker.
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(emitted.includes("/* Example comment mentioning FILE_DESCRIPTION(('fake'),'2;1'); before real header record */"), true);
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(emitted.includes("'SYNTHETIC_TILED_MODEL [tiles=3, source=mini''$''s.ifc, spacing=100000]','ViewDefinition"), true);
      assert.equal(byType.get('IFCPROJECT')?.length, 1);
      assert.equal(byType.get('IFCSITE')?.length, 6);
      assert.equal(byType.get('IFCWALL')?.length, 6);

      const s = res.stride;
      const maxId = res.info.maxId;
      // Stride is maxId plus 1000 headroom, rounded up to whole millions: 5002 + 1000 -> 1,000,000.
      assert.equal(s, 1_000_000, 'stride must round (maxId + 1000) up to the next million');
      // BOTH project-level IFCRELAGGREGATES rows (#6 and #16) expand all RelatedObjects.
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(byId.get(6)?.args.endsWith(`#1,(#5,#${5 + s},#${5 + 2 * s},#99,#${99 + s},#${99 + 2 * s})`), true);
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(byId.get(16)?.args.endsWith(`#1,(#98,#${98 + s},#${98 + 2 * s})`), true);

      // Shared (0,0,0) point stays untouched; BOTH root placements (#5000 AND inline-commented #5001) attach to tile root.
      assert.equal(byId.get(2 + s)?.args, '(0.,0.,0.)');
      assert.equal(byId.get(3 + s)?.args, `#${2 + s},$,$`, 'second statement on same line (#3) shifts cleanly');
      assert.equal(byId.get(s + maxId + 1)?.args, '(100000.0,0.0,0.)');
      assert.equal(byId.get(2 * s + maxId + 1)?.args, '(0.0,100000.0,0.)');
      assert.equal(byId.get(5000 + s)?.args.trim(), `#${s + maxId + 3}, #${3 + s}`);
      assert.equal(byId.get(5001 + s)?.args.trim(), `#${s + maxId + 3},#${3 + s}`);
      assert.equal(byId.get(8 + s)?.args, `#${5000 + s},#${3 + s}`);

      // Continuation line #1 ref preserved AND continuation-line 22-char string not rehashed.
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(byId.get(10 + s)?.args.includes(`#1,(#${9 + s}),'20260101_Wall_Type_001'`), true);

      // First-arg escaped '' right after 22 chars on an IfcRoot stays verbatim AND #8 shifts.
      assert.equal(byId.get(12 + s)?.args, `'0123456789abcdefghijkl''tail #1',$,'EscGuidGuard',$,$,#${8 + s},$,$,$`);

      // Non-IfcRoot first-arg 22-char strings (incl. IFCREFERENCE with 5 args & '$' in arg 1) are NEVER hashed.
      assert.equal(byId.get(13 + s)?.args, "'20260101_Wall_Type_001'");
      assert.equal(byId.get(14 + s)?.args, `'20260101_Wall_Type_001',#${2 + s},.T.`);
      assert.equal(byId.get(17 + s)?.args, `'0123456789abcdefghijkl',#${15 + s},$,$`);
      assert.equal(byId.get(19 + s)?.args, "'0123456789abcdefghijkl',$,$,$,$");
      assert.equal(byId.has(18 + s), true);

      // Comment-like text inside string literal stays verbatim AND inline comment does not break #ref shifting.
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(byId.get(11 + s)?.args.includes("'Wall ''#99'' /* keep #1 */ #12'"), true);
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(byId.get(11 + s)?.args.includes(`,#${8 + s},`), true);

      // Every expected #5002 copy must exist with a valid 22-char IFC GlobalId, and all 3 must be distinct.
      const g5002 = [5002, 5002 + s, 5002 + 2 * s].map((id) => extractRequiredGuid(byId, id));
      assert.equal(new Set(g5002).size, 3, 'entity preceded by standalone comment must get 3 unique valid GlobalIds');

      // Second run produces byte-identical output.
      const output2 = join(dir, 'mini-3x-b.ifc');
      const run2 = spawnSync(process.execPath, [
        CLI_PATH, '--input', input, '--output', output2, '--tiles', '3', '--spacing', '100000', '--cols', '2',
      ], { encoding: 'utf8' });
      assert.equal(run2.status, 0);
      assert.equal(readFileSync(output2, 'latin1'), emitted);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves chained conversion units, non-ASCII basenames, single-line DATA;, GUID collisions, hard links, and atomic writes', async () => {
    assert.ok(existsSync(CLI_PATH), 'tile-real-ifc CLI script must exist');
    const dir = mkdtempSync(join(tmpdir(), 'tile-real-ifc-edge-'));
    try {
      // 1. Chained conversion units: YARD -> 3 * CUSTOM_FOOT -> 0.3048 * METRE => 200 m / 0.9144 m = 218.7227 yd.
      const yardIn = join(dir, 'yard.ifc');
      const yardOut = join(dir, 'yard-2x.ifc');
      const yardIfc = SCIENTIFIC_UNIT_IFC
        .replace(
          "#3=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E-3),#2);\n#4=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'CUSTOM_MM',#3);",
          "#3=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#2);\n"
            + "#4=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'CUSTOM_FOOT',#3);\n"
            + "#6=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(3.0),#4);\n"
            + "#7=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'YARD',#6);",
        )
        .replace('#10=IFCUNITASSIGNMENT((#4));', '#10=IFCUNITASSIGNMENT((#7));');
      writeFileSync(yardIn, yardIfc, 'latin1');
      const yardRun = spawnSync(process.execPath, [CLI_PATH, '--input', yardIn, '--output', yardOut, '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(yardRun.status, 0, yardRun.stderr);
      assert.equal(JSON.parse(yardRun.stdout).spacing, 218.7227, 'chained YARD->CUSTOM_FOOT->METRE conversion must resolve to 218.7227 yd');

      // 2. Non-ASCII basename (U+0127 'ħ', whose low byte is 0x27 apostrophe) + single-line `ENDSEC; DATA; #1=...;`
      //    + pre-existing source GlobalId colliding with tile 1's default remapped GlobalId for `gA`.
      const gA = '1000000000000000000001';
      const probeIn = join(dir, 'probe-guid.ifc');
      const probeOut = join(dir, 'probe-guid-2x.ifc');
      writeFileSync(probeIn, SCIENTIFIC_UNIT_IFC.replace('1agYHi$sn9YRZHYv5blz1H', gA), 'latin1');
      const probeRun = spawnSync(process.execPath, [CLI_PATH, '--input', probeIn, '--output', probeOut, '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(probeRun.status, 0, probeRun.stderr);
      const probeRes = JSON.parse(probeRun.stdout);
      const probeGraph = parseAndValidateStepGraph(readFileSync(probeOut, 'latin1'));
      const gB = extractRequiredGuid(probeGraph.byId, 14 + probeRes.stride);
      assert.notEqual(gA, gB);
      const unicodeIn = join(dir, '\u0127.ifc');
      const unicodeOut = join(dir, 'unicode-2x.ifc');
      const singleLineDataIfc = [
        'ISO-10303-21;',
        'HEADER;',
        "FILE_DESCRIPTION(('View'),'2;1');",
        "FILE_NAME('u.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
        "FILE_SCHEMA(('IFC4'));",
        `ENDSEC; DATA; #1=IFCPROJECT('033Ij_6zrF1A$9VrCZJBVg',$,'Proj',$,$,$,$,$,#10);`,
        '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
        '#10=IFCUNITASSIGNMENT((#2));',
        '#11=IFCCARTESIANPOINT((0.,0.,0.));',
        '#12=IFCAXIS2PLACEMENT3D(#11,$,$);',
        '#13=IFCLOCALPLACEMENT($,#12);',
        `#14=IFCSITE('${gA}',$,'SiteA',$,$,#13,$,$,.ELEMENT.,$,$,$,$,$);`,
        `#16=IFCSITE('${gB}',$,'SiteB',$,$,#13,$,$,.ELEMENT.,$,$,$,$,$);`,
        "#15=IFCRELAGGREGATES('2QuYkH5Hn1oOlgk0OYiOp8',$,$,$,#1,(#14,#16));",
        'ENDSEC;',
        'END-ISO-10303-21;',
        '',
      ].join('\n');
      writeFileSync(unicodeIn, singleLineDataIfc, 'latin1');
      const uniRun = spawnSync(process.execPath, [CLI_PATH, '--input', unicodeIn, '--output', unicodeOut, '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(uniRun.status, 0, uniRun.stderr);
      const uniRes = JSON.parse(uniRun.stdout);
      const uniText = readFileSync(unicodeOut, 'latin1');
      const uniGraph = parseAndValidateStepGraph(uniText);
      // @source-text-assertion-ok checking STEP escape encoding in generated tmpdir IFC header
      assert.equal(uniText.includes('source=\\X2\\0127\\X0\\.ifc'), true, 'non-ASCII basename must use STEP \\X2\\ escape');
      const siteGuids = [14, 16, 14 + uniRes.stride, 16 + uniRes.stride].map((id) => extractRequiredGuid(uniGraph.byId, id));
      assert.equal(new Set(siteGuids).size, 4, 'remapped GlobalId must never collide with an existing source GlobalId');

      // 3. Hard-linked --output path must be rejected without modifying the shared source file.
      const hardLinkOut = join(dir, 'hardlink-out.ifc');
      linkSync(yardIn, hardLinkOut);
      const hlRun = spawnSync(process.execPath, [CLI_PATH, '--input', yardIn, '--output', hardLinkOut, '--tiles', '2'], { encoding: 'utf8' });
      assert.notEqual(hlRun.status, 0, 'hard-linked output path must be rejected');
      assert.equal(readFileSync(yardIn, 'latin1'), yardIfc, 'hard-linked source must remain untouched');

      // 4. Truncated DATA record at EOF fails fast in pass 1 without touching --output.
      const existingOut = join(dir, 'existing.ifc');
      const sentinel = 'ISO-10303-21;\n/* existing valid fixture */\n';
      writeFileSync(existingOut, sentinel, 'latin1');
      const lastEndsec = SCIENTIFIC_UNIT_IFC.lastIndexOf('ENDSEC;');
      const truncIn = join(dir, 'truncated-atomic.ifc');
      writeFileSync(truncIn, `${SCIENTIFIC_UNIT_IFC.slice(0, lastEndsec)}#99=IFCWALL('abc`, 'latin1');
      const failRun = spawnSync(process.execPath, [CLI_PATH, '--input', truncIn, '--output', existingOut, '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(failRun.status, 1, 'truncated DATA record at EOF must exit 1');
      assert.match(failRun.stderr, /Truncated STEP record at EOF/);
      assert.equal(readFileSync(existingOut, 'latin1'), sentinel, 'existing output fixture must be preserved on pass-1 error');

      // 5. A GlobalId cap that cannot hold every tile is refused after pass 1, before any output is opened:
      //    3 source IfcRoot GUIDs x 4 tiles need more than 8 slots at 70% load.
      const { tileRealIfc } = await import('./tile-real-ifc.mjs');
      await assert.rejects(
        () => tileRealIfc({ input: yardIn, output: existingOut, tiles: 4, maxGuidSlots: 8 }),
        /GlobalId table needs \d+ slots for \d+ root records x 4 tiles \(cap 8\); raise --max-guid-slots/,
      );
      assert.equal(readFileSync(existingOut, 'latin1'), sentinel, 'existing output fixture must be preserved when the GlobalId cap is refused');
      assert.equal(readdirSync(dir).some((name) => name.includes('.tmp.')), false, 'no temp sibling is created before the cap check');
      // Without a cap, the table is sized to the run.
      const autoOut = join(dir, 'auto-guid.ifc');
      const auto = await tileRealIfc({ input: yardIn, output: autoOut, tiles: 4 });
      assert.equal(auto.tiles, 4, 'an uncapped run writes every tile');
      assert.ok(auto.totalLines > 0);

      // 6. Atomic rename failure: writing to an existing non-empty directory finishes writing `tmpOutput`
      //    and fails on `renameSync`, preserving the directory contents and removing the sibling `.tmp.` file.
      const existingDir = join(dir, 'existing-out-dir');
      mkdirSync(existingDir);
      writeFileSync(join(existingDir, 'keep.txt'), 'preserve-me', 'utf8');
      const renameFail = spawnSync(process.execPath, [CLI_PATH, '--input', yardIn, '--output', existingDir, '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(renameFail.status, 1, 'renaming tiled output over an existing directory must fail');
      assert.match(renameFail.stderr, /EISDIR|EPERM|EACCES|ENOTEMPTY|rename/i);
      assert.equal(readFileSync(join(existingDir, 'keep.txt'), 'utf8'), 'preserve-me', 'target directory must remain intact');
      assert.equal(readdirSync(dir).some((name) => name.includes('.tmp.')), false, 'temp sibling must be removed on rename error');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses STEP scientific notation units, FILE_DESCRIPTION($), fractional spacing, and rejects unsafe flags/paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tile-real-ifc-units-'));
    try {
      const input = join(dir, 'sci.ifc');
      const output = join(dir, 'sci-2x.ifc');
      writeFileSync(input, SCIENTIFIC_UNIT_IFC, 'latin1');
      assert.ok(existsSync(CLI_PATH), 'tile-real-ifc CLI script must exist');

      const run = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', output, '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(run.status, 0, `scientific-unit IFC tiling exited with status ${run.status}: ${run.stderr}`);
      const res = JSON.parse(run.stdout);
      assert.equal(res.spacing, 200000, 'IFCLENGTHMEASURE(1.E-3) * METRE = 0.001 m -> 200,000 units for 200 m');
      const emitted = readFileSync(output, 'latin1');
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(emitted.includes("FILE_DESCRIPTION(('SYNTHETIC_TILED_MODEL"), true, 'FILE_DESCRIPTION($) rewritten with synthetic list');

      // Fractional and very small positive spacings (--spacing 0.04 and --spacing 0.0000001) are never rounded away to 0.0.
      const fracOut = join(dir, 'sci-frac.ifc');
      const fracRun = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', fracOut, '--tiles', '2', '--spacing', '0.04'], { encoding: 'utf8' });
      assert.equal(fracRun.status, 0);
      const fracRes = JSON.parse(fracRun.stdout);
      const { byId } = parseAndValidateStepGraph(readFileSync(fracOut, 'latin1'));
      assert.equal(byId.get(fracRes.stride + fracRes.info.maxId + 1)?.args, '(0.04,0.0,0.)');

      const tinyOut = join(dir, 'sci-tiny.ifc');
      const tinyRun = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', tinyOut, '--tiles', '2', '--spacing', '0.0000001'], { encoding: 'utf8' });
      assert.equal(tinyRun.status, 0);
      const tinyRes = JSON.parse(tinyRun.stdout);
      const tinyGraph = parseAndValidateStepGraph(readFileSync(tinyOut, 'latin1'));
      assert.equal(tinyGraph.byId.get(tinyRes.stride + tinyRes.info.maxId + 1)?.args, '(1.000000E-7,0.0,0.)');

      // .MICRO. SI prefix scales default spacing to 200,000,000 units; unrecognised SI prefix fails fast without --spacing.
      const microIn = join(dir, 'micro.ifc');
      const microOut = join(dir, 'micro-2x.ifc');
      writeFileSync(microIn, SCIENTIFIC_UNIT_IFC.replace('#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MICRO.,.METRE.);').replace('#10=IFCUNITASSIGNMENT((#4));', '#10=IFCUNITASSIGNMENT((#2));'), 'latin1');
      const microRun = spawnSync(process.execPath, [CLI_PATH, '--input', microIn, '--output', microOut, '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(microRun.status, 0, microRun.stderr);
      assert.equal(JSON.parse(microRun.stdout).spacing, 200_000_000);

      // Stride headroom: maxId 999,500 + 1000 crosses a million, so the stride is 2,000,000 (no headroom would give 1,000,000).
      const nearMillionIn = join(dir, 'near-million.ifc');
      writeFileSync(nearMillionIn, SCIENTIFIC_UNIT_IFC.replace('#10=IFCUNITASSIGNMENT((#4));', '#10=IFCUNITASSIGNMENT((#4));\n#999500=IFCCARTESIANPOINT((0.,0.,0.));'), 'latin1');
      const nearMillionRun = spawnSync(process.execPath, [CLI_PATH, '--input', nearMillionIn, '--output', join(dir, 'near-million-2x.ifc'), '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(nearMillionRun.status, 0, nearMillionRun.stderr);
      assert.deepEqual([JSON.parse(nearMillionRun.stdout).info.maxId, JSON.parse(nearMillionRun.stdout).stride], [999_500, 2_000_000]);

      const unknownPrefixIn = join(dir, 'unknown-prefix.ifc');
      writeFileSync(unknownPrefixIn, SCIENTIFIC_UNIT_IFC.replace('#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#2=IFCSIUNIT(*,.LENGTHUNIT.,.BOGUS.,.METRE.);').replace('#10=IFCUNITASSIGNMENT((#4));', '#10=IFCUNITASSIGNMENT((#2));'), 'latin1');
      const badPrefixRun = spawnSync(process.execPath, [CLI_PATH, '--input', unknownPrefixIn, '--output', join(dir, 'bad-prefix-2x.ifc'), '--tiles', '2'], { encoding: 'utf8' });
      assert.notEqual(badPrefixRun.status, 0, 'unknown IfcSIPrefix must fail fast when no explicit --spacing is given');
      const explicitSpacingRun = spawnSync(process.execPath, [CLI_PATH, '--input', unknownPrefixIn, '--output', join(dir, 'explicit-prefix-2x.ifc'), '--tiles', '2', '--spacing', '100'], { encoding: 'utf8' });
      assert.equal(explicitSpacingRun.status, 0, 'explicit --spacing must skip unit collection and succeed');

      // Refuses --input === --output without truncating input.
      const same = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', input, '--tiles', '2'], { encoding: 'utf8' });
      assert.notEqual(same.status, 0);
      assert.equal(readFileSync(input, 'latin1'), SCIENTIFIC_UNIT_IFC);

      // Non-existent output directory must fail non-zero.
      const badOut = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', join(dir, 'no-such-dir', 'out.ifc'), '--tiles', '2'], { encoding: 'utf8' });
      assert.notEqual(badOut.status, 0);

      for (const extra of [['--spacing', ''], ['--spacing', '0'], ['--cols', '0'], ['--tiles', '0']]) {
        const bad = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', output, '--tiles', '2', ...extra], { encoding: 'utf8' });
        assert.notEqual(bad.status, 0, `flag ${extra.join(' ')} must fail fast`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bijective 128-bit GlobalIds round-trip losslessly, avoid collisions, and manifest sample offsets match exact file bytes', async () => {
    // Manifest sample offsets must point directly to `#<expressId>=` in the emitted file.
    const dir = mkdtempSync(join(tmpdir(), 'tile-real-ifc-manifest-'));
    try {
      const input = join(dir, 'mini.ifc');
      const output = join(dir, 'mini-4x.ifc');
      const manifest = join(dir, 'mini-4x.manifest.json');
      writeFileSync(input, SHARED_ORIGIN_IFC, 'latin1');
      const run = spawnSync(process.execPath, [
        CLI_PATH, '--input', input, '--output', output, '--tiles', '4', '--tight-stride', '--manifest', manifest,
      ], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      const m = JSON.parse(readFileSync(manifest, 'utf8'));
      const raw = readFileSync(output);
      assert.equal(m.bytes, raw.length);
      assert.equal(m.stride, 6000);
      assert.ok(m.samples.length >= 2);
      for (const s of m.samples) {
        const line = raw.toString('latin1', s.byteOffset, Math.min(raw.length, s.byteOffset + 512)).split('\n')[0];
        const hdr = parseEntityHeader(line);
        assert.equal(hdr?.id, s.expressId, `offset ${s.byteOffset} expected #${s.expressId}=, got ${line}`);
        if (s.guid) assert.equal(extractFirstArgGuid(line, hdr.openIdx), s.guid);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const { BijectiveGuidAllocator, bijectiveGuidWords, encodeGuidWords } = await import('./tile-real-ifc-bijective.mjs');
    const { GuidTable, parseGuidWords } = await import('./tile-real-ifc-schema.mjs');
    const w = new Uint32Array(4);
    const back = new Uint32Array(4);
    const seen = new Set();
    for (let tile = 1; tile <= 5; tile++) {
      for (let seq = 0; seq < 1000; seq++) {
        bijectiveGuidWords(tile, seq, 0, w);
        const s = encodeGuidWords(w[0], w[1], w[2], w[3]);
        assert.match(s, IFC_GUID_RE);
        assert.equal(parseGuidWords(s, back), true);
        assert.deepEqual([...back], [...w]);
        assert.equal(seen.has(s), false);
        seen.add(s);
      }
    }
    // Source-GUID collision advances attempt cleanly.
    bijectiveGuidWords(1, 0, 0, w);
    const reserved = new GuidTable(16, 16);
    reserved.add(encodeGuidWords(w[0], w[1], w[2], w[3]));
    const alloc = new BijectiveGuidAllocator(reserved);
    const g0 = alloc.allocate(1, 0);
    assert.notEqual(g0, encodeGuidWords(w[0], w[1], w[2], w[3]));

    // Streaming fallback (>512 MiB input path) must also use BijectiveGuidAllocator without growing guidTable.
    const { emitTiledStreamingFallback } = await import('./tile-real-ifc-emit.mjs');
    const { getIfcRootTypes } = await import('./tile-real-ifc-schema.mjs');
    const { readHeaderSection } = await import('./tile-real-ifc-step.mjs');
    const fbDir = mkdtempSync(join(tmpdir(), 'tile-real-ifc-fallback-'));
    try {
      const fbIn = join(fbDir, 'mini.ifc');
      const fbOut = join(fbDir, 'mini-fb-3x.ifc');
      writeFileSync(fbIn, SCIENTIFIC_UNIT_IFC, 'latin1');
      const headerText = await readHeaderSection(fbIn);
      const rootTypes = getIfcRootTypes(['IFC4']);
      const guidTable = new GuidTable(16, 64);
      guidTable.add('033Ij_6zrF1A$9VrCZJBVg');
      guidTable.add('1agYHi$sn9YRZHYv5blz1H');
      guidTable.add('2QuYkH5Hn1oOlgk0OYiOp8');
      const sourceGuidCount = guidTable.count;
      const probeMetaById = new Map([[14, { type: 'IFCSITE', propSetCount: 0 }]]);
      const progressCalls = [];
      const fbEmitted = await emitTiledStreamingFallback({
        input: fbIn, tmpOutput: fbOut, headerText, tiles: 3, gridCols: 2, tileSpacing: 200,
        info: { maxId: 15, stride: 1000, projectId: 1, projectAggIds: new Set([15]), guidTable, rootPlacementCount: 1, probeMetaById },
        rootEntityTypes: rootTypes, useBijectiveGuids: true, formatStepReal: (v) => `${v}.0`,
        onProgress: (p) => progressCalls.push(p),
      });
      assert.equal(guidTable.count, sourceGuidCount, 'streaming fallback must not mutate source guidTable when useBijectiveGuids is enabled');
      assert.ok(progressCalls.length > 0 && progressCalls.at(-1).tile === 3, 'streaming fallback must report progress');
      const fbRaw = readFileSync(fbOut);
      const fbGraph = parseAndValidateStepGraph(fbRaw.toString('latin1'));
      const fbSiteGuids = [14, 1014, 2014].map((id) => extractRequiredGuid(fbGraph.byId, id));
      assert.equal(new Set(fbSiteGuids).size, 3, 'streaming fallback bijective GUIDs must be unique across tiles');
      assert.ok(fbEmitted.samples.length >= 2, 'streaming fallback must capture tile 0 and last-tile manifest samples');
      for (const s of fbEmitted.samples) {
        const line = fbRaw.toString('latin1', s.byteOffset, Math.min(fbRaw.length, s.byteOffset + 256)).split('\n')[0];
        const hdr = parseEntityHeader(line);
        assert.equal(hdr?.id, s.expressId, `fallback sample offset ${s.byteOffset} must point to #${s.expressId}=`);
        const parsedGuid = extractFirstArgGuid(line, hdr.openIdx);
        assert.ok(parsedGuid && parsedGuid.length === 22, 'every fallback site sample must have a non-null 22-char GlobalId');
        assert.equal(s.guid, parsedGuid, 'manifest sample guid must equal the emitted site GlobalId');
      }

      // Reject conflicting --tiles + --target-gb, reject manifest aliasing input/output, and enforce --target-gb floor even with large comments/headers.
      const { tileRealIfc } = await import('./tile-real-ifc.mjs');
      await assert.rejects(() => tileRealIfc({ input: fbIn, output: join(fbDir, 'both.ifc'), tiles: 1, targetGb: 0.001 }), /either tiles or targetGb/);
      await assert.rejects(() => tileRealIfc({ input: fbIn, output: join(fbDir, 'alias.ifc'), tiles: 1, manifestPath: join(fbDir, 'alias.ifc') }), /manifest/);
      await assert.rejects(() => tileRealIfc({ input: fbIn, output: join(fbDir, 'alias2.ifc'), tiles: 1, manifestPath: fbIn }), /manifest/);
      const paddedIn = join(fbDir, 'padded.ifc');
      const paddedOut = join(fbDir, 'padded-out.ifc');
      const bigHeaderAndComment = SCIENTIFIC_UNIT_IFC
        .replace('HEADER;\n', `HEADER;\n/* ${'H'.repeat(8192)} */\n`)
        .replace('DATA;\n', `DATA;\n/* ${'C'.repeat(32_768)} */\n`);
      writeFileSync(paddedIn, bigHeaderAndComment, 'latin1');
      const targetBytes = 32_768;
      const paddedRes = await tileRealIfc({ input: paddedIn, output: paddedOut, targetGb: targetBytes / 1024 ** 3 });
      assert.ok(paddedRes.bytes >= targetBytes, `targetGb output (${paddedRes.bytes} B) must meet requested floor (${targetBytes} B) even with comment/header stripping`);
      assert.ok(paddedRes.tiles > 1, 'comment/header-padded input must expand to multiple tiles to hit target floor');

      // selectProbeMetaById must retain a >4.5 GiB sample even when 3+ early walls precede it.
      const { selectProbeMetaById } = await import('./tile-real-ifc-emit.mjs');
      const selected = selectProbeMetaById([
        { id: 1, type: 'IFCWALL', approxOffset: 100 },
        { id: 2, type: 'IFCWALL', approxOffset: 200 },
        { id: 3, type: 'IFCWALL', approxOffset: 300 },
        { id: 4, type: 'IFCWALL', approxOffset: 5 * 1024 ** 3 },
      ], new Map([[1, 1], [2, 1], [3, 1], [4, 1]]));
      assert.ok(selected.has(1) && selected.has(4), 'must keep both early and >4.5 GiB late hydrated samples');
      // An early hydrated product must never drop unhydrated >4.5 GiB candidates, while a hydrated >4.5 GiB sibling is preferred.
      const mixedSelected = selectProbeMetaById([
        { id: 1, type: 'IFCWALL', approxOffset: 100 },
        { id: 4, type: 'IFCWALL', approxOffset: 5 * 1024 ** 3 },
      ], new Map([[1, 2]]));
      assert.ok(mixedSelected.has(1) && mixedSelected.has(4), 'early hydrated product must not drop unhydrated >4.5 GiB candidate');
      const preferLate = selectProbeMetaById([
        { id: 1, type: 'IFCWALL', approxOffset: 100 },
        { id: 4, type: 'IFCWALL', approxOffset: 5 * 1024 ** 3 },
        { id: 5, type: 'IFCWALL', approxOffset: 5.5 * 1024 ** 3 },
      ], new Map([[1, 2], [5, 1]]));
      assert.ok(preferLate.has(1) && preferLate.has(5) && !preferLate.has(4), 'within >4.5 GiB milestone, hydrated product is preferred');
      const keepEof = selectProbeMetaById([
        { id: 1, type: 'IFCWALL', approxOffset: 100 },
        { id: 55, type: 'IFCWALL', approxOffset: 55 * 1024 ** 3 },
        { id: 105, type: 'IFCWALL', approxOffset: 105 * 1024 ** 3 },
      ], new Map([[1, 2], [55, 2]]));
      assert.ok(keepEof.has(1) && keepEof.has(55) && keepEof.has(105), 'unhydrated EOF tail must stay alongside earlier hydrated >50 GiB sample');
      const unhydratedTile0 = selectProbeMetaById([
        { id: 1, type: 'IFCWALL', approxOffset: 100 },
        { id: 2, type: 'IFCWALL', approxOffset: 2 * 1024 ** 3 },
      ], new Map([[2, 2]]));
      assert.ok(unhydratedTile0.has(1) && unhydratedTile0.has(2), 'unhydrated tile-0 product must stay alongside hydrated >1 GiB product');

      // Retry under explicit maxGuidSlots must restore source-only GUID reservations so discarded attempt GUIDs do not inflate slot demand.
      const retryIn = join(fbDir, 'retry-guid-cap.ifc');
      const retryOut = join(fbDir, 'retry-guid-cap-out.ifc');
      const extraWalls = Array.from({ length: 90 }, (_, i) => {
        const id = 100 + i;
        const suffix = String(i).padStart(4, '0');
        return `#${id}=IFCWALL('100000000000000000${suffix}',$,'W${i}',$,$,#13,$,$,$);`;
      }).join('\n');
      const retrySrc = SCIENTIFIC_UNIT_IFC
        .replace('#15=IFCRELAGGREGATES(', `${extraWalls}\n#15=IFCRELAGGREGATES(${' '.repeat(26_000)}`)
        .replace('ENDSEC;\nEND-ISO-10303-21;', 'ENDSEC;\nEND-ISO-10303-21;');
      writeFileSync(retryIn, retrySrc, 'latin1');
      const retryTargetBytes = 42_000;
      const retryRes = await tileRealIfc({
        input: retryIn, output: retryOut, targetGb: retryTargetBytes / 1024 ** 3, maxGuidSlots: 1024,
      });
      assert.ok(retryRes.bytes >= retryTargetBytes, 'retry under maxGuidSlots=1024 must succeed after restoring source-only reservations');
      assert.ok(retryRes.tiles >= 6, `retry must expand past initial 2-tile estimate (got ${retryRes.tiles})`);
    } finally {
      rmSync(fbDir, { recursive: true, force: true });
    }
  });
});
