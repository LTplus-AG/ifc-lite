/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { parseModel } from '@ifc-lite/parser';
import { createBimContext } from './context.js';
import { HeadlessBackend } from './headless/backend.js';
import { openModel, HeadlessSessionClosedError } from './headless/session.js';
import type { BimBackend } from './types.js';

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

describe('bim.export.usdz', () => {
  it('delegates usdz() and triggers USDZ download when filename is given', async () => {
    const { backend, download } = await createTestBackend();
    const payload = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    const usdzMock = vi.fn(async () => payload);
    backend.export.usdz = usdzMock;
    const bim = createBimContext({ backend });

    const out = await bim.export.usdz({ units: 'centimeters', upAxis: 'Y', filename: 'model.usdz' });

    expect(out).toBe(payload);
    expect(usdzMock).toHaveBeenCalledWith({ units: 'centimeters', upAxis: 'Y' });
    expect(download).toHaveBeenCalledWith(payload, 'model.usdz', 'model/vnd.usdz+zip');
  });

  it('refuses cleanly on a data-only backend without geometry export capability', async () => {
    const { backend } = await createTestBackend();
    const bim = createBimContext({ backend });

    await expect(bim.export.usdz()).rejects.toThrow(/geometry-capable backend/);
  });

  it('surfaces UNSUPPORTED_OPERATION on openModel() and HeadlessSessionClosedError after close()', async () => {
    const session = await openModel(MINIMAL_STEP);
    await expect(session.bim.export.usdz()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      operation: 'export.usdz',
    });

    session.close();
    await expect(session.bim.export.usdz()).rejects.toBeInstanceOf(HeadlessSessionClosedError);
  });
});
