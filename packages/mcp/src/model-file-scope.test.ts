/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `modelIds` of a token also apply to the files of loaded models. The calls
 * go through the server, as a client sends them.
 */

import { existsSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { FlowCheckpoint } from '@ifc-lite/flow/checkpoint';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ parsed: undefined as (() => void) | undefined }));
vi.mock('./loader.js', async (original) => {
  const actual = await original<typeof import('./loader.js')>();
  return { ...actual, loadIfcModel: async (...args: Parameters<typeof actual.loadIfcModel>) => {
    const model = await actual.loadIfcModel(...args);
    hooks.parsed?.();
    return model;
  } };
});

const { fullScope, readOnlyScope } = await import('./auth/scope.js');
const { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } = await import('./context.js');
const { loadIfcModel } = await import('./loader.js');
const { createMCPServer } = await import('./index.js');
const { PROTOCOL_VERSION } = await import('./protocol/index.js');
const { resolveSafePath } = await import('./safe-path.js');
const { SafeCheckpointStore } = await import('./safe-write.js');

const wallOf = (name: string) => `0${name}`.padEnd(22, '0');
/** An IFC file with one wall, whose GlobalId tells which file it is. */
const ifcOf = (name: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0Project00000000000000',$,'Project',$,$,$,$,(#2),#6);
#2= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);
#3= IFCAXIS2PLACEMENT3D(#4,$,$);
#4= IFCCARTESIANPOINT((0.,0.,0.));
#5= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6= IFCUNITASSIGNMENT((#5));
#7= IFCLOCALPLACEMENT($,#3);
#8= IFCWALL('${wallOf(name)}',$,'Wall',$,$,#7,$,'tag',$);
ENDSEC;
END-ISO-10303-21;
`;
const csv = { model_id: 'bridge', type: 'IfcWall', columns: ['name'] };

let scratch: string;
let at: (...parts: string[]) => string;
let registry: InstanceType<typeof InMemoryModelRegistry>;

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'mcp-file-scope-')));
  at = (...parts) => join(scratch, ...parts);
  for (const folder of ['bridge', 'tower', 'tower/sub', 'temp']) await mkdir(at(folder));
  // The folders of the models are then neither the temp nor the working folder.
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, at('temp'));
  for (const [folder, name] of [['bridge', 'bridge'], ['tower', 'tower'], ['tower', 'annex']]) {
    await writeFile(at(folder, `${name}.ifc`), ifcOf(name));
  }
  await writeFile(at('tower', 'notes.json'), 'some notes');
  registry = new InMemoryModelRegistry();
  await load('tower', 'tower');
  await load('bridge', 'bridge');
});
afterEach(async () => {
  hooks.parsed = undefined;
  vi.unstubAllEnvs();
  await rm(scratch, { recursive: true, force: true });
});

const load = async (id: string, folder: string, name = id) => registry.add(await loadIfcModel(at(folder, `${name}.ifc`), { modelId: id }));

/** A client of a server on the loaded models, whose token may read `modelIds`; undefined leaves it unlimited. */
async function client(modelIds?: string[], allowedPaths?: string[]) {
  const server = createMCPServer({ registry, scope: { ...readOnlyScope(), modelIds }, config: { ...DEFAULT_CONFIG, allowedPaths } });
  server.attach({ send: () => {} });
  let id = 0;
  const request = async (method: string, params: unknown) =>
    (await server.handleMessage({ jsonrpc: '2.0', id: ++id, method, params }) as { result: { isError?: boolean; structuredContent: Record<string, unknown> } }).result;
  await request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  const call = (name: string, args: Record<string, unknown>) => request('tools/call', { name, arguments: args });
  return {
    server,
    /** The code and message of a call that must be refused. */
    async refused(name: string, args: Record<string, unknown>) {
      const { isError, structuredContent } = await call(name, args);
      expect(isError).toBe(true);
      return { code: structuredContent.code, message: structuredContent.message };
    },
    async works(name: string, args: Record<string, unknown>) {
      const result = await call(name, args);
      expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
    },
    /** The name of the file whose wall the model `bridge` holds. */
    async bridgeHolds() {
      const answer = JSON.stringify(await call('query_entities', { model_id: 'bridge', type: 'IfcWall' }));
      return ['bridge', 'tower', 'annex'].filter((name) => answer.includes(wallOf(name)));
    },
  };
}
const outside = (path: string) => ({ code: 'PERMISSION_DENIED', message: `Path '${path}' is outside allowed roots` });
const notPermitted = (path: string) => ({ code: 'PERMISSION_DENIED', message: `Access to '${path}' is not permitted for this token.` });

describe('without --allow', () => {
  it('loads no model from the folder of a model the token may not read', async () => {
    const limited = await client(['bridge']);
    // A file that is not there gives the same answer.
    for (const name of ['tower.ifc', 'annex.ifc', 'missing.ifc']) {
      const path = at('tower', name);
      expect(await limited.refused('model_load', { file_path: path, model_id: 'bridge' })).toEqual(outside(path));
    }
    expect(await limited.bridgeHolds()).toEqual(['bridge']);
  });

  it('reads and writes no other file there', async () => {
    const limited = await client(['bridge']);
    const notes = at('tower', 'notes.json');
    expect(await limited.refused('describe_flow', { flow_path: notes })).toEqual(outside(notes));
    expect(await limited.refused('check_rules', { rules_path: notes })).toEqual(outside(notes));
    for (const path of [at('tower', 'new.csv'), at('tower', 'sub', 'new.csv'), notes]) {
      expect(await limited.refused('export_csv', { ...csv, file_path: path })).toEqual(outside(path));
    }
    expect(await readFile(notes, 'utf8')).toBe('some notes');
    await expect(readFile(at('tower', 'new.csv'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps the folder of a model the token may read, also when a hidden one is in it', async () => {
    await load('hidden', 'bridge', 'bridge');
    const limited = await client(['bridge']);
    await limited.works('export_csv', { ...csv, file_path: at('bridge', 'new.csv') });
    await writeFile(at('bridge', 'annex.ifc'), ifcOf('annex'));
    // Loaded as `hidden` too, but the token may read `bridge`, from the same file.
    await limited.works('model_load', { file_path: at('bridge', 'bridge.ifc'), model_id: 'bridge' });
    await limited.works('model_load', { file_path: at('bridge', 'annex.ifc'), model_id: 'bridge' });
    expect(await limited.bridgeHolds()).toEqual(['annex']);
  });

  it('keeps the temp and the working folder for every token', async () => {
    const limited = await client(['bridge']);
    await limited.works('export_csv', { ...csv, file_path: at('temp', 'new.csv') });
    await writeFile(at('temp', 'annex.ifc'), ifcOf('annex'));
    await limited.works('model_load', { file_path: at('temp', 'annex.ifc'), model_id: 'bridge' });
    const here = resolve('not-written.csv');
    const ctx = { config: {}, registry, scope: { ...fullScope(), modelIds: ['none'] } };
    await expect(resolveSafePath(here, ctx, 'write')).resolves.toBe(join(await realpath(process.cwd()), 'not-written.csv'));
  });

  it.each([undefined, []])('changes nothing for a token that is not limited (%s)', async (modelIds) => {
    const full = await client(modelIds);
    await full.works('export_csv', { ...csv, file_path: at('tower', 'new.csv') });
    await full.works('model_load', { file_path: at('tower', 'annex.ifc') });
    await full.works('model_load', { file_path: at('tower', 'tower.ifc'), model_id: 'bridge' });
    expect(await full.bridgeHolds()).toEqual(['tower']);
  });
});

describe('without --allow, when the token changes during a load', () => {
  const narrowTo = (server: { setScope(scope: ReturnType<typeof readOnlyScope>): void }, modelIds: string[]) =>
    server.setScope({ ...readOnlyScope(), modelIds });

  it('loads nothing from a folder that is no longer allowed', async () => {
    const narrowed = await client();
    hooks.parsed = () => narrowTo(narrowed.server, ['bridge']);
    const path = at('tower', 'annex.ifc');
    expect(await narrowed.refused('model_load', { file_path: path, model_id: 'bridge' })).toEqual(outside(path));
    expect(await narrowed.bridgeHolds()).toEqual(['bridge']);
    expect(registry.list().map((model) => model.id)).toEqual(['tower', 'bridge']);
  });

  it('takes a list with only an empty id as a limit', async () => {
    const narrowed = await client();
    hooks.parsed = () => narrowTo(narrowed.server, ['']);
    const path = at('tower', 'annex.ifc');
    expect(await narrowed.refused('model_load', { file_path: path, model_id: 'bridge' })).toEqual(outside(path));
  });

  it('loads from a folder that still holds a model the token may read', async () => {
    await writeFile(at('bridge', 'annex.ifc'), ifcOf('annex'));
    const narrowed = await client();
    hooks.parsed = () => narrowTo(narrowed.server, ['bridge']);
    await narrowed.works('model_load', { file_path: at('bridge', 'annex.ifc'), model_id: 'bridge' });
    expect(await narrowed.bridgeHolds()).toEqual(['annex']);
  });

  it('checks once more when the token changes during the check after the parse', async () => {
    const narrowed = await client(['bridge', 'tower', 'custom']);
    let checking = false;
    // It is looked up after `tower`, which has made the folder an allowed one by then.
    registry.add(Object.defineProperty({ ...registry.get('bridge')!, id: 'custom' }, 'filePath', { get: () => {
      if (checking) narrowTo(narrowed.server, ['bridge']);
      return at('bridge', 'custom.ifc');
    } }));
    hooks.parsed = () => { checking = true; };
    const path = at('tower', 'annex.ifc');
    expect(await narrowed.refused('model_load', { file_path: path, model_id: 'bridge' })).toEqual(outside(path));
    expect(await narrowed.bridgeHolds()).toEqual(['bridge']);
  });
});

describe('with --allow on a folder that holds several models', () => {
  it('opens the file of a hidden model under no id and no other name', async () => {
    const limited = await client(['bridge'], [scratch]);
    await symlink(at('tower', 'tower.ifc'), at('symbolic.ifc'));
    await symlink(at('tower'), at('folder'));
    await link(at('tower', 'tower.ifc'), at('hard.ifc'));
    const paths = [at('tower', 'tower.ifc'), at('symbolic.ifc'), at('folder', 'tower.ifc'), at('hard.ifc'), `${at('bridge')}/../tower/./tower.ifc`];
    // The same file where the file system ignores case.
    if (existsSync(at('TOWER', 'Tower.IFC'))) paths.push(at('TOWER', 'Tower.IFC'));
    for (const path of paths) {
      expect(await limited.refused('model_load', { file_path: path, model_id: 'bridge' })).toEqual(notPermitted(path));
    }
    expect(await limited.bridgeHolds()).toEqual(['bridge']);
  });

  it('opens it for no other tool that reads a file', async () => {
    const limited = await client(['bridge'], [scratch]);
    const path = at('tower', 'tower.ifc');
    await writeFile(at('recipe.json'), JSON.stringify({ models: ['tower/tower.ifc'], structural: true }));
    expect(await limited.refused('model_delivery', { recipe_path: at('recipe.json') })).toEqual(notPermitted(path));
    expect(await limited.refused('describe_flow', { flow_path: path })).toEqual(notPermitted(path));
    const store = new SafeCheckpointStore(path, context(['bridge'], [scratch]));
    await expect(store.load()).rejects.toThrow('Access to the file is not permitted for this token.');
  });

  it('allows every other file in the folder, and every file to a token that is not limited', async () => {
    const limited = await client(['bridge'], [scratch]);
    await limited.works('export_csv', { ...csv, file_path: at('tower', 'new.csv') });
    await limited.works('model_load', { file_path: at('tower', 'annex.ifc'), model_id: 'bridge' });
    expect(await limited.bridgeHolds()).toEqual(['annex']);
    const full = await client(undefined, [scratch]);
    await full.works('model_load', { file_path: at('tower', 'tower.ifc'), model_id: 'bridge' });
    expect(await full.bridgeHolds()).toEqual(['tower']);
  });

  it('checks again after the parse, with the token as it is then', async () => {
    const narrowed = await client(undefined, [scratch]);
    hooks.parsed = () => narrowed.server.setScope({ ...readOnlyScope(), modelIds: ['bridge'] });
    const path = at('tower', 'tower.ifc');
    expect(await narrowed.refused('model_load', { file_path: path, model_id: 'bridge' })).toEqual(notPermitted(path));
    expect(await narrowed.bridgeHolds()).toEqual(['bridge']);
  });

  it('refuses the load when the token loses the model during that check', async () => {
    const before = registry.get('bridge');
    const limited = await client(['bridge'], [scratch]);
    // A model of a custom registry, whose file the check has to look up.
    let checking = false;
    registry.add(Object.defineProperty({ ...registry.get('tower')!, id: 'custom' }, 'filePath', { get: () => {
      if (checking) limited.server.setScope({ ...readOnlyScope(), modelIds: ['none'] });
      return at('tower', 'custom.ifc');
    } }));
    hooks.parsed = () => { checking = true; };
    // No model came from this file, so only the check of the token can refuse it.
    const { code } = await limited.refused('model_load', { file_path: at('tower', 'annex.ifc'), model_id: 'bridge' });
    expect(checking).toBe(true);
    expect(code).toBe('PERMISSION_DENIED');
    expect(registry.get('bridge')).toBe(before);
  });

  it('opens a file that two models share under the path of the one the token may read', async () => {
    await link(at('tower', 'tower.ifc'), at('bridge', 'shared.ifc'));
    await load('shared', 'bridge');
    const limited = await client(['bridge', 'shared'], [scratch]);
    const path = at('tower', 'tower.ifc');
    expect(await limited.refused('model_load', { file_path: path, model_id: 'bridge' })).toEqual(notPermitted(path));
    await limited.works('model_load', { file_path: at('bridge', 'shared.ifc'), model_id: 'bridge' });
    expect(await limited.bridgeHolds()).toEqual(['tower']);
  });
});

const context = (modelIds: string[], allowedPaths?: string[]) => ({
  registry, scope: { ...fullScope(), modelIds }, progress: NOOP_PROGRESS, log: SILENT_LOGGER,
  signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, allowedPaths },
});

describe('the fixed folders of a checkpoint store', () => {
  it('are those of the token it was made for', async () => {
    const stores = Object.fromEntries(['tower', 'bridge'].flatMap((token) => ['tower', 'bridge'].map((folder) =>
      [`${token} in ${folder}`, new SafeCheckpointStore(at(folder, 'review.json'), context([token]))])));
    await expect(stores['tower in tower'].read('none')).resolves.toBeNull();
    await expect(stores['bridge in bridge'].read('none')).resolves.toBeNull();
    for (const [name, folder] of [['tower in bridge', 'bridge'], ['bridge in tower', 'tower']]) {
      await expect(stores[name].read('none')).rejects.toMatchObject(outside(at(folder, 'review.json')));
      await expect(stores[name].write({} as FlowCheckpoint, null)).rejects.toMatchObject(outside(at(folder, 'review.json')));
    }
  });

  it('stay when the model is unloaded', async () => {
    const store = new SafeCheckpointStore(at('bridge', 'review.json'), context(['bridge']));
    registry.remove('bridge');
    await expect(store.read('none')).resolves.toBeNull();
  });
});
