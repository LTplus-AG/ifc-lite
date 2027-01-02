/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `generateSpacesFromWalls` stays quiet in Node by default, routes per-storey
 * info and explicit `--debug` lines to stderr when requested, and keeps
 * `console.info`/`console.debug` in windowless browser worker bundles.
 */

import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { generateSpacesFromWalls } from './generate-spaces.js';

const SAMPLE = new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url);

async function makeSession() {
  const bytes = await readFile(SAMPLE);
  const store = await new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { disableWorkerScan: true },
  );
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  return { store, editor };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('generateSpacesFromWalls Node diagnostic routing', () => {
  it('stays quiet by default in Node, writes to stderr under IFC_DEBUG=true or explicit debug', async () => {
    const { store, editor } = await makeSession();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const prev = process.env.IFC_DEBUG;

    try {
      delete process.env.IFC_DEBUG;
      generateSpacesFromWalls(editor, store, 42, { dryRun: true });
      expect(infoSpy).not.toHaveBeenCalled();
      expect(debugSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();

      process.env.IFC_DEBUG = 'true';
      generateSpacesFromWalls(editor, store, 42, { dryRun: true });
      expect(infoSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[auto-spaces] storey #42:'));

      errSpy.mockClear();
      delete process.env.IFC_DEBUG;
      generateSpacesFromWalls(editor, store, 42, { dryRun: true, debug: true });
      expect(infoSpy).not.toHaveBeenCalled();
      expect(debugSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledWith('[generate-spaces]', expect.stringContaining('storey #42'));
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[auto-spaces] storey #42:'));
    } finally {
      if (prev === undefined) delete process.env.IFC_DEBUG;
      else process.env.IFC_DEBUG = prev;
    }
  });

  it('keeps console.info and console.debug in a windowless browser worker bundle with a process shim', async () => {
    const { store, editor } = await makeSession();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const g = globalThis as Record<string, unknown>;
    const hadWindow = 'window' in g;
    const prevWindow = g.window;
    const prevProcess = g.process;

    try {
      delete g.window;
      g.process = { versions: { node: '22.0.0' }, env: { IFC_DEBUG: 'true' } };
      generateSpacesFromWalls(editor, store, 42, { dryRun: true, debug: true });
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('[auto-spaces] storey #42:'));
      expect(debugSpy).toHaveBeenCalledWith('[generate-spaces]', expect.stringContaining('storey #42'));
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      g.process = prevProcess;
      if (hadWindow) g.window = prevWindow;
      else delete g.window;
    }
  });
});
