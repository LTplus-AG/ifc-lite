/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** CLI `HeadlessBackend` and `ifc-lite schema` support for `bim.store.removeWithParts` (#16138). */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { HeadlessBackend } from './headless-backend.js';
import { schemaCommand } from './commands/schema.js';

const ASSEMBLY_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#10=IFCBUILDINGSTOREY('0000000000000000000010',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#1,(#10));
#20=IFCCURTAINWALL('0000000000000000000020',$,'CW-1',$,$,$,$,$,.NOTDEFINED.);
#21=IFCCURTAINWALL('0000000000000000000021',$,'CW-2',$,$,$,$,$,.NOTDEFINED.);
#100=IFCMEMBER('0000000000000000000100',$,'M0',$,$,$,$,$,.MULLION.);
#101=IFCPLATE('0000000000000000000101',$,'P0',$,$,$,$,$,.CURTAIN_PANEL.);
#30=IFCRELAGGREGATES('0000000000000000000030',$,$,$,#20,(#100,#101));
#31=IFCRELAGGREGATES('0000000000000000000031',$,$,$,#21,(#101));
ENDSEC;
END-ISO-10303-21;
`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CLI headless removeWithParts and schema discovery (#16138)', () => {
  it('previews and removes an assembly with its non-shared parts without warning, and refuses storeys', async () => {
    const warn = vi.fn<(message: string) => void>();
    vi.spyOn(console, 'warn').mockImplementation((message: unknown) => {
      if (String(message).startsWith('[@ifc-lite/sdk] Deleted ')) warn(String(message));
    });

    const raw = new TextEncoder().encode(ASSEMBLY_IFC);
    const store = await new IfcParser().parseColumnar(
      raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
      { disableWorkerScan: true },
    );
    const backend = new HeadlessBackend(store, 'a.ifc');
    const bim = createBimContext({ backend });

    expect(() => bim.store.removeWithParts({ modelId: 'default', expressId: 10 })).toThrow(/IfcBuildingStorey/);

    const preview = bim.store.removeWithParts({ modelId: 'default', expressId: 20 }, { preview: true });
    expect(preview).toEqual({
      removed: [{ modelId: 'default', expressId: 20 }, { modelId: 'default', expressId: 100 }],
      kept: [{ ref: { modelId: 'default', expressId: 101 }, reason: 'Also a part of living whole #21' }],
      preview: true,
    });
    expect(backend.getMutationView()).toBeNull();

    const applied = bim.store.removeWithParts({ modelId: 'default', expressId: 20 });
    expect(applied.removed.map((r) => r.expressId)).toEqual([20, 100]);
    expect(applied.kept.map((k) => k.ref.expressId)).toEqual([101]);
    expect(applied.preview).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(warn).not.toHaveBeenCalled();
  });

  it('lists store.removeWithParts in ifc-lite schema output', async () => {
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      chunks.push(String(chunk));
      return true;
    });
    const prevExit = process.exitCode;
    try {
      await schemaCommand([]);
    } finally {
      process.exitCode = prevExit;
    }
    const namespaces = JSON.parse(chunks.join('')) as Array<{ namespace: string; methods: Array<{ name: string; params?: string[] }> }>;
    const storeNs = namespaces.find((ns) => ns.namespace === 'store');
    const method = storeNs?.methods.find((m) => m.name === 'removeWithParts');
    expect(method).toBeDefined();
    expect(method?.params).toEqual(['entity', 'options']);
  });
});
