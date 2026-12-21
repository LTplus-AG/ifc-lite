/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeIfcgGeoidGrid,
  encodeIfcgGeoidGrid,
  resolveTransformOperation,
} from './index.js';

async function sampleSwissGeoidGrid() {
  return encodeIfcgGeoidGrid(
    {
      grid_id: 'chgeo2004-zurich-sample',
      source_vertical_crs: 'EPSG:3855',
      target_vertical_crs: 'EPSG:5728',
      bounds: [8.0, 47.0, 9.0, 48.0],
      cols: 3,
      rows: 3,
      nodata: -9999,
      accuracy_metres: 0.03,
      attribution: 'Synthetic test shift grid',
    },
    // Shift = 1 + 2 * (lon - 8) + 4 * (lat - 47): unlike its transpose, so a
    // swap of rows and columns shows.
    // Row 0 (south, lat=47): 1.0, 2.0, 3.0
    // Row 1 (mid,   lat=47.5): 3.0, 4.0, 5.0
    // Row 2 (north, lat=48): 5.0, 6.0, -9999 (nodata in NE corner)
    [1.0, 2.0, 3.0, 3.0, 4.0, 5.0, 5.0, 6.0, -9999.0],
  );
}

describe('IFCG vertical datum shift grids', () => {
  it('reads the IFCG v1 bytes pinned by the Rust encoder test (#14197)', async () => {
    const bytes = Buffer.from(
      'SUZDRwEAAADhAAAAeyJncmlkX2lkIjoiY2hnZW8yMDA0LXRlc3QiLCJzb3VyY2VfdmVydGljYWxfY3JzIjoiRVBTRzozODU1IiwidGFyZ2V0X3ZlcnRpY2FsX2NycyI6IkVQU0c6NTcyOCIsImJvdW5kcyI6WzcuMCw0Ni4wLDkuMCw0OC4wXSwiY29scyI6Mywicm93cyI6Mywibm9kYXRhIjotOTk5OS4wLCJhY2N1cmFjeV9tZXRyZXMiOjAuMDIsImF0dHJpYnV0aW9uIjoiU3ludGhldGljIGdlb2lkIHRlc3QgZ3JpZCJ9AACAPwAAAEAAAEBAAAAAQAAAQEAAAIBAAABAQAAAgEAAPBzG',
      'base64',
    );
    const grid = await decodeIfcgGeoidGrid(bytes, '8be742c1b2f115ce82e50f27a80e916309f3443d721515914f18a580d867c226');
    assert.equal(grid.gridId, 'chgeo2004-test');
    assert.deepEqual(grid.bounds, [7, 46, 9, 48]);
    assert.equal(grid.evaluate(7.5, 46.5), 2);
    assert.equal(grid.evaluate(8.5, 47.5), null);
  });

  it('refuses malformed IFCG identity, CRS, attribution and bounds (#14197)', async () => {
    const { bytes } = await sampleSwissGeoidGrid();
    const start = 12 + new DataView(bytes.buffer).getUint32(8, true);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, start))) as Record<string, unknown>;
    for (const invalid of [
      { grid_id: 17 }, { source_vertical_crs: null }, { target_vertical_crs: undefined },
      { attribution: false }, { bounds: [8, 47, 9, 48, 49] },
    ]) {
      const json = new TextEncoder().encode(JSON.stringify({ ...header, ...invalid }));
      const wire = new Uint8Array(12 + json.length + bytes.length - start);
      wire.set(bytes.subarray(0, 8));
      new DataView(wire.buffer).setUint32(8, json.length, true);
      wire.set(json, 12);
      wire.set(bytes.subarray(start), 12 + json.length);
      await assert.rejects(decodeIfcgGeoidGrid(wire), /geoid grid (header|bounds)/);
    }
  });

  it('round-trips, bilinearly interpolates, and refuses nodata or tampered SHA-256', async () => {
    const { bytes, sha256 } = await sampleSwissGeoidGrid();
    const grid = await decodeIfcgGeoidGrid(bytes, sha256);
    assert.equal(grid.sha256, sha256);
    const mid = grid.evaluate(8.375, 47.125);
    assert.ok(mid !== null && Math.abs(mid - 2.25) < 1e-6);
    assert.equal(grid.evaluate(8.75, 47.75), null);
    assert.equal(grid.evaluate(7.5, 47.5), null);
    const tampered = new Uint8Array(bytes);
    tampered[tampered.byteLength - 1] = (tampered[tampered.byteLength - 1] ?? 0) ^ 0xff;
    await assert.rejects(decodeIfcgGeoidGrid(tampered, sha256), /SHA-256/);

    // Subarray view (non-zero byteOffset / smaller byteLength) hashes only the slice.
    const padded = new Uint8Array(bytes.byteLength + 16);
    padded.set(bytes, 7);
    const subView = padded.subarray(7, 7 + bytes.byteLength);
    const decodedSlice = await decodeIfcgGeoidGrid(subView, sha256);
    assert.equal(decodedSlice.sha256, sha256);
  });

  it('verifies and reads its own copy, so a caller cannot change the grid meanwhile (#14197)', async () => {
    const { bytes, sha256 } = await sampleSwissGeoidGrid();
    const pending = decodeIfcgGeoidGrid(bytes, sha256);
    bytes.fill(0, bytes.byteLength - 36);
    assert.equal((await pending).evaluate(8, 47), 1);
  });

  it('works where Web Crypto is not a global, as on Node 18 (#14197)', async () => {
    const own = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    assert.ok(!own || own.configurable);
    const expected = (await sampleSwissGeoidGrid()).sha256;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      assert.equal((await sampleSwissGeoidGrid()).sha256, expected);
    } finally {
      if (own) Object.defineProperty(globalThis, 'crypto', own);
      else Reflect.deleteProperty(globalThis, 'crypto');
    }
  });

  it('says why a grid cannot be checked on an insecure page (#14197)', async () => {
    const own = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: {}, configurable: true });
    try {
      await assert.rejects(sampleSwissGeoidGrid(), /https/);
    } finally {
      Reflect.deleteProperty(globalThis, 'document');
      if (own) Object.defineProperty(globalThis, 'crypto', own);
      else Reflect.deleteProperty(globalThis, 'crypto');
    }
  });

  it('refuses a nodata value that JSON cannot carry (#14197)', async () => {
    await assert.rejects(encodeIfcgGeoidGrid({
      grid_id: 'nan', source_vertical_crs: 'EPSG:3855', target_vertical_crs: 'EPSG:5728',
      bounds: [8, 47, 9, 48], cols: 2, rows: 2, nodata: Number.NaN, accuracy_metres: 0.03, attribution: 't',
    }, [0, 0, 0, 0]), /nodata/);
  });

  it('refuses verticalGrid with malformed non-hex or wrong-length sha256', async () => {
    const { bytes, sha256 } = await sampleSwissGeoidGrid();
    const grid = await decodeIfcgGeoidGrid(bytes, sha256);
    for (const badSha of ['z'.repeat(64), `${sha256}0`, sha256.slice(0, 63)]) {
      const refused = await resolveTransformOperation({
        source: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:3855', unitToMetres: 1 } },
        target: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:5728', unitToMetres: 1 } },
        requestedToleranceMetres: 0.05,
        verticalGrid: { ...grid, sha256: badSha },
      });
      assert.deepEqual(refused, { kind: 'refused', reason: 'vertical-mismatch' });
    }
  });

  it('resolves strict vertical datum conversion forward and reverse with pinned grid digests', async () => {
    const { bytes, sha256 } = await sampleSwissGeoidGrid();
    const grid = await decodeIfcgGeoidGrid(bytes, sha256);

    const refused = await resolveTransformOperation({
      source: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:3855', unitToMetres: 1 } },
      target: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:5728', unitToMetres: 1 } },
      requestedToleranceMetres: 0.05,
    });
    assert.deepEqual(refused, { kind: 'refused', reason: 'vertical-mismatch' });

    const forward = await resolveTransformOperation({
      source: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:3855', unitToMetres: 1 } },
      target: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:5728', unitToMetres: 1 } },
      requestedToleranceMetres: 0.05,
      verticalGrid: grid,
    });
    assert.equal(forward.kind, 'supported');
    if (forward.kind !== 'supported') return;
    assert.equal(forward.operation.verticalStatus, 'grid-converted');
    assert.deepEqual(forward.operation.provenance.gridDigests, [sha256]);
    assert.equal(forward.operation.outputHeightReference.datum, 'EPSG:5728');
    assert.equal(forward.operation.trustedForAnalysis, true);

    const fwdPt = forward.transform([2683000, 1247000, 410.0]);
    assert.ok(fwdPt !== null && fwdPt[2] !== undefined);
    // swisstopo's approximate formula puts this point at 8.53750 E, 47.36861 N:
    // 1 + 2 * 0.53750 + 4 * 0.36861 = 3.5494.
    assert.ok(Math.abs(fwdPt[2] - 413.5494) < 1e-3, String(fwdPt[2]));

    const reverse = await resolveTransformOperation({
      source: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:5728', unitToMetres: 1 } },
      target: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:3855', unitToMetres: 1 } },
      requestedToleranceMetres: 0.05,
      verticalGrid: grid,
    });
    assert.equal(reverse.kind, 'supported');
    if (reverse.kind !== 'supported') return;
    const roundTrip = reverse.transform([fwdPt[0], fwdPt[1], fwdPt[2]]);
    assert.ok(roundTrip !== null && roundTrip[2] !== undefined);
    assert.ok(Math.abs(roundTrip[2] - 410.0) < 1e-5);

    const tooTight = await resolveTransformOperation({
      source: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:3855', unitToMetres: 1 } },
      target: { crs: { epsg: 'EPSG:2056' }, vertical: { datum: 'EPSG:5728', unitToMetres: 1 } },
      requestedToleranceMetres: 0.01,
      verticalGrid: grid,
    });
    assert.deepEqual(tooTight, { kind: 'refused', reason: 'accuracy-unestablished' });
  });

  it('requires an authorized horizontal lookup when vertical grid conversion pivots through WGS84 (#13858)', async () => {
    const { bytes, sha256 } = await encodeIfcgGeoidGrid(
      {
        grid_id: 'nlgeo-test',
        source_vertical_crs: 'EPSG:3855',
        target_vertical_crs: 'EPSG:5709',
        bounds: [3.0, 50.5, 7.5, 53.7],
        cols: 2,
        rows: 2,
        nodata: -9999,
        accuracy_metres: 0.005,
        attribution: 'Synthetic NL test shift grid',
      },
      [43.0, 43.0, 43.0, 43.0],
    );
    const grid = await decodeIfcgGeoidGrid(bytes, sha256);
    const request = {
      source: { crs: { epsg: 28992 }, vertical: { datum: 'EPSG:3855', unitToMetres: 1 } },
      target: { crs: { epsg: 28992 }, vertical: { datum: 'EPSG:5709', unitToMetres: 1 } },
      requestedToleranceMetres: 0.01,
      verticalGrid: grid,
    };

    assert.deepEqual(await resolveTransformOperation(request), { kind: 'refused', reason: 'required-grid-unavailable' });
    assert.deepEqual(
      await resolveTransformOperation({ ...request, allowApproximate: true }),
      { kind: 'refused', reason: 'accuracy-unestablished' },
    );

    const conceded = await resolveTransformOperation({
      ...request,
      allowApproximate: true,
      accuracyPolicy: 'allow-unestablished',
    });
    assert.equal(conceded.kind, 'supported');
    if (conceded.kind !== 'supported') return;
    assert.equal(conceded.operation.accuracy.conversionMetres, null);
    assert.equal(conceded.operation.accuracy.toleranceStatus, 'unestablished');
    assert.equal(conceded.operation.trustedForAnalysis, false);
  });
});
