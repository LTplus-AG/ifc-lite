/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `check_rules` (#5138 PR 7b): run a `.rules.json` information-validation
 * rule set — the SAME `@ifc-lite/rules` engine `ifc-lite check` and the
 * viewer's Data Validation panel run — against every model the scope
 * allows. No second evaluator, no parity fixture.
 */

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

const RULES_SOURCE_RULE = 'Provide rules_json or rules_path; when both are given, rules_json takes precedence and rules_path is ignored.';
const RULES_V1_EXAMPLE = '{"version":1,"name":"Walls named","rules":[{"id":"wall-name","name":"Walls need Name","applicability":{"groups":[{"combinator":"AND","rules":[{"kind":"ifcType","op":"in","values":["IfcWall"]}]}],"authoredAs":"chips"},"requirement":{"kind":"element","block":{"groups":[{"combinator":"AND","rules":[{"kind":"name","op":"ne","value":""}]}],"authoredAs":"chips"}}}]}';

const checkRules: Tool = {
  name: 'check_rules', title: 'Check information rules', annotations: READ_ONLY,
  description:
    `Validate loaded IFC models against a version 1 .rules.json rule set (distinct from ids_validate for IDS XML checks and ids_read for parsing IDS XML into a Studio document). ${RULES_SOURCE_RULE} Valid v1 example: ${RULES_V1_EXAMPLE}`,
  scope: 'validate',
  inputSchema: {
    type: 'object',
    properties: {
      rules_json: { type: 'string', description: `Inline version 1 .rules.json content. ${RULES_SOURCE_RULE}` },
      rules_path: { type: 'string', description: `Path to a .rules.json file (relative to server cwd, subject to allowedPaths). ${RULES_SOURCE_RULE}` },
    },
    anyOf: [{ required: ['rules_json'] }, { required: ['rules_path'] }],
    additionalProperties: false,
  },
  handler: withSafeReads(async (input: Record<string, unknown>, ctx: ToolContext, read) => {
    const bothProvided = typeof input.rules_json === 'string' && typeof input.rules_path === 'string';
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
      const note = bothProvided ? ' (used inline rules_json; ignored rules_path)' : '';
      return okResult(
        `Rules: ${report.summary.passedSpecifications}/${report.summary.totalSpecifications} rules passed.${note}`,
        { report, ...(bothProvided ? { sourceUsed: 'rules_json', ignoredSource: 'rules_path' } : {}) },
      );
    } catch (error) {
      captures.abandon(capture, ctx.signal.aborted ? 'aborted' : 'producer-failed');
      throw error;
    }
  }),
};

export const checkRulesTools: Tool[] = [checkRules];
