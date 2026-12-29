/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ifcx-param authoring tools (`param_*`), as the `ifcx-param` npm package
 * defines them: names, scopes, descriptions, schemas and behaviour are the
 * package's. This file maps a result to this server's conventions, and adds
 * `model_id` and `draft_id` to the tools that read a pinned document.
 *
 * Read-only: the document travels in the call, and no tool takes a path or
 * opens a file. What it pins is found in the open model or draft
 * (param-documents.ts) and otherwise stays `unresolved`.
 *
 * A document that fails its check is a result (`ok: false`), not an error, as
 * in ids_lint. Wrong arguments and a patch that does not apply are errors, as
 * a refused ids_apply_ops batch is.
 */

import { createTools, type Evaluator, type ToolResult } from 'ifcx-param/tools';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { mayRead } from '../loaded-model-guard.js';
import { READ_ONLY } from './annotations.js';
import { DOCUMENT_ARGUMENTS, DOCUMENTS_NOTE, pinnedDocuments, withPlace } from './param-documents.js';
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

/** The tools that take no definition. Every other one may look a pinned document up. */
const NO_DEFINITION: ReadonlySet<string> = new Set(['param_examples', 'param_explain']);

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

export const paramTools: Tool[] = createTools(DEFINITIONS_ONLY).map(({ name, scope, description, inputSchema }) => {
  const looksUp = !NO_DEFINITION.has(name);
  const properties = Object.fromEntries(Object.entries(inputSchema.properties).map(([key, schema]) => [key, { ...schema }]));
  return {
    name, scope, title: TITLES[name], annotations: READ_ONLY,
    description: looksUp ? `${description} ${DOCUMENTS_NOTE}` : description,
    inputSchema: { ...inputSchema, properties: { ...properties, ...(looksUp && DOCUMENT_ARGUMENTS) } },
    async handler(input, ctx) {
      const { model_id, draft_id, ...own } = input as { model_id?: string; draft_id?: string };
      const documents = looksUp ? pinnedDocuments(ctx, model_id, draft_id) : undefined;
      const answered = await worker.call(name, own, ctx, documents?.texts ?? 'unused');
      if (documents?.modelId !== undefined && !mayRead(ctx, { id: documents.modelId })) {
        throw new ToolExecutionError({ code: ToolErrorCode.PERMISSION_DENIED, message: 'The token no longer covers the selected model.' });
      }
      const result = documents ? withPlace(answered.result, documents.absent) : answered.result;
      const { ok: _ok, ...details } = result;
      if (result.problems) throw refusal(name, result.problems, details);
      const answer = okResult(summary(name, result), result);
      // As script_run: the JSON also goes in its own text block, for clients that read only `content`.
      answer.content.push({ type: 'text', text: result === answered.result ? answered.text : JSON.stringify(result) });
      return answer;
    },
  };
});
