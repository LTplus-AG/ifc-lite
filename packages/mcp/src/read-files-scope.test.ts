/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The token of a session can change while a tool works. What a read-only tool
 * returns then depends on the token at the end, for every file it has read.
 */

import { renameSync } from 'node:fs';
import { link, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** `read` runs after a tool has read a file, `worked` after the step of a tool that takes its time. */
const hooks = vi.hoisted(() => ({
  read: undefined as ((path: string) => void) | undefined,
  worked: undefined as (() => void) | undefined,
  /** `module` with `worked` called at the end of the function `name`. */
  after<M extends object>(module: M, name: keyof M): M {
    const step = module[name] as (...args: unknown[]) => unknown;
    return { ...module, [name]: async (...args: unknown[]) => {
      const result = await step(...args);
      hooks.worked?.();
      return result;
    } };
  },
}));
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args);
    const readFile = handle.readFile.bind(handle);
    handle.readFile = (async () => {
      const content = await readFile();
      hooks.read?.(String(args[0]));
      return content;
    }) as typeof handle.readFile;
    return handle;
  } };
});
vi.mock('@ifc-lite/sdk/headless/delivery', async (original) =>
  hooks.after(await original<typeof import('@ifc-lite/sdk/headless/delivery')>(), 'runDeliveryRecipe'));
vi.mock('@ifc-lite/rules', async (original) => hooks.after(await original<typeof import('@ifc-lite/rules')>(), 'runRuleSet'));
vi.mock('@ifc-lite/ids', async (original) =>
  hooks.after(hooks.after(await original<typeof import('@ifc-lite/ids')>(), 'validateIDS'), 'auditIDSDocument'));
vi.mock('@ifc-lite/ids-authoring', async (original) =>
  hooks.after(hooks.after(await original<typeof import('@ifc-lite/ids-authoring')>(), 'createLintContext'), 'createGateContext'));

const { fullScope } = await import('./auth/scope.js');
const { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } = await import('./context.js');
const { loadIfcModel } = await import('./loader.js');
const { buildDefaultToolRegistry } = await import('./tools/index.js');

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0Project00000000000000',$,'Project',$,$,$,$,$,$);
#2= IFCWALL('0Wall00000000000000000',$,$,$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
const TITLE = 'Walls have a name';
const IDS = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Walls</title></info>
  <specifications><specification name="${TITLE}" ifcVersion="IFC4">
    <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
    <requirements><attribute><name><simpleValue>Name</simpleValue></name></attribute></requirements>
  </specification></specifications>
