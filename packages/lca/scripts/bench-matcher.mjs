/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Score a matcher on test/fixtures/match-benchmark.json against its pinned
 * KBOB edition from lcadata.ch. Requires network access and `pnpm build` first.
 *
 *   node scripts/bench-matcher.mjs                 # lexical only
 *   IFC_LITE_AI_MODEL=... IFC_LITE_AI_API_KEY=... node scripts/bench-matcher.mjs --model
 *
 * The model run uses the same IFC_LITE_AI_* variables as the CLI (default
 * base URL: OpenRouter) and spends one request per benchmark name.
 */

import { readFileSync } from 'node:fs';

const unknown = process.argv.slice(2).filter((arg) => arg !== '--model');
if (unknown.length > 0) {
  console.error(`unknown argument ${unknown.join(' ')}; usage: node scripts/bench-matcher.mjs [--model]`);
  process.exit(1);
}

// Imported after the argument check, so a bad argument fails even without a build.
const { createRootBudget } = await import('@ifc-lite/ai');
const { chatCompletionsTransport, flowAiConfig } = await import('@ifc-lite/ai/chat-completions');
const { lexicalMatcher, lcadataSource } = await import('../dist/index.js');
const { modelMatcher } = await import('../dist/model-matcher.js');
const { scoreBenchmark } = await import('../test/fixtures/score-benchmark.mjs');

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const bench = read('../test/fixtures/match-benchmark.json');

function matcherFromArgs() {
  if (!process.argv.includes('--model')) return { label: 'lexical', matcher: lexicalMatcher };
  const config = flowAiConfig(process.env);
  if (!config) throw new Error('--model needs IFC_LITE_AI_MODEL and IFC_LITE_AI_API_KEY');
  const n = bench.cases.length + bench.holdout.length;
  const budget = createRootBudget({ maxRequests: n, maxOutputTokens: n * 1024 });
  return { label: `model ${config.model}`, matcher: modelMatcher({ model: config.model, transport: chatCompletionsTransport(config), budget }) };
}

const { label, matcher } = matcherFromArgs();
const kbob = await lcadataSource({ version: bench.dataset }).load();
for (const set of ['cases', 'holdout']) {
  // Four at a time: polite to rate limits.
  const r = await scoreBenchmark(matcher, kbob, bench[set], 4);
  console.log(`${label} ${set}: top-1 ${r.top1}/${r.n}, top-3 ${r.top3}/${r.n}`);
  for (const m of r.misses) console.log(`  ${m}`);
}
