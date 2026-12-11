/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parseMeshesViaPrePass } from '../lib/mesh-via-prepass.mjs';
import { runRtcPrecisionContracts } from '../lib/wasm-rtc-precision-contracts.mjs';

const RTC_THRESHOLD_M = 1000.0;
const INCH_TO_M = 0.0254;
const COLUMN_LOCAL_X_M = 432 * INCH_TO_M;
const COLUMN_LOCAL_Y_M = 288 * INCH_TO_M;

/**
 * Pre-pass field contract, unit-scale resolution (SI & conversion-based),
 * late-IFCPROJECT streaming meta, and RTC rebase (>1km national grid).
 */
export function runPrepassAndRtcContracts({
  api,
  columnContent,
  georefAvailable,
  georefIfc,
  fixturesHint,
  test,
  skip,
}) {
  console.log('\n📋 buildPrePassOnce contract');

  test('pre-pass exposes every field the viewer consumes', () => {
    const bytes = new TextEncoder().encode(columnContent);
    try {
      const pre = api.buildPrePassOnce(bytes);
      assert.equal(typeof pre.totalJobs, 'number');
      assert.ok(pre.jobs, 'jobs must exist');
      assert.equal(typeof pre.unitScale, 'number');
      assert.ok(pre.rtcOffset, 'rtcOffset must exist');
      assert.equal(pre.rtcOffset.length, 3, 'rtcOffset must be [x, y, z]');
      for (const v of pre.rtcOffset) {
        assert.ok(Number.isFinite(v), 'rtcOffset components must be finite');
      }
      assert.equal(typeof pre.needsShift, 'boolean');
      assert.equal(typeof pre.buildingRotation, 'number');
      for (const key of ['voidKeys', 'voidCounts', 'voidValues', 'styleIds', 'styleColors']) {
        assert.ok(pre[key] !== undefined && pre[key] !== null, `${key} must exist`);
      }
    } finally {
      api.clearPrePassCache();
    }
  });

  test('unit scale resolves conversion-based units (inch fixture → 0.0254)', () => {
    const bytes = new TextEncoder().encode(columnContent);
    try {
      const pre = api.buildPrePassOnce(bytes);
      assert.ok(Math.abs(pre.unitScale - 0.0254) < 1e-9,
        `inch model must yield unitScale 0.0254, got ${pre.unitScale}`);
    } finally {
      api.clearPrePassCache();
    }
  });

  test('prepass resolves planeAngleToRadians on the wire', () => {
    const bytes = new TextEncoder().encode(columnContent);
    try {
      const pre = api.buildPrePassOnce(bytes);
      assert.equal(typeof pre.planeAngleToRadians, 'number',
        'buildPrePassOnce must carry planeAngleToRadians');
      assert.ok(pre.planeAngleToRadians > 0,
        `plane-angle scale must be positive, got ${pre.planeAngleToRadians}`);
    } finally {
      api.clearPrePassCache();
    }
  });

  test('streaming meta resolves units with IFCPROJECT moved to the END of DATA', () => {
    const projectBlock = [];
    const remaining = [];
    for (const line of columnContent.split('\n')) {
      if (/^#\d+=\s*IFC(PROJECT|UNITASSIGNMENT|SIUNIT|CONVERSIONBASEDUNIT|MEASUREWITHUNIT|DIMENSIONALEXPONENTS)\(/.test(line)) {
        projectBlock.push(line);
      } else {
        remaining.push(line);
      }
    }
    assert.ok(projectBlock.length >= 2, 'fixture must contain a project + unit chain');
    const joined = remaining.join('\n');
    const lastEnd = joined.lastIndexOf('ENDSEC;');
    assert.ok(lastEnd > 0, 'fixture must close its DATA section');
    const lateProject =
      joined.slice(0, lastEnd) + projectBlock.join('\n') + '\n' + joined.slice(lastEnd);
    assert.ok(lateProject.includes('IFCPROJECT'), 'transplant kept the project');
    assert.ok(
      lateProject.indexOf('IFCPROJECT') > lateProject.length / 2,
      'project must now sit in the back half of the file',
    );

    const bytes = new TextEncoder().encode(lateProject);
    const events = [];
    try {
      api.buildPrePassStreaming(bytes, (evt) => events.push(evt), 4096);
    } finally {
      api.clearPrePassCache();
    }

    const meta = events.find((e) => e.type === 'meta');
    assert.ok(meta, 'streaming must emit meta');
    assert.ok(Math.abs(meta.unitScale - 0.0254) < 1e-9,
      `late-IFCPROJECT inch model must still yield unitScale 0.0254, got ${meta.unitScale}`);
    assert.equal(typeof meta.planeAngleToRadians, 'number',
      'meta must carry planeAngleToRadians');
    const complete = events.find((e) => e.type === 'complete');
    assert.ok(complete && complete.totalJobs > 0, 'streaming must complete with jobs');
  });

  const GEOREF_METRE_TEST = 'unit scale resolves plain SI metres (georef fixture → 1.0)';
  if (!georefAvailable) skip(GEOREF_METRE_TEST, `${georefIfc} missing — ${fixturesHint}`);
  else test(GEOREF_METRE_TEST, () => {
    const georefContent = readFileSync(georefIfc, 'utf-8');
    const bytes = new TextEncoder().encode(georefContent);
    try {
      const pre = api.buildPrePassOnce(bytes);
      assert.equal(pre.unitScale, 1, `metre model must yield unitScale 1, got ${pre.unitScale}`);
      assert.equal(pre.needsShift, false, 'local-coordinate model must not trigger RTC shift');
    } finally {
      api.clearPrePassCache();
    }
  });

  test('mesh output is metre-normalized (column fits a sane bbox)', () => {
    const collection = parseMeshesViaPrePass(api, columnContent);
    try {
      assert.ok(collection.length > 0, 'fixture must mesh');
      let maxAbs = 0;
      for (let i = 0; i < collection.length; i++) {
        const mesh = collection.get(i);
        try {
          for (let j = 0; j < mesh.positions.length; j++) {
            const a = Math.abs(mesh.positions[j]);
            if (a > maxAbs) maxAbs = a;
          }
        } finally {
          mesh.free();
        }
      }
      assert.ok(maxAbs > 0.1, `column extent ${maxAbs} suspiciously small — unit scale over-applied?`);
      assert.ok(maxAbs < 50, `column extent ${maxAbs} m — unit scale not applied?`);
    } finally {
      collection.free();
    }
  });

  // ===== RTC rebase (>1km national-grid coordinates) =====
  console.log('\n📋 RTC rebase (>1km)');

  function withSiteOriginMetres(xMetres, yMetres) {
    const xIn = (xMetres / INCH_TO_M).toFixed(1);
    const yIn = (yMetres / INCH_TO_M).toFixed(1);
    const pattern = /#68\s*=\s*IFCCARTESIANPOINT\(\([^)]*\)\);/;
    assert.ok(pattern.test(columnContent), 'Fixture should contain site placement point #68');
    return columnContent.replace(pattern, `#68= IFCCARTESIANPOINT((${xIn},${yIn},0.));`);
  }

  test('national-grid coordinates (Swiss LV95) should trigger the RTC rebase', () => {
    const SWISS_X_M = 2_600_000;
    const SWISS_Y_M = 1_200_000;
    const moved = withSiteOriginMetres(SWISS_X_M, SWISS_Y_M);
    assert.notEqual(moved, columnContent, 'Placement transplant must change the content');

    const collection = parseMeshesViaPrePass(api, moved);
    try {
      assert.equal(collection.hasRtcOffset(), true, 'needsShift should be true for >10km coords');
      assert.ok(
        Math.abs(collection.rtcOffsetX - (SWISS_X_M + COLUMN_LOCAL_X_M)) < 1000,
        `rtcOffsetX ${collection.rtcOffsetX} should be within 1km of ${SWISS_X_M}`,
      );
      assert.ok(
        Math.abs(collection.rtcOffsetY - (SWISS_Y_M + COLUMN_LOCAL_Y_M)) < 1000,
        `rtcOffsetY ${collection.rtcOffsetY} should be within 1km of ${SWISS_Y_M}`,
      );
      assert.ok(
        Math.abs(collection.rtcOffsetZ) < 1000,
        `rtcOffsetZ ${collection.rtcOffsetZ} should stay near 0`,
      );
      assert.ok(collection.length > 0, 'Moved column should still mesh');
      let maxAbs = 0;
      for (let i = 0; i < collection.length; i++) {
        const mesh = collection.get(i);
        try {
          for (let j = 0; j < mesh.positions.length; j++) {
            maxAbs = Math.max(maxAbs, Math.abs(mesh.positions[j]));
          }
        } finally {
          mesh.free();
        }
      }
      assert.ok(
        maxAbs < RTC_THRESHOLD_M,
        `Rebased positions must be near origin (<${RTC_THRESHOLD_M}), got max |p| = ${maxAbs}`,
      );
    } finally {
      collection.free();
    }
  });

  test('coordinates just under the 1km threshold should NOT trigger the shift', () => {
    const NEAR_X_M = 900;
    const NEAR_Y_M = 900;
    const moved = withSiteOriginMetres(NEAR_X_M, NEAR_Y_M);
    assert.notEqual(moved, columnContent, 'Placement transplant must change the content');

    const collection = parseMeshesViaPrePass(api, moved);
    try {
      assert.equal(collection.hasRtcOffset(), false, 'needsShift must stay false under 1km');
      assert.equal(collection.rtcOffsetX, 0, 'rtcOffset must stay [0,0,0] under threshold');
      assert.equal(collection.rtcOffsetY, 0, 'rtcOffset must stay [0,0,0] under threshold');
      assert.equal(collection.rtcOffsetZ, 0, 'rtcOffset must stay [0,0,0] under threshold');

      assert.ok(collection.length > 0, 'Moved column should still mesh');
      let maxAbs = 0;
      for (let i = 0; i < collection.length; i++) {
        const mesh = collection.get(i);
        try {
          const o = mesh.origin;
          for (let j = 0; j < mesh.positions.length; j++) {
            const world = mesh.positions[j] + (o ? o[j % 3] : 0);
            maxAbs = Math.max(maxAbs, Math.abs(world));
          }
        } finally {
          mesh.free();
        }
      }
      assert.ok(
        maxAbs > 900,
        `Unshifted geometry should stay near its 900m placement, got max |world| = ${maxAbs}`,
      );
    } finally {
      collection.free();
    }
  });

  test('unmodified small-coordinate model keeps needsShift=false', () => {
    const collection = parseMeshesViaPrePass(api, columnContent);
    try {
      assert.equal(collection.hasRtcOffset(), false, 'Origin-scale model must not be rebased');
      assert.equal(collection.rtcOffsetX, 0);
      assert.equal(collection.rtcOffsetY, 0);
      assert.equal(collection.rtcOffsetZ, 0);
    } finally {
      collection.free();
    }
  });

  runRtcPrecisionContracts(api, test, columnContent, withSiteOriginMetres, COLUMN_LOCAL_X_M, COLUMN_LOCAL_Y_M);
}
