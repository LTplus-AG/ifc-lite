/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ifcx-param authoring tools (`param_*`), as the `ifcx-param` npm package
 * defines them: names, scopes, descriptions, schemas and behaviour are the
 * package's. This file only maps a result to this server's conventions.
 *
 * Stateless and read-only: the document travels in the call, and no tool takes
 * a path or opens a file. No bundle is configured, so a pinned definition, data
 * package or mesh stays `unresolved`.
 *
 * A document that fails its check is a result (`ok: false`), not an error, as
 * in ids_lint. Wrong arguments and a patch that does not apply are errors, as
 * a refused ids_apply_ops batch is.
 */

import { createTools, type Evaluator, type ToolResult } from 'ifcx-param/tools';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { READ_ONLY } from './annotations.js';
import { ParamWorker } from './param-worker.js';
import type { Tool } from './types.js';
import { okResult } from './util.js';

const TITLES: Readonly<Record<string, string>> = {
  param_examples: 'Parametric examples',
  param_check: 'Check parametric definition',
  param_edit: 'Edit parametric definition',
  param_flex: 'Flex parametric definition',
  param_cases: 'Run flex cases',
  param_preview: 'Preview parametric geometry',
  param_explain: 'Explain parametric error code',
  param_print: 'Print parametric definition',
  param_pin: 'Compute parametric pin digest',
};

/** The definitions are read here without the wasm; only the worker evaluates. */
const notHere = (): never => {
  throw new Error('The ifcx-param evaluator runs in its worker only.');
};
const DEFINITIONS_ONLY: Evaluator = { load: notHere, digest: notHere };

const worker = new ParamWorker();

function refusal(name: string, problems: NonNullable<ToolResult['problems']>, details: Record<string, unknown>): ToolExecutionError {
  const lines = problems.slice(0, 5).map((p) => `- ${p.path}: ${p.message}`);
  const more = problems.length > 5 ? `\n- ${problems.length - 5} more in structuredContent.details.problems` : '';
  return new ToolExecutionError({
    code: ToolErrorCode.INVALID_INPUT,
    message: `${name} refused the call.\n${lines.join('\n')}${more}`,
    details,
  });
}

function summary(name: string, result: ToolResult): string {
  const count = (key: string) => (Array.isArray(result[key]) ? result[key].length : 0);
  const counts = ['diagnostics', 'unsupported', 'warnings'].filter((key) => count(key) > 0).map((key) => `${count(key)} ${key}`);
  const cut = result.truncated ? ' Result cut; see `truncated`.' : '';
  return `${name}: ${result.ok ? 'ok' : 'not ok'}${counts.length ? ` (${counts.join(', ')})` : ''}.${cut}`;
}

export const paramTools: Tool[] = createTools(DEFINITIONS_ONLY).map(({ name, scope, description, inputSchema }) => ({
  name, scope, description, title: TITLES[name], annotations: READ_ONLY,
  inputSchema: { ...inputSchema, properties: Object.fromEntries(Object.entries(inputSchema.properties).map(([key, schema]) => [key, { ...schema }])) },
  async handler(input, ctx) {
    const { result, text } = await worker.call(name, input, ctx);
    const { ok: _ok, ...details } = result;
    if (result.problems) throw refusal(name, result.problems, details);
    const answer = okResult(summary(name, result), result);
    // As script_run: the JSON also goes in its own text block, for clients that read only `content`.
    answer.content.push({ type: 'text', text });
    return answer;
  },
}));
