/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViewerServer, ViewerServerOptions } from '@ifc-lite/viewer-core';
import { viewCommand } from './view.js';

const startedServers: ViewerServer[] = [];

vi.mock('@ifc-lite/viewer-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ifc-lite/viewer-core')>();
  return {
    ...actual,
    startViewerServer: async (opts: ViewerServerOptions) => {
      const server = await actual.startViewerServer(opts);
      startedServers.push(server);
      return server;
    },
  };
});

const UNTEXTURED_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('plain.ifc','2027',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$aXM2u710w8JJXA1sQ$4',$,'Proj',$,$,$,$,(#20),#30);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCLOCALPLACEMENT($,#21);
#72=IFCWALL('0$aXM2u710w8JJXA1sQ$5',$,'Wall A',$,$,#40,$,'tagA',$);
ENDSEC;
END-ISO-10303-21;
`;

const TEXTURED_IFC = UNTEXTURED_IFC.replace(
  'ENDSEC;\nEND-ISO-10303-21;',
  [
    "#25=IFCPIXELTEXTURE(.T.,.T.,'MODULATE',$,$,1,1,3,(\"0FF0000\"));",
    '#26=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));',
    '#27=IFCINDEXEDTRIANGLETEXTUREMAP((#25),#24,#26,((1,2,3)));',
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n'),
);

describe('viewCommand — omitted surface texture reporting', () => {
  afterEach(() => {
    while (startedServers.length > 0) {
      startedServers.pop()?.close();
    }
    vi.restoreAllMocks();
  });

  it('writes an explicit warning to stderr when a model contains surface textures or UV maps', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cli-view-textured-'));
    const stderrChunks: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });
    try {
      const filePath = join(dir, 'textured.ifc');
      await writeFile(filePath, TEXTURED_IFC);
      await viewCommand([filePath, '--port', '0', '--no-open']);
      const stderr = stderrChunks.join('');
      expect(stderr).toMatch(/Warning:.*omits surface textures/i);
      expect(stderr).toContain('1 surface texture');
      expect(stderr).toContain('1 texture map');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('writes an explicit warning to stderr when a model contains IfcImageTexture and IfcTextureMap', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cli-view-image-textured-'));
    const stderrChunks: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });
    try {
      const filePath = join(dir, 'image-textured.ifc');
      await writeFile(filePath, UNTEXTURED_IFC.replace(
        'ENDSEC;\nEND-ISO-10303-21;',
        [
          "#20=IFCIMAGETEXTURE(.T.,.F.,$,$,$,'textures/wood.png');",
          '#21=IFCTEXTUREMAP((#20),(),#14);',
          'ENDSEC;',
          'END-ISO-10303-21;',
        ].join('\n'),
      ));
      await viewCommand([filePath, '--port', '0', '--no-open']);
      const stderr = stderrChunks.join('');
      expect(stderr).toMatch(/Warning:.*omits surface textures/i);
      expect(stderr).toContain('1 surface texture');
      expect(stderr).toContain('1 texture map');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not emit a surface texture warning for an untextured model', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cli-view-plain-'));
    const stderrChunks: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });
    try {
      const filePath = join(dir, 'plain.ifc');
      await writeFile(filePath, UNTEXTURED_IFC);
      await viewCommand([filePath, '--port', '0', '--no-open']);
      const stderr = stderrChunks.join('');
      expect(stderr).toContain('3D Viewer started');
      expect(stderr).not.toMatch(/omits surface textures|surface texture/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not emit a surface texture warning when comments or strings only look like textures', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cli-view-decoy-'));
    const stderrChunks: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });
    try {
      const filePath = join(dir, 'decoy.ifc');
      await writeFile(filePath, UNTEXTURED_IFC.replace(
        "#72=IFCWALL('0$aXM2u710w8JJXA1sQ$5',$,'Wall A',$,$,#40,$,'tagA',$);",
        [
          "/* #98=IFCIMAGETEXTURE(.T.,.T.,$,$,$,'comment.png'); */",
          "#72=IFCWALL('0$aXM2u710w8JJXA1sQ$5',$,'Not #99=IFCPIXELTEXTURE(',$,$,#40,$,'tagA',$);",
        ].join('\n'),
      ));
      await viewCommand([filePath, '--port', '0', '--no-open']);
      const stderr = stderrChunks.join('');
      expect(stderr).toContain('3D Viewer started');
      expect(stderr).not.toMatch(/omits surface textures|surface texture/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
