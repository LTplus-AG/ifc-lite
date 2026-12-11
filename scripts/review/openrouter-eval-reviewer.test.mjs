/* SPDX-License-Identifier: MPL-2.0 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { reserveCost } from './openrouter-eval-reviewer.mjs';
import { requestOpenRouterReviewWithUsage, requestOpenRouterReviewChain, OPENROUTER_JUDGE_MODELS_DEFAULT, OPENROUTER_REVIEW_MODELS_DEFAULT } from './openrouter-reviewer.mjs';
import { requestOpenAiReview, OPENAI_REVIEW_MODEL } from './openai-reviewer.mjs';
import { resolveProviderFallbacks } from './provider-fallbacks.mjs';

test('evaluation reserves input bytes and maximum completion before spending', () => {
  assert.equal(reserveCost('openai/gpt-6.1-sol', 'abc', 100, 0, 1), (3 * 2 + 100 * 10) / 1e6);
  assert.equal(reserveCost('gpt-6.2-sol', 'abc', 100, 0, 1), (3 * 2 + 100 * 10) / 1e6);
  assert.equal(reserveCost('anthropic/claude-haiku-5.5', 'abc', 100, 0, 1), (3 * 0.1 + 100 * 0.5) / 1e6);
  assert.equal(reserveCost('google/gemini-4-neon', 'abc', 100, 0, 1), (3 * 3 + 100 * 15) / 1e6);
  assert.throws(() => reserveCost('anthropic/claude-opus-5.5', 'abc', 32768, 2.9, 3), /budget exhausted/);
  assert.throws(() => reserveCost('unknown', 'abc', 100, 0, 3), /Known model pricing/);
  for (const budget of [0, -1, NaN, Infinity]) assert.throws(() => reserveCost('openai/gpt-6.1-sol', '', 100, 0, budget), /positive finite/);
});

test('evaluation can bound completion while retaining the production prompt and reasoning effort', async () => {
  let sent;
  await requestOpenRouterReviewWithUsage({ prompt: 'review this', apiKey: 'k', model: 'openai/gpt-6.1-sol', maxTokens: 8192,
    fetchImpl: async (_url, init) => {
      sent = JSON.parse(init.body);
      return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: 'answer' } }] }) };
    },
  });
  assert.equal(sent.max_tokens, 8192);
  assert.deepEqual(sent.messages, [{ role: 'user', content: 'review this' }]);
  assert.equal(sent.reasoning.effort, 'high');
});

test('OpenAI Responses API places static systemPrompt in leading developer input item with prompt_cache_key', async () => {
  let sent;
  const text = await requestOpenAiReview({
    prompt: 'diff payload',
    systemPrompt: 'static rubric',
    apiKey: 'sk-test',
    cacheKey: 'ifc-lite-review-v1',
    fetchImpl: async (_url, init) => {
      sent = JSON.parse(init.body);
      return { ok: true, text: async () => JSON.stringify({ status: 'completed', output_text: '{"verdict":"clean"}' }) };
    },
  });
  assert.equal(text, '{"verdict":"clean"}');
  assert.equal(sent.model, OPENAI_REVIEW_MODEL);
  assert.equal(sent.prompt_cache_key, 'ifc-lite-review-v1');
  assert.equal(sent.instructions, undefined, 'GPT-6.2+ bills top-level instructions uncached; use leading developer input item');
  assert.deepEqual(sent.input, [
    { role: 'developer', content: 'static rubric' },
    { role: 'user', content: 'diff payload' },
  ]);
});

test('default model chains use upgraded Terra / Sonnet 5.5 / Haiku 5.5 within 3-model timeout budget and judge OpenAI fallback uses cheap model', () => {
  assert.equal(OPENAI_REVIEW_MODEL, 'gpt-6.1-terra');
  assert.ok(OPENROUTER_JUDGE_MODELS_DEFAULT.includes('anthropic/claude-haiku-5.5'));
  assert.equal(OPENROUTER_REVIEW_MODELS_DEFAULT.length, 3, '3 * 300s + 30s must stay under the 20-minute workflow timeout');
  assert.ok(OPENROUTER_REVIEW_MODELS_DEFAULT.includes('openai/gpt-6.1-terra'));
  assert.ok(OPENROUTER_REVIEW_MODELS_DEFAULT.includes('anthropic/claude-sonnet-5.5'));
  let seenEnv = null;
  const providers = resolveProviderFallbacks({ OPENAI_API_KEY: 'sk-test' }, {
    openRouterTimeoutMsDefault: 120_000,
    openAiDefaultModel: 'gpt-6-luna',
    openAiReasoning: { effort: 'low' },
    cacheKey: 'ifc-lite-judge-v1',
    spawn: (_cmd, _args, opts) => {
      seenEnv = opts.env;
      return { status: 0, stdout: '{"verdicts":[],"end":"ifc-lite-judge-v1"}', stderr: 'MODEL_USED:gpt-6-luna\n' };
    },
  });
  assert.equal(providers.length, 1);
  assert.equal(providers[0].supportsSystemPrompt, true);
  providers[0].run('findings payload', { systemPrompt: 'judge rubric' });
  assert.equal(seenEnv.OPENAI_MODEL, 'gpt-6-luna');
  assert.equal(seenEnv.OPENAI_TIMEOUT_MS, '120000');
  assert.equal(seenEnv.OPENAI_PROMPT_CACHE_KEY, 'ifc-lite-judge-v1');
  assert.equal(seenEnv.REVIEW_SYSTEM_PROMPT, 'judge rubric');
  assert.deepEqual(JSON.parse(seenEnv.OPENAI_REASONING_JSON), { effort: 'low' });
});

test('OpenRouter judge chain resolves per-model reasoning (never sends unsupported low to deepseek-v4-flash)', async () => {
  const sent = [];
  const res = await requestOpenRouterReviewChain({
    prompt: 'findings',
    systemPrompt: 'judge rubric',
    apiKey: 'k',
    models: ['deepseek/deepseek-v4-flash', 'openai/gpt-6-luna'],
    reasoningProfile: 'judge',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      sent.push({ model: body.model, reasoning: body.reasoning });
      if (body.model === 'deepseek/deepseek-v4-flash') {
        return { ok: false, status: 503, text: async () => 'upstream busy' };
      }
      return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: '{"verdicts":[],"end":"ifc-lite-judge-v1"}' } }] }) };
    },
  });
  assert.equal(res.model, 'openai/gpt-6-luna');
  assert.deepEqual(sent, [
    { model: 'deepseek/deepseek-v4-flash', reasoning: { enabled: false } },
    { model: 'openai/gpt-6-luna', reasoning: { effort: 'low' } },
  ]);
});
