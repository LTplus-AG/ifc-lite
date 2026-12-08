/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remapGuid, rewriteStepLine, tileRealIfc } from './tile-real-ifc.mjs';

const MINIMAL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('mini.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('033Ij_6zrF1A$9VrCZJBVg',$,'Proj',$,$,$,$,$,$);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCAXIS2PLACEMENT3D(#2,$,$);
#4=IFCLOCALPLACEMENT($,#3);
#5=IFCSITE('1agYHi$sn9YRZHYv5blz1H',$,'Site #42',$,$,#4,$,$,.ELEMENT.,$,$,$,$,$);
#6=IFCRELAGGREGATES('2QuYkH5Hn1oOlgk0OYiOp8',$,$,$,#1,(#5));
#7=IFCWALL('30ZWCgJUDEBg2JHAwBEUZv',$,'Wall ''#99'' test',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

describe('tile-real-ifc', () => {
  it('remapGuid is deterministic, preserves tile 0, and emits valid 22-char IFC Base64 GUIDs', () => {
    const orig = '033Ij_6zrF1A$9VrCZJBVg';
    assert.equal(remapGuid(orig, 0), orig);
    const t1 = remapGuid(orig, 1);
    const t2 = remapGuid(orig, 2);
    assert.equal(t1.length, 22);
    assert.equal(t2.length, 22);
    assert.notEqual(t1, orig);
    assert.notEqual(t1, t2);
    assert.equal(remapGuid(orig, 1), t1);
    assert.match(t1, /^[0-3][0-9A-Za-z_$]{21}$/);
    assert.match(t2, /^[0-3][0-9A-Za-z_$]{21}$/);
  });

  it('rewriteStepLine shifts express references outside single-quoted strings and preserves quoted #refs', () => {
    const line = "#7=IFCWALL('30ZWCgJUDEBg2JHAwBEUZv',#4,'Wall ''#99'' #12',$,$,#3);";
    const out = rewriteStepLine(line, 1000, 1);
    assert.match(out, /^#1007=IFCWALL\('/);
    assert.ok(out.includes(',#1004,'), `expected shifted #1004 in: ${out}`);
    assert.ok(out.includes(",'Wall ''#99'' #12',"), `expected quoted #refs preserved in: ${out}`);
    assert.ok(out.includes(',#1003);'), `expected shifted #1003 in: ${out}`);
    assert.ok(!out.includes('30ZWCgJUDEBg2JHAwBEUZv'), 'tile >= 1 GlobalId must be remapped');
  });

  it('tileRealIfc tiles a model into a valid multi-site STEP file with shifted sites and unique GUIDs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tile-real-ifc-test-'));
    try {
      const input = join(dir, 'mini.ifc');
      const output = join(dir, 'mini-3x.ifc');
      writeFileSync(input, MINIMAL_IFC, 'latin1');
      const res = await tileRealIfc({ input, output, tiles: 3, spacingMm: 100_000, gridCols: 2 });
      const text = readFileSync(output, 'latin1');

      assert.equal(res.tiles, 3);
      assert.ok(text.includes('SYNTHETIC_TILED_MODEL'), 'synthetic marker present in FILE_DESCRIPTION');
      const projects = text.match(/^#\d+=IFCPROJECT\(/gm) ?? [];
      assert.equal(projects.length, 1, 'single IfcProject across all tiles');
      const sites = text.match(/^#\d+=IFCSITE\(/gm) ?? [];
      assert.equal(sites.length, 3, 'three IfcSite instances');
      const walls = text.match(/^#\d+=IFCWALL\(/gm) ?? [];
      assert.equal(walls.length, 3, 'three IfcWall instances');

      // Project aggregates all 3 sites
      const s = res.stride;
      assert.ok(text.includes(`(#5,#${5 + s},#${5 + 2 * s})`), 'project IfcRelAggregates references all 3 sites');
      // Site placement points shifted for tile 1 (col=1,row=0) and tile 2 (col=0,row=1)
      assert.ok(text.includes(`#${2 + s}=IFCCARTESIANPOINT((100000.0,0.0,0.));`), 'tile 1 site shifted along X');
      assert.ok(text.includes(`#${2 + 2 * s}=IFCCARTESIANPOINT((0.0,100000.0,0.));`), 'tile 2 site shifted along Y');
      // All wall GlobalIds are distinct
      const wallGuids = [...text.matchAll(/^#\d+=IFCWALL\('([^']+)'/gm)].map((m) => m[1]);
      assert.equal(new Set(wallGuids).size, 3, 'all tiled wall GUIDs must be unique');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