</ids>`;
const chips = (rule: object) => ({ groups: [{ rules: [rule], combinator: 'AND' }], authoredAs: 'chips' });
const RULES = JSON.stringify({ version: 1, name: 'Walls', rules: [{
  id: 'named', name: TITLE, applicability: chips({ kind: 'ifcType', values: ['IfcWall'], op: 'in' }),
  requirement: { kind: 'element', block: chips({ kind: 'name', op: 'ne', value: '' }) },
}] });
const FLOW = JSON.stringify({ title: TITLE });

let scratch: string;
let at: (...parts: string[]) => string;
let registry: InstanceType<typeof InMemoryModelRegistry>;
let modelIds: string[] | undefined;
/** Runs each time a tool asks for the token. */
let asked: (() => void) | undefined;
/** From here on the token may read only the model `bridge`. */
const narrow = () => { modelIds = ['bridge']; };

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'mcp-read-scope-')));
  at = (...parts) => join(scratch, ...parts);
  modelIds = asked = undefined;
  registry = new InMemoryModelRegistry();
  await mkdir(at('temp'));
  for (const id of ['tower', 'bridge']) {
    await mkdir(at(id));
    for (const [name, content] of [[`${id}.ifc`, MODEL], ['annex.ifc', MODEL], ['a.ids', IDS], ['rules.json', RULES], ['flow.json', FLOW]]) {
      await writeFile(at(id, name), content);
    }
    registry.add(await loadIfcModel(at(id, `${id}.ifc`), { modelId: id }));
  }
  // The folders of the models are then neither the temp nor the working folder.
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, at('temp'));
});
afterEach(async () => {
  hooks.read = hooks.worked = undefined;
  vi.unstubAllEnvs();
  for (const model of registry.list()) model.backend.dispose();
  await rm(scratch, { recursive: true, force: true });
});

async function call(name: string, input: Record<string, unknown>, allowedPaths?: string[], startedWith = modelIds) {
  const scope = () => ({ ...fullScope(), modelIds });
  return buildDefaultToolRegistry().get(name)!.handler(input, {
    registry, scope: { ...scope(), modelIds: startedWith }, currentScope: () => { asked?.(); return scope(); }, progress: NOOP_PROGRESS, log: SILENT_LOGGER,
    signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, allowedPaths },
  });
}
const outside = (path: string) => ({ code: 'PERMISSION_DENIED', message: `Path '${path}' is outside allowed roots` });

describe.each([
  ['ids_validate', 'ids_path', 'a.ids', { model_id: 'bridge' }],
  ['check_rules', 'rules_path', 'rules.json', {}],
  ['ids_audit', 'ids_path', 'a.ids', {}],
  ['ids_lint', 'ids_path', 'a.ids', {}],
  ['ids_apply_ops', 'ids_path', 'a.ids', { ops: [] }],
])('%s, when the token changes while it works', (tool, argument, name, more) => {
  it('returns nothing of a file that is no longer allowed', async () => {
    hooks.worked = narrow;
    const path = at('tower', name);
    await expect(call(tool, { ...more, [argument]: path })).rejects.toMatchObject(outside(path));
  });

  it('returns its result when the file is still allowed', async () => {
    hooks.worked = narrow;
    expect((await call(tool, { ...more, [argument]: at('bridge', name) })).isError).toBeFalsy();
    expect(modelIds).toEqual(['bridge']);
  });
});

it('a report that is not returned is not kept for review_findings either', async () => {
  hooks.worked = narrow;
  const reviewed = async () => JSON.stringify(await call('review_findings', { model_ids: ['bridge'] }));
  await expect(call('ids_validate', { model_id: 'bridge', ids_path: at('tower', 'a.ids') })).rejects.toThrow('outside allowed roots');
  expect(await reviewed()).not.toContain(TITLE);
  await call('ids_validate', { model_id: 'bridge', ids_path: at('bridge', 'a.ids') });
  expect(await reviewed()).toContain(TITLE);
});

it.each([
  ['ids_read', 'ids_path', 'a.ids'], ['ids_explain', 'ids_path', 'a.ids'], ['describe_flow', 'flow_path', 'flow.json'], ['run_flow', 'flow_path', 'flow.json'],
])('%s returns nothing of a file that is no longer allowed once it is read', async (tool, argument, name) => {
  hooks.read = narrow;
  const path = at('tower', name);
  await expect(call(tool, { [argument]: path })).rejects.toMatchObject(outside(path));
});

it('ids_diff checks both files after the second one is read', async () => {
  const paths = { before_path: at('tower', 'a.ids'), after_path: at('bridge', 'a.ids') };
  hooks.read = (path) => { if (path === paths.after_path) narrow(); };
  await expect(call('ids_diff', paths)).rejects.toMatchObject(outside(paths.before_path));
});

describe('model_delivery, when the token changes while it works', () => {
  const recipe = async (folder: string, models: string[]) => {
    await writeFile(at(folder, 'recipe.json'), JSON.stringify({ models, structural: true }));
    return { recipe_path: at(folder, 'recipe.json') };
  };

  it.each([
    ['its recipe', 'tower', ['../bridge/bridge.ifc'], 'recipe.json'], ['a model in it', 'bridge', ['bridge.ifc', '../tower/annex.ifc'], 'annex.ifc'],
  ])('returns no report when %s is no longer allowed', async (_, folder, models, refused) => {
    const input = await recipe(folder, models);
    hooks.worked = narrow;
    await expect(call('model_delivery', input)).rejects.toMatchObject(outside(at('tower', refused)));
    // Nor what went wrong with it.
    modelIds = undefined;
    hooks.worked = () => { narrow(); throw new Error('no report'); };
    await expect(call('model_delivery', input)).rejects.toMatchObject(outside(at('tower', refused)));
  });

  it('returns no report on the file of a model the token may no longer read', async () => {
    const input = await recipe('bridge', ['../tower/tower.ifc']);
    hooks.worked = narrow;
    await expect(call('model_delivery', input, [scratch])).rejects.toMatchObject({ code: 'PERMISSION_DENIED', message: `Access to '${at('tower', 'tower.ifc')}' is not permitted for this token.` });
  });

  it('returns the report when every file is still allowed', async () => {
    hooks.worked = narrow;
    expect(await call('model_delivery', await recipe('bridge', ['bridge.ifc']))).toMatchObject({ structuredContent: { report: { verdict: expect.any(String) } } });
    expect(modelIds).toEqual(['bridge']);
  });
});

describe('a file that is replaced while a tool works', () => {
  /** A second name of the file of `tower`, in the folder of `bridge`, that has another file by the time the token changes. */
  const alias = async () => {
    await link(at('tower', 'tower.ifc'), at('bridge', 'alias'));
    await writeFile(at('bridge', 'other'), MODEL);
    return at('bridge', 'alias');
  };
  const refused = (path: string) => ({ code: 'PERMISSION_DENIED', message: `Access to '${path}' is not permitted for this token.` });

  it.each([
    ['models', { structural: true }], ['ids', { models: ['bridge.ifc'] }], ['rules', { models: ['bridge.ifc'] }],
  ])('model_delivery returns nothing of the one it has read from its %s', async (list, more) => {
    const path = await alias();
    await writeFile(at('bridge', 'recipe.json'), JSON.stringify({ ...more, [list]: ['alias'] }));
    hooks.worked = () => { renameSync(at('bridge', 'other'), path); narrow(); };
    await expect(call('model_delivery', { recipe_path: at('bridge', 'recipe.json') }, [scratch])).rejects.toMatchObject(refused(path));
  });

  it.each([['ids_read', 'ids_path'], ['check_rules', 'rules_path'], ['run_flow', 'flow_path'], ['model_delivery', 'recipe_path']])(
    '%s does not quote it in an error', async (tool, argument) => {
      const path = await alias();
      hooks.read = () => { renameSync(at('bridge', 'other'), path); narrow(); };
      await expect(call(tool, { [argument]: path }, [scratch])).rejects.toMatchObject(refused(path));
    });

  it('is allowed when the one that was read is', async () => {
    await writeFile(at('bridge', 'own.ids'), IDS);
    hooks.worked = () => { renameSync(at('bridge', 'a.ids'), at('bridge', 'own.ids')); narrow(); };
    expect((await call('ids_audit', { ids_path: at('bridge', 'own.ids') }, [scratch])).isError).toBeFalsy();
  });

  it('is allowed when only the one that is there by then is not', async () => {
    await link(at('tower', 'tower.ifc'), at('bridge', 'other'));
    hooks.worked = () => { renameSync(at('bridge', 'other'), at('bridge', 'a.ids')); narrow(); };
    expect((await call('ids_audit', { ids_path: at('bridge', 'a.ids') }, [scratch])).isError).toBeFalsy();
  });
});

describe.each([
  ['ids_validate', 'ids_path', 'a.ids', IDS], ['check_rules', 'rules_path', 'rules.json', RULES],
])('%s, when the token changes at any point after its work', (tool, argument, name, content) => {
  /** Runs `change` with the number of times the token was asked for since the work was done. */
  const run = async (title: string, change: (count: number) => void) => {
    let count = 0;
    hooks.worked = () => { asked = () => change(++count); };
    await writeFile(at('tower', name), content.replace(TITLE, title));
    // Both check the model `bridge` only: `check_rules` by the token the call started with.
    const input = { [argument]: at('tower', name), ...(tool === 'ids_validate' && { model_id: 'bridge' }) };
    const returned = await call(tool, input, undefined, ['bridge']).then(() => true, () => false);
    asked = hooks.worked = undefined;
    return { returned, count };
  };
  const reviewed = async (title: string) => {
    modelIds = ['bridge'];
    return JSON.stringify(await call('review_findings', { model_ids: ['bridge'] })).includes(title);
  };

  it('keeps a report for review_findings only when it returns it', async () => {
    let point = 0;
    let last: Awaited<ReturnType<typeof run>>;
    do {
      const title = `${TITLE} ${++point}.`;
      modelIds = ['bridge', 'tower'];
      last = await run(title, (count) => { if (count === point) narrow(); });
      expect({ point, returned: last.returned }).toEqual({ point, returned: last.count < point });
      expect({ point, kept: await reviewed(title) }).toEqual({ point, kept: last.returned });
    } while (!last.returned);
    expect(point).toBeGreaterThan(2);
  });

  it('returns nothing when the file was allowed only for a part of the last check', async () => {
    let windows = 0;
    for (const wide of [['tower'], undefined]) {
      for (let from = 1; from <= 12; from++) {
        for (let to = from + 1; to <= 13; to++) {
          const title = `${TITLE} ${from} to ${to}.`;
          modelIds = undefined;
          const { returned, count } = await run(title, (now) => { modelIds = now >= from && now < to ? wide : ['bridge']; });
          if (count < to) continue; // Still allowed at the end.
          windows++;
          expect({ wide, from, to, returned, kept: await reviewed(title) }).toEqual({ wide, from, to, returned: false, kept: false });
        }
      }
    }
    expect(windows).toBeGreaterThan(0);
  });
});
