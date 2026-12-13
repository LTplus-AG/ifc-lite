/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real WASM-boundary contract tests for `sparseInstallFiltered`,
 * `meshUnboundedTileSparse`, and `sparseEndTile` (#13165 PR 2b).
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const wasmPath = join(packageDir, 'pkg', 'ifc-lite_bg.wasm');
const wasmJsPath = join(packageDir, 'pkg', 'ifc-lite.js');

const SAMPLE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('styled.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.0,0.3);
#11=IFCEXTRUDEDAREASOLID(#10,#4,#2,3.0);
#12=IFCCOLOURRGB($,0.9,0.1,0.1);
#13=IFCSURFACESTYLERENDERING(#12,0.,$,$,$,$,$,$,.NOTDEFINED.);
#14=IFCSURFACESTYLE('RedPaint',.BOTH.,(#13));
#15=IFCSTYLEDITEM(#11,(#14),$);
#16=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));
#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));
#18=IFCWALL('0123456789abcdefghijkl',$,'StyledWall',$,$,#5,#17,$);
#40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.5,0.5);
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.0);
#46=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#41));
#47=IFCREPRESENTATIONMAP(#4,#46);
#48=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);
#49=IFCMAPPEDITEM(#47,#48);
#50=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#49));
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));
#52=IFCFURNISHINGELEMENT('3123456789abcdefghijkl',$,'Chair',$,$,#5,#51,$);
ENDSEC;
END-ISO-10303-21;
`;

describe('@ifc-lite/wasm meshUnboundedTileSparse', () => {
  it('installs filtered records, resolves authored styles, and instances single-occurrence RepresentationMaps', async (t) => {
    if (!existsSync(wasmPath) || !existsSync(wasmJsPath)) {
      t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
      return;
    }
    const mod = await import(pathToFileURL(wasmJsPath).href);
    mod.initSync({ module: readFileSync(wasmPath) });
    const api = new mod.IfcAPI();
    try {
      const bytes = new TextEncoder().encode(SAMPLE_IFC);
      assert.throws(() => api.sparseInstallFiltered(bytes, new Uint32Array([18]), 0, 0), /sparseBegin/);
      api.sparseBegin(new Uint8Array(0), 65_536);
      assert.equal(api.sparseInstallFiltered(bytes, new Uint32Array([99999]), 0, 0), 0);
      const allIds = Uint32Array.from({ length: 52 }, (_, i) => i + 1);
      const installed = api.sparseInstallFiltered(bytes, allIds, 0, 0);
      assert.ok(installed >= 20, `expected >= 20 installed records, got ${installed}`);

      const mesh = () => api.meshUnboundedTileSparse(
        new Uint32Array([18, 52]),
        1.0,
        1000.0, 2000.0, 0.0, true,
        0.0, 0.0, 0.0,
        new Uint32Array(0), new Uint32Array(0), new Uint32Array(0),
        new Uint32Array(0), new Uint8Array(0),
        undefined,
        new Uint32Array([47]),
        new Uint32Array(0),
      );
      const res = mesh();
      assert.ok(res.opaquePages.length >= 1, 'wall must emit opaque flat page');
      assert.equal(res.instanceCount, 1, 'single-occurrence RepresentationMap must instance');
      assert.equal(res.prototypes.length, 1);
      assert.equal(res.prototypes[0].repMapId, 47);
      assert.equal(res.instancedGroups.length, 1);
      assert.equal(res.instancedGroups[0].hashLo, res.prototypes[0].hashLo);
      assert.equal(res.instancedGroups[0].hashHi, res.prototypes[0].hashHi);
      assert.equal(res.instancedGroups[0].instances.byteLength, 56);
      assert.equal(res.hasBounds, true);

      const wallIdx = Array.from(res.productIds).indexOf(18);
      assert.ok(wallIdx >= 0);
      // Authored red (0.9, 0.1, 0.1, 1.0) -> R=230, G=26, B=26, A=255
      const rgba = res.productColors[wallIdx];
      assert.equal(rgba & 0xff, 230);
      assert.equal((rgba >>> 8) & 0xff, 26);
      assert.equal((rgba >>> 16) & 0xff, 26);
      assert.equal((rgba >>> 24) & 0xff, 255);

      api.sparseEndTile();

      // #13170: a torn second record must not commit the first.
      const cut = new TextEncoder().encode("#1=IFCMATERIAL('a;b');#2=");
      assert.throws(() => api.sparseInstallFiltered(cut, allIds, 0, 0), /complete STEP/);
      assert.throws(() => api.sparseInstallFiltered(bytes, allIds, 0xffffffff, 0xffffffff), /overflow/);
      assert.equal(api.sparseStats()[2], 0);

      // A lower-ID competing blue style occurs later, across a 32-bit rollover.
      // Its block arrives first. The wall must still have its serial red colour.
      const split = SAMPLE_IFC.indexOf('#16=');
      const first = new TextEncoder().encode(SAMPLE_IFC.slice(0, split));
      const last = new TextEncoder().encode(
        "#9=IFCSTYLEDITEM(#11,(#21),$);#19=IFCCOLOURRGB($,0.,0.,1.);" +
        "#20=IFCSURFACESTYLERENDERING(#19,0.,$,$,$,$,$,$,.NOTDEFINED.);" +
        "#21=IFCSURFACESTYLE('Blue',.BOTH.,(#20));" + SAMPLE_IFC.slice(split),
      );
      api.sparseInstallFiltered(last, allIds, 0, 14);
      api.sparseInstallFiltered(first, allIds, 2 ** 32 - first.length, 13);
      assert.equal(api.sparseInstallFiltered(first, allIds, 2 ** 32 - first.length, 13), 0);
      const reversed = mesh();
      assert.equal(reversed.productColors[reversed.productIds.indexOf(18)], rgba);
      api.sparseEndTile();
    } finally {
      api.free();
    }
  });
});
