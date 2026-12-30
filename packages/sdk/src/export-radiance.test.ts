/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import type { RadianceExportResult } from '@ifc-lite/export';
import { parseModel } from '@ifc-lite/parser';
import { createBimContext } from './context.js';
import { HeadlessBackend } from './headless/backend.js';
import { openModel, HeadlessSessionClosedError } from './headless/session.js';
import type { BimBackend } from './types.js';

const SAMPLE_RADIANCE_RESULT: RadianceExportResult = {
  files: {
    'materials.rad': 'void plastic mat_0\n0\n0\n5 0.5 0.5 0.5 0.05 0.15\n',
    'geometry.rad': 'mat_0 polygon p0\n0\n0\n9 0 0 0 1 0 0 1 1 0\n',
    'sky.rad': '# sky\n',
  },
  materials: [],
  grids: [],
  sky: {
    skyType: 'cie-clear',
    latitude: 47.3769,
    longitude: 8.5417,
    elevation: 0,
    northAngle: 0,
    dateIso: '2026-06-21T12:00:00.000Z',
    solarAltitude: 65,
    solarAzimuth: 180,
    sunAboveHorizon: true,
    zenithRadiance: 20,
    groundReflectance: 0.2,
    locationSource: 'option',
  },
  stats: {
    elementCount: 1,
    opaqueTriangleCount: 1,
    glazingTriangleCount: 0,
    skippedDegenerateTriangles: 0,
    materialCount: 1,
    glazingMaterialCount: 0,
    spaceCount: 0,
    totalSensorPoints: 0,
    boundsMin: [0, 0, 0],
    boundsMax: [1, 1, 0],
  },
  warnings: [],
};

const MINIMAL_STEP = new TextEncoder().encode(
  [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('min.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0PROJ00000000000000001',$,'Minimal',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n'),
);

async function createTestBackend(): Promise<{
  backend: BimBackend;
  download: ReturnType<typeof vi.fn>;
}> {
  const parsed = await parseModel(MINIMAL_STEP);
  const headless = new HeadlessBackend(parsed.store, 'min.ifc', 'default');
  const download = vi.fn();
  const backend: BimBackend = {
    model: headless.model,
    query: headless.query,
    selection: headless.selection,
    visibility: headless.visibility,
    viewer: headless.viewer,
    mutate: headless.mutate,
    store: headless.store,
    spatial: headless.spatial,
    export: {
      ...headless.export,
      download,
    },
    lens: headless.lens,
    files: headless.files,
    schedule: headless.schedule,
    subscribe: (event, handler) => headless.subscribe(event, handler),
  };
  return { backend, download };
}

describe('bim.export.radiance', () => {
  it('delegates radiance() and triggers ZIP download when filename is given', async () => {
    const { backend, download } = await createTestBackend();
    const radianceMock = vi.fn(async () => SAMPLE_RADIANCE_RESULT);
    backend.export.radiance = radianceMock;
    const bim = createBimContext({ backend });

    const result = await bim.export.radiance({
      latitude: 47.3769,
      longitude: 8.5417,
      skyType: 'uniform',
      horizontalIlluminance: 10_000,
      filename: 'daylight.zip',
    });

    expect(result).toBe(SAMPLE_RADIANCE_RESULT);
    expect(radianceMock).toHaveBeenCalledWith({
      latitude: 47.3769,
      longitude: 8.5417,
      skyType: 'uniform',
      horizontalIlluminance: 10_000,
    });
    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[0][1]).toBe('daylight.zip');
    expect(download.mock.calls[0][2]).toBe('application/zip');
    expect(download.mock.calls[0][0]).toBeInstanceOf(Uint8Array);
  });

  it('refuses cleanly on a data-only backend without geometry export capability', async () => {
    const { backend } = await createTestBackend();
    const bim = createBimContext({ backend });

    await expect(bim.export.radiance()).rejects.toThrow(/geometry-capable backend/);
  });

  it('guards radiance() on headless sessions (unsupported open, closed error after close)', async () => {
    const session = await openModel(MINIMAL_STEP);
    await expect(session.bim.export.radiance()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
    await session.close();
    await expect(session.bim.export.radiance()).rejects.toThrow(HeadlessSessionClosedError);
  });
});
