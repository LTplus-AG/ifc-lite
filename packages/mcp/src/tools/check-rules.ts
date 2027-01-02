/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `check_rules` (#5138 PR 7b): run a `.rules.json` information-validation
 * rule set — the SAME `@ifc-lite/rules` engine `ifc-lite check` and the
 * viewer's Data Validation panel run — against every model the scope
 * allows. No second evaluator, no parity fixture.
 */

import { IfcInputError } from '@ifc-lite/parser';
import { parseRuleSetFile, runRuleSet, type EvaluatorModel } from '@ifc-lite/rules';
import type { Tool } from './types.js';
import { okResult } from './util.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { withSafeReads, type ReadText } from '../safe-read.js';
import { modelAllowed } from '../auth/scope.js';
import type { ToolContext } from '../context.js';
import { nativeReviewModel, retainedReport, reviewCaptures, reviewAccess } from './review-captures.js';
import { READ_ONLY } from './annotations.js';

async function loadRulesJson(input: Record<string, unknown>, readText: ReadText): Promise<unknown> {
  let raw: string;
  if (typeof input.rules_json === 'string') {
    raw = input.rules_json;
  } else if (typeof input.rules_path === 'string') {
    raw = await readText(input.rules_path);
  } else {
    throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'Provide rules_json or rules_path.' });
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ToolExecutionError({ code: ToolErrorCode.PARSE_FAILED, message: `Rule set is not valid JSON: ${(err as Error).message}` });
  }
}

const checkRules: Tool = {
  name: 'check_rules', title: 'Check information rules', annotations: READ_ONLY,
  description: 'Run a .rules.json information-validation rule set against every model in scope. Either pass `rules_json` inline or `rules_path` to read from disk.',
  scope: 'validate',
  inputSchema: {
    type: 'object',
    properties: {
      rules_json: { type: 'string', description: 'Inline .rules.json content.' },
      rules_path: { type: 'string', description: 'Path to .rules.json file (subject to allowedPaths).' },
    },
    additionalProperties: false,
  },
  handler: withSafeReads(async (input: Record<string, unknown>, ctx: ToolContext, read) => {
    const raw = await loadRulesJson(input, read.text);
    const parsed = parseRuleSetFile(raw);
    if (!parsed.ok) {
      throw new ToolExecutionError({ code: ToolErrorCode.PARSE_FAILED, message: `Rule set is invalid: ${parsed.error}` });
    }
    // Nothing to check is not a pass: an empty rule set would come back as
    // `0/0 rules passed` (review on #5171). `ifc-lite check` and `delivery`
    // refuse the same shape.
    if (parsed.file.rules.length === 0) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'Rule set declares zero rules — nothing to check.' });
    }

    const targets = ctx.registry.list().filter(m => modelAllowed(ctx.scope, m.id));
    const models: EvaluatorModel[] = targets
      // `filterIdentity` carries the model's source identity so a rule set
      // whose `targets.modelFingerprints` were authored in the viewer resolves
      // here too; without it every targeted rule came back unevaluable (#5138
      // PR 7b review).
      .map((m) => ({ id: m.id, filterIdentity: m.sourceFingerprint, store: m.store }));
    if (models.length === 0) {
      throw new ToolExecutionError({ code: ToolErrorCode.MODEL_NOT_FOUND, message: 'No models loaded. Call `model_load` first or start the server with a file path.' });
    }

    const captures = reviewCaptures(ctx);
    const capture = await captures.begin('rules', JSON.stringify(parsed.file), targets.map(nativeReviewModel), reviewAccess(ctx, 'validate').models, reviewAccess(ctx, 'validate').allowed, ctx.signal);
    try {
      if (ctx.signal.aborted) throw new DOMException('Validation aborted', 'AbortError');
      const report = await runRuleSet({ ruleSet: parsed.file, models, signal: ctx.signal });
      if (ctx.signal.aborted) throw new DOMException('Validation aborted', 'AbortError');
      read.keep(retainedReport(ctx, capture, report));
      const notEval = report.summary.notEvaluatedSpecifications ?? 0;
      return okResult(
        notEval > 0
          ? `Rules: ${report.summary.passedSpecifications}/${report.summary.totalSpecifications} rules passed, ${notEval} not evaluated.`
          : `Rules: ${report.summary.passedSpecifications}/${report.summary.totalSpecifications} rules passed.`,
        { report },
      );
    } catch (error) {
      captures.abandon(capture, ctx.signal.aborted ? 'aborted' : 'producer-failed');
      if (error instanceof IfcInputError) {
        throw new ToolExecutionError({ code: ToolErrorCode.PARSE_FAILED, message: error.message });
      }
      throw error;
    }
  }),
};

export const checkRulesTools: Tool[] = [checkRules];
