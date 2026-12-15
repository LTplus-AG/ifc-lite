#!/usr/bin/env node
/* SPDX-License-Identifier: MPL-2.0 */
// Single-model direct OpenAI Responses API adapter for rubric-eval.
// Mirrors openrouter-eval-reviewer.mjs with the same conservative reservation
// ledger, telemetry sidecar, and prompt-caching split (developer + user input).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { buildUserPrompt } from './review-prompt.mjs';
import { requestOpenAiReviewWithUsage } from './openai-reviewer.mjs';
import { reserveCost } from './openrouter-eval-reviewer.mjs';
import { reviewReasoning } from './lib/review-reasoning.mjs';
import { appendTelemetry, costRecord } from './lib/review-telemetry.mjs';

async function main() {
  const flags = new Set(['--rubric', '--input', '--out', '--model', '--retry-note', '--retry-reason']);
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) {
    if (!flags.has(argv[i]) || !argv[i + 1]) throw new Error(`Invalid argument: ${argv[i]}`);
    args[argv[i]] = argv[i + 1];
  }
  for (const flag of ['--rubric', '--input', '--out', '--model']) if (!args[flag]) throw new Error(`Missing ${flag}`);
  const apiKey = String(process.env.OPENAI_API_KEY ?? '').trim();
  if (!apiKey) throw new Error('OPENAI_API_KEY is missing.');
  const rubric = readFileSync(args['--rubric'], 'utf8');
  const input = JSON.parse(readFileSync(args['--input'], 'utf8'));
  const userPrompt = buildUserPrompt(input, {
    retryNote: args['--retry-note'] ? readFileSync(args['--retry-note'], 'utf8') : null,
    retryReason: args['--retry-reason'] ?? 'PROOF_OF_WORK_FAILED',
  });
  const combined = `${rubric}\n\n${userPrompt}`;
  const promptMode = String(process.env.EVAL_PROMPT_MODE ?? '').trim().toLowerCase() || 'split';
  const useSplit = promptMode !== 'combined';
  const ledger = process.env.EVAL_COST_LEDGER;
  if (!ledger) throw new Error('EVAL_COST_LEDGER is required for the spending limit.');
  const spent = existsSync(ledger) ? Number(readFileSync(ledger, 'utf8')) : 0;
  if (!Number.isFinite(spent) || spent < 0) throw new Error('Invalid cost ledger.');
  const budget = Number(process.env.EVAL_BUDGET_USD ?? 10);
  const maxOutputTokens = 32768;
  const model = args['--model'];
  const reasoning = reviewReasoning(model, process.env.EVAL_REASONING_PROFILE || 'high');
  const reserve = reserveCost(model, combined, maxOutputTokens, spent, budget);
  writeFileSync(ledger, String(spent + reserve));
  const startedAt = Date.now();
  let result;
  try {
    result = await requestOpenAiReviewWithUsage({
      prompt: useSplit ? userPrompt : combined,
      systemPrompt: useSplit ? rubric : null,
      apiKey,
      model,
      maxOutputTokens,
      reasoning,
      cacheKey: useSplit ? 'ifc-lite-review-eval-v1' : null,
    });
  } catch (error) {
    const cost = costRecord(model, error?.usage);
    writeFileSync(ledger, String(spent + (cost.costUsd ?? reserve)));
    appendTelemetry(`${args['--out']}.telemetry.jsonl`, {
      model, pr: input.pr, answered: false, elapsedMs: Date.now() - startedAt,
      maxOutputTokens, reasoning, promptMode, usage: error?.usage ?? null,
      finishReason: error?.finishReason ?? null, ...cost,
    });
    throw error;
  }
  const cost = costRecord(model, result.usage);
  const costUsd = cost.costUsd;
  const charged = costUsd ?? reserve;
  writeFileSync(ledger, String(spent + charged));
  appendTelemetry(`${args['--out']}.telemetry.jsonl`, {
    model, pr: input.pr, answered: true, finishReason: result.finishReason, elapsedMs: Date.now() - startedAt,
    maxOutputTokens, reasoning, promptMode, usage: result.usage, costUsd: charged,
    costSource: costUsd === null ? 'reserved' : cost.costSource,
  });
  writeFileSync(args['--out'], result.text);
}

if (process.argv[1]?.endsWith('openai-eval-reviewer.mjs')) main().catch((error) => {
  console.error(error.message); process.exitCode = 1;
});
