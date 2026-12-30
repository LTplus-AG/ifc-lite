/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * With several models loaded, a tool that is called without `model_id` asks for
 * one and lists the models to pick from: those the token may read. Every
 * registered tool that takes a `model_id` is called here, so a new one is
 * covered as soon as it is registered.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { ToolExecutionError } from '../errors.js';
import { loadIfcModelFromBytes } from '../loader.js';
import type { ViewerManager } from '../viewer-manager.js';
import { buildDefaultToolRegistry } from './index.js';
import { resolveModel } from './util.js';

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../../apps/viewer/${path}`, import.meta.url)));

/** Tools that take a `model_id` and answer without asking for one. */
const ASKS_FOR_NONE = new Set([
  'model_load', 'model_unload', // It is the name to give, or required.
  'geometry_get', 'raycast', 'ids_preview', 'ids_infer', 'ids_coverage', // Planned: they refuse every call.
  'mutation_batch', // Its operations ask.
  'viewer_select', // The model the viewer shows.
  // Most definitions need no model. The message of a document that is not found asks for one.
  'param_check', 'param_edit', 'param_flex', 'param_cases', 'param_preview', 'param_print', 'param_pin',
  'resume_flow', // It needs the checkpoint of a run, and then goes the way of run_flow.
]);
const flow = JSON.parse(read('src/lib/flow/examples/01-count-elements.flow.json').toString('utf8')) as object;
/** Arguments that a tool checks before it looks for the model. */
const ARGUMENTS: Record<string, Record<string, unknown>> = { run_flow: { flow }, propose_flow: { flow } };

interface Schema { type?: string | string[]; enum?: unknown[]; const?: unknown; oneOf?: Schema[]; anyOf?: Schema[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema; minItems?: number }

/** The smallest value a schema describes: the required members only. */
function sample(schema: Schema = {}): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const [option] = schema.oneOf ?? schema.anyOf ?? [];
  if (option && !schema.type) return sample(option);
  switch ([schema.type].flat()[0]) {
    case 'string': return 'x';
    case 'number': case 'integer': return 1;
    case 'boolean': return false;
    case 'array': return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items));
    case 'object': return Object.fromEntries((schema.required ?? []).map((key) => [key, sample(schema.properties?.[key])]));
    default: return undefined;
  }
}

const tools = buildDefaultToolRegistry().list().filter((tool) => 'model_id' in ((tool.inputSchema as Schema).properties ?? {}));
let ctx: ToolContext;

beforeAll(async () => {
  const registry = new InMemoryModelRegistry();
  const bytes = read('public/samples/hello-wall.ifc');
  for (const id of ['readable', 'another', 'third']) registry.add(await loadIfcModelFromBytes(bytes, `${id}.ifc`, id));
  ctx = {
    registry, scope: { ...fullScope(), modelIds: ['readable'] }, progress: NOOP_PROGRESS, log: SILENT_LOGGER,
    signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, allowedPaths: [] },
    viewer: { isOpen: () => true } as unknown as ViewerManager,
  };
});

describe('the error that asks for a model', () => {
  it('has no exception for a tool that is gone', () => {
    const names = new Set(tools.map((tool) => tool.name));
    expect([...ASKS_FOR_NONE].filter((name) => !names.has(name))).toEqual([]);
  });

  it.each(tools.filter((tool) => !ASKS_FOR_NONE.has(tool.name)).map((tool) => [tool.name, tool] as const))('%s names only models the token may read', async (name, tool) => {
    const input = { ...sample({ ...(tool.inputSchema as Schema), type: 'object' }) as Record<string, unknown>, ...ARGUMENTS[name] };
    delete input.model_id;
    const error = await Promise.resolve().then(() => tool.handler(input, ctx)).then(() => undefined, (err: unknown) => err);
    expect(error).toBeInstanceOf(ToolExecutionError);
    expect(error).toMatchObject({ code: 'MODEL_REQUIRED', details: { available: ['readable'] } });
  });

  it('gives no name when the only model is not one of them', () => {
    const registry = new InMemoryModelRegistry();
    registry.add(ctx.registry.get('another')!);
    const error = (() => { try { return resolveModel({ ...ctx, registry }); } catch (err) { return err; } })() as ToolExecutionError;
    expect(error).toMatchObject({ code: 'PERMISSION_DENIED', message: 'The loaded model is not permitted for this token.' });
    expect(error.details).toBe(undefined);
  });
});
