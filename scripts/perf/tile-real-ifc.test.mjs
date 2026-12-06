/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI_PATH = fileURLToPath(new URL('./tile-real-ifc.mjs', import.meta.url));

const SHARED_ORIGIN_IFC = `ISO-10303-21;
HEADER;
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
#5001=IFCLOCALPLACEMENT($,#3);
#5=IFCSITE('1agYHi$sn9YRZHYv5blz1H',$,'Site, #42',$,$,#5000,$,$,.ELEMENT.,$,$,$,$,$);
#8=IFCLOCALPLACEMENT(#5000,#3);
#9=IFCBUILDING('1000000000000000000001',$,'20260101_Wall_Type_001',$,$,#8,$,$,.ELEMENT.,$,$,$);
#10=IFCRELDECLARES('2000000000000000000002',$,'Decl',$,
  #1,(#9),'20260101_Wall_Type_001');
#11=IFCWALL('30ZWCgJUDEBg2JHAwBEUZv',$,'Wall ''#99'' #12',/* don't break */$,$,#8,$,$,$);
#12=IFCWALL('0123456789abcdefghijkl''tail #1',$,'EscGuidGuard',$,$,#8,$,$,$);
#13=IFCMATERIAL('20260101_Wall_Type_001');
#14=IFCGRIDAXIS('20260101_Wall_Type_001',#2,.T.);
#15=IFCCOLOURRGB($,1.,1.,1.);
#17=IFCLIGHTSOURCEAMBIENT('0123456789abcdefghijkl',#15,$,$);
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

/** Parse complete STEP records from emitted output and check zero duplicate IDs, zero dangling #refs, and exact ENDSEC count. */
function parseAndValidateStepGraph(stepOutput) {
  const byId = new Map();
  const byType = new Map();
  let inData = false;
  let endsecCount = 0;
  let cur = '';
  const records = [];
  for (const line of stepOutput.split('\n')) {
    if (line.trim() === 'DATA;') { inData = true; continue; }
    if (!inData) continue;
    if (line.trim() === 'ENDSEC;') { endsecCount++; continue; }
    if (line.trim() === 'END-ISO-10303-21;') break;
    if (!line.trim()) continue;
    cur = cur ? `${cur}\n${line}` : line;
    // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
    if (cur.trimEnd().endsWith(';') || /;\s*\/\*[\s\S]*\*\/\s*$/.test(cur)) {
      records.push(cur);
      cur = '';
    }
  }
  assert.equal(endsecCount, 1, 'exactly one DATA ENDSEC; must appear in tiled output');
  assert.equal(cur, '', 'no unclosed multi-line STEP fragment should remain');

  const refEdges = [];
  for (const recStr of records) {
    const m = /^\s*#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*)\);/.exec(recStr);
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

describe('tile-real-ifc CLI', () => {
  it('handles standalone comments, multi-statement lines, multi-aggregate rows, root placements, escaped first-arg quotes, and full graph integrity', () => {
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
      // Spaced multi-line FILE_DESCRIPTION receives synthetic marker without regex `$'` corruption.
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(emitted.includes("'SYNTHETIC_TILED_MODEL [tiles=3, source=mini''$''s.ifc, spacing=100000]','ViewDefinition"), true);
      assert.equal(byType.get('IFCPROJECT')?.length, 1);
      assert.equal(byType.get('IFCSITE')?.length, 6);
      assert.equal(byType.get('IFCWALL')?.length, 6);

      const s = res.stride;
      const maxId = res.info.maxId;
      // BOTH project-level IFCRELAGGREGATES rows (#6 and #16) expand all RelatedObjects.
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(byId.get(6)?.args.endsWith(`#1,(#5,#${5 + s},#${5 + 2 * s},#99,#${99 + s},#${99 + 2 * s})`), true);
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(byId.get(16)?.args.endsWith(`#1,(#98,#${98 + s},#${98 + 2 * s})`), true);

      // Shared (0,0,0) point stays untouched; BOTH root placements (#5000 after comment + #5001) attach to tile root.
      assert.equal(byId.get(2 + s)?.args, '(0.,0.,0.)');
      assert.equal(byId.get(3 + s)?.args, `#${2 + s},$,$`, 'second statement on same line (#3) shifts cleanly');
      assert.equal(byId.get(s + maxId + 1)?.args, '(100000.0,0.0,0.)');
      assert.equal(byId.get(2 * s + maxId + 1)?.args, '(0.0,100000.0,0.)');
      assert.equal(byId.get(5000 + s)?.args, `#${s + maxId + 3}, #${3 + s}`);
      assert.equal(byId.get(5001 + s)?.args, `#${s + maxId + 3},#${3 + s}`);
      assert.equal(byId.get(8 + s)?.args, `#${5000 + s},#${3 + s}`);

      // Continuation line #1 ref preserved AND continuation-line 22-char string not rehashed.
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(byId.get(10 + s)?.args.includes(`#1,(#${9 + s}),'20260101_Wall_Type_001'`), true);

      // First-arg escaped '' right after 22 chars on an IfcRoot (IFCWALL, mayHaveGuid === true) stays verbatim AND #8 shifts.
      assert.equal(byId.get(12 + s)?.args, `'0123456789abcdefghijkl''tail #1',$,'EscGuidGuard',$,$,#${8 + s},$,$,$`);

      // Non-IfcRoot first-arg 22-char strings (IFCMATERIAL, IFCGRIDAXIS, IFCLIGHTSOURCEAMBIENT) are NOT hashed into GUIDs.
      assert.equal(byId.get(13 + s)?.args, "'20260101_Wall_Type_001'");
      assert.equal(byId.get(14 + s)?.args, `'20260101_Wall_Type_001',#${2 + s},.T.`);
      assert.equal(byId.get(17 + s)?.args, `'0123456789abcdefghijkl',#${15 + s},$,$`);
      // Non-project IFCRELAGGREGATES (#18) stays tile-local and is NOT merged into tile 0.
      assert.equal(byId.has(18 + s), true);

      // Inline comment with apostrophe does not corrupt subsequent #ref shifting.
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      assert.equal(byId.get(11 + s)?.args.includes(`,#${8 + s},`), true);

      // Distinct valid GlobalIds for #11 across all 3 tiles AND #5002 (preceded by comment) across all 3 tiles.
      // @source-text-assertion-ok the read file is the CLI's generated IFC output in tmpdir, not a source file
      const g5002 = [5002, 5002 + s, 5002 + 2 * s].map((id) => /^'([^']+)'/.exec(byId.get(id)?.args ?? '')?.[1] ?? '');
      assert.equal(new Set(g5002).size, 3, 'entity preceded by standalone comment must still get unique GlobalIds');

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

  it('parses STEP scientific notation units, FILE_DESCRIPTION($), fractional spacing, and rejects unsafe flags/paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tile-real-ifc-units-'));
    try {
      const input = join(dir, 'sci.ifc');
      const output = join(dir, 'sci-2x.ifc');
      writeFileSync(input, SCIENTIFIC_UNIT_IFC, 'latin1');
      assert.ok(existsSync(CLI_PATH), 'tile-real-ifc CLI script must exist');

      const run = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', output, '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(run.status, 0, `scientific-unit IFC tiling exited with status ${run.status}`);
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

      // .MICRO. SI prefix scales default spacing to 200,000,000 units instead of falling back to metres,
      // while an unrecognised SI prefix fails fast unless explicit --spacing is supplied.
      const microIn = join(dir, 'micro.ifc');
      const microOut = join(dir, 'micro-2x.ifc');
      writeFileSync(microIn, SCIENTIFIC_UNIT_IFC.replace('#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MICRO.,.METRE.);').replace('#10=IFCUNITASSIGNMENT((#4));', '#10=IFCUNITASSIGNMENT((#2));'), 'latin1');
      const microRun = spawnSync(process.execPath, [CLI_PATH, '--input', microIn, '--output', microOut, '--tiles', '2'], { encoding: 'utf8' });
      assert.equal(microRun.status, 0, microRun.stderr);
      assert.equal(JSON.parse(microRun.stdout).spacing, 200_000_000);

      const unknownPrefixIn = join(dir, 'unknown-prefix.ifc');
      writeFileSync(unknownPrefixIn, SCIENTIFIC_UNIT_IFC.replace('#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#2=IFCSIUNIT(*,.LENGTHUNIT.,.BOGUS.,.METRE.);').replace('#10=IFCUNITASSIGNMENT((#4));', '#10=IFCUNITASSIGNMENT((#2));'), 'latin1');
      const badPrefixRun = spawnSync(process.execPath, [CLI_PATH, '--input', unknownPrefixIn, '--output', join(dir, 'bad-prefix-2x.ifc'), '--tiles', '2'], { encoding: 'utf8' });
      assert.notEqual(badPrefixRun.status, 0, 'unknown IfcSIPrefix must fail fast when no explicit --spacing is given');

      // Refuses --input === --output without truncating input.
      const same = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', input, '--tiles', '2'], { encoding: 'utf8' });
      assert.notEqual(same.status, 0);
      assert.equal(readFileSync(input, 'latin1'), SCIENTIFIC_UNIT_IFC);

      // Non-existent output directory must fail non-zero.
      const badOut = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', join(dir, 'no-such-dir', 'out.ifc'), '--tiles', '2'], { encoding: 'utf8' });
      assert.notEqual(badOut.status, 0);

      // Truncated DATA record at EOF without ENDSEC; must fail non-zero rather than writing invalid IFC.
      const truncIn = join(dir, 'truncated.ifc');
      writeFileSync(truncIn, `${SCIENTIFIC_UNIT_IFC.replace(/ENDSEC;[\s\S]*$/, '')}#99=IFCWALL('abc`, 'latin1');
      const truncRun = spawnSync(process.execPath, [CLI_PATH, '--input', truncIn, '--output', join(dir, 'trunc-2x.ifc'), '--tiles', '2'], { encoding: 'utf8' });
      assert.notEqual(truncRun.status, 0, 'truncated DATA record at EOF must fail fast');

      for (const extra of [['--spacing', ''], ['--spacing', '0'], ['--cols', '0'], ['--tiles', '0']]) {
        const bad = spawnSync(process.execPath, [CLI_PATH, '--input', input, '--output', output, '--tiles', '2', ...extra], { encoding: 'utf8' });
        assert.notEqual(bad.status, 0, `flag ${extra.join(' ')} must fail fast`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
