/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewerManager } from './viewer-manager.js';
import { loadIfcModel } from './loader.js';
import type { LoadedModel } from './context.js';

// EntityNode is mocked so `handlePicked`'s globalId enrichment can be forced
// to throw without depending on a real malformed row. `handlePicked` invokes
// this with `new`, so the mock must be a real class (vitest warns — and, left
// as an arrow-function mockImplementation, pollutes the very console.warn spy
// under test — if a `vi.fn()` is `new`'d without one).
vi.mock('@ifc-lite/query', () => ({
  EntityNode: class ThrowingEntityNode {
    constructor() {
      throw new Error('boom: malformed entity row');
    }
  },
}));

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0$aXM2u710w8JJXA1sQ$4',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#72= IFCWALL('0$aXM2u710w8JJXA1sQ$5',$,'Wall A',$,$,#40,$,'tagA',$);
ENDSEC;
END-ISO-10303-21;
`;

// The viewer can start long after load. Its file binding must still belong to that model (#11534).
describe('viewer model source', () => {
  it.for(['different file before open', 'different file', 'custom registry', 'symlink', 'FIFO', 'directory', 'missing'])(
    'refuses a replacement (%s) and serves the restored model on the same port',
    async (change, { skip }) => {
      if (change === 'FIFO' && process.platform === 'win32') skip('mkfifo requires POSIX');
      const dir = await mkdtemp(join(tmpdir(), 'viewer-model-'));
      const path = join(dir, 'model.ifc');
      const original = join(dir, 'original.ifc');
      const vm = new ViewerManager(() => null);
      let release: NodeJS.Timeout | undefined;
      try {
        await writeFile(path, MODEL);
        const model = await loadIfcModel(path);
        if (change === 'different file before open') {
          await rename(path, original);
          await writeFile(path, 'replacement');
        }
        // A custom registry can return a new object without the loader's provenance.
        const { url } = await vm.open(change === 'custom registry' ? { ...model } : model);
        const get = () => fetch(new URL('/model.ifc', url), { signal: AbortSignal.timeout(2500) });
        if (change !== 'different file before open') {
          await rename(path, original);
          if (change === 'symlink') await symlink(original, path);
          if (change === 'different file' || change === 'custom registry') await writeFile(path, 'replacement');
          if (change === 'directory') await mkdir(path);
          if (change === 'FIFO') {
            execFileSync('mkfifo', [path]);
            release = setTimeout(() => closeSync(openSync(path, constants.O_RDWR | constants.O_NONBLOCK)), 1000);
          }
        }
        const refusal = await get();
        clearTimeout(release);
        expect(refusal.status).toBe(403);
        expect(await refusal.text()).toBe('Model unavailable');
        await rm(path, { recursive: true, force: true });
        await rename(original, path);
        const restored = await get();
        expect(restored.status).toBe(200);
        expect(await restored.text()).toBe(MODEL);
      } finally {
        clearTimeout(release);
        vm.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('ViewerManager silent catches', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let dir: string;
  let model: LoadedModel;
  let wallExpressId: number;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ifc-lite-viewer-manager-'));
    const filePath = join(dir, 'model.ifc');
    await writeFile(filePath, MODEL);
    model = await loadIfcModel(filePath);
    const wall = [...model.store.entityIndex.byId.entries()].find(
      ([, row]) => row.type === 'IFCWALL',
    );
    if (!wall) throw new Error('fixture wall not found in parsed store');
    wallExpressId = wall[0];
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  describe('SSE frame parse failure', () => {
    it('warns once even across many malformed frames in the same session', () => {
      const vm = new ViewerManager(() => null);
      const handleSseFrame = vm['handleSseFrame'].bind(vm);

      for (let i = 0; i < 5; i++) {
        handleSseFrame('data: {not json');
      }

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain('[viewer-manager]');
    });

    it('warns again after a fresh session (open() resets the latch)', async () => {
      const vm = new ViewerManager(() => null);
      const handleSseFrame = vm['handleSseFrame'].bind(vm);

      handleSseFrame('data: {not json');
      handleSseFrame('data: {still not json');
      expect(warnSpy).toHaveBeenCalledTimes(1);

      // Drive the reset through the real entry point — open() — rather than
      // poking the private field. Port 0 binds an ephemeral port so this
      // stays a fast, parallel-safe unit test.
      await vm.open(model);
      try {
        handleSseFrame('data: {yet another bad frame');
        expect(warnSpy).toHaveBeenCalledTimes(2);
      } finally {
        vm.close();
      }
    });
  });

  describe('globalId enrichment failure', () => {
    it('warns once even across many picked events in the same session', () => {
      const vm = new ViewerManager(() => model);
      const handlePicked = vm['handlePicked'].bind(vm);

      for (let i = 0; i < 5; i++) {
        handlePicked(wallExpressId, 'IfcWall');
      }

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain('[viewer-manager]');
    });

    it('warns again after a fresh session (open() resets the latch)', async () => {
      const vm = new ViewerManager(() => model);
      const handlePicked = vm['handlePicked'].bind(vm);

      handlePicked(wallExpressId, 'IfcWall');
      handlePicked(wallExpressId, 'IfcWall');
      expect(warnSpy).toHaveBeenCalledTimes(1);

      // Drive the reset through the real entry point — open() — rather than
      // poking the private field. Port 0 binds an ephemeral port so this
      // stays a fast, parallel-safe unit test.
      await vm.open(model);
      try {
        handlePicked(wallExpressId, 'IfcWall');
        expect(warnSpy).toHaveBeenCalledTimes(2);
      } finally {
        vm.close();
      }
    });
  });
});

describe('ViewerManager omitted surface texture reporting', () => {
  const TEXTURED_MODEL = MODEL.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    [
      "#25= IFCPIXELTEXTURE(.T.,.T.,'MODULATE',$,$,1,1,3,(\"0FF0000\"));",
      '#26= IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));',
      '#27= IFCINDEXEDTRIANGLETEXTUREMAP((#25),#24,#26,((1,2,3)));',
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n'),
  );

  it('keeps ViewerState free of omitted-texture fields and clears the session on close/reopen', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'viewer-manager-textures-'));
    const vm = new ViewerManager(() => null);
    try {
      const texturedPath = join(dir, 'textured.ifc');
      const plainPath = join(dir, 'plain.ifc');
      await writeFile(texturedPath, TEXTURED_MODEL);
      await writeFile(plainPath, MODEL);

      const textured = await loadIfcModel(texturedPath);
      const plain = await loadIfcModel(plainPath);

      const texturedState = await vm.open(textured);
      expect(Object.keys(texturedState).sort()).toEqual([
        'clientCount', 'modelId', 'port', 'selection', 'startedAt', 'url',
      ]);
      expect('omittedSurfaceTextures' in texturedState).toBe(false);
      vm.close();
      expect(vm.state()).toBeNull();

      const plainState = await vm.open(plain);
      expect(Object.keys(plainState).sort()).toEqual([
        'clientCount', 'modelId', 'port', 'selection', 'startedAt', 'url',
      ]);
      expect('omittedSurfaceTextures' in plainState).toBe(false);
    } finally {
      vm.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
