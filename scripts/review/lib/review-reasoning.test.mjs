/* SPDX-License-Identifier: MPL-2.0 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewReasoning } from './review-reasoning.mjs';
import { requestOpenRouterReviewWithUsage } from '../openrouter-reviewer.mjs';
import { estimateCostUsd } from './review-cost.mjs';

test('cheap and balanced profiles use supported settings and preserve high reasoning for strong seats under cheap-defaults', () => {
  assert.deepEqual(reviewReasoning('openai/gpt-6-luna', 'cheap-defaults'), { effort: 'medium' });
  assert.deepEqual(reviewReasoning('gpt-6-luna', 'cheap-defaults'), { effort: 'medium' });
  assert.deepEqual(reviewReasoning('anthropic/claude-haiku-5.5', 'cheap-defaults'), { effort: 'medium' });
  assert.deepEqual(reviewReasoning('deepseek/deepseek-v4.1-flash-1017', 'cheap-defaults'), { effort: 'medium' });
  assert.deepEqual(reviewReasoning('qwen/qwen4-35b-a3b', 'cheap-defaults'), { effort: 'medium' });
  assert.deepEqual(reviewReasoning('google/gemini-3.5-flash-lite', 'cheap-defaults'), { effort: 'minimal' });
  assert.deepEqual(reviewReasoning('deepseek/deepseek-v4-flash', 'cheap-defaults'), { enabled: false });
  assert.deepEqual(reviewReasoning('openai/gpt-6.1-sol', 'cheap-defaults'), { effort: 'high' });
  assert.deepEqual(reviewReasoning('openai/gpt-6.2-sol', 'cheap-defaults'), { effort: 'high' });
  assert.deepEqual(reviewReasoning('anthropic/claude-opus-5.5', 'cheap-defaults'), { effort: 'high' });
  assert.deepEqual(reviewReasoning('anthropic/claude-opus-5.5', 'balanced'), { effort: 'medium' });
  assert.deepEqual(reviewReasoning('gpt-6.2-sol', 'balanced'), { effort: 'medium' });
  assert.deepEqual(reviewReasoning('openai/gpt-6-luna', 'judge'), { effort: 'low' });
  assert.deepEqual(reviewReasoning('anthropic/claude-haiku-5.5', 'judge'), { effort: 'low' });
  assert.deepEqual(reviewReasoning('deepseek/deepseek-v4-flash', 'judge'), { enabled: false });
  assert.deepEqual(reviewReasoning('google/gemini-3.5-flash-lite', 'judge'), { effort: 'minimal' });
  assert.deepEqual(reviewReasoning('openai/gpt-6-luna'), { effort: 'high' });
  assert.throws(() => reviewReasoning('openai/gpt-6-luna', 'low'), /Unknown review reasoning profile/);
});

test('the request carries disabled reasoning without an incompatible effort field', async () => {
  let sent;
  await requestOpenRouterReviewWithUsage({ prompt: 'p', apiKey: 'k', model: 'deepseek/deepseek-v4-flash', reasoning: reviewReasoning('deepseek/deepseek-v4-flash', 'cheap-defaults'),
    fetchImpl: async (_url, init) => {
      sent = JSON.parse(init.body);
      return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: 'answer' } }] }) };
    },
  });
  assert.deepEqual(sent.reasoning, { enabled: false });
  assert.equal(sent.max_tokens, 32768);
});

test('OpenRouter splits systemPrompt with Anthropic cache_control and plain string for other providers', async () => {
  const sentBodies = [];
  const fakeFetch = async (_url, init) => {
    sentBodies.push(JSON.parse(init.body));
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: 'ok' } }] }) };
  };
  await requestOpenRouterReviewWithUsage({ prompt: 'diff', systemPrompt: 'rubric', apiKey: 'k', model: 'anthropic/claude-opus-5.5', fetchImpl: fakeFetch });
  await requestOpenRouterReviewWithUsage({ prompt: 'diff', systemPrompt: 'rubric', apiKey: 'k', model: 'openai/gpt-6.2-sol', fetchImpl: fakeFetch });
  assert.deepEqual(sentBodies[0].messages, [
    { role: 'system', content: [{ type: 'text', text: 'rubric', cache_control: { type: 'ephemeral' } }] },
    { role: 'user', content: 'diff' },
  ]);
  assert.deepEqual(sentBodies[1].messages, [
    { role: 'system', content: 'rubric' },
    { role: 'user', content: 'diff' },
  ]);
});

test('estimateCostUsd supports direct OpenAI Responses usage, cached reads, and cache-write charges', () => {
  const readCost = estimateCostUsd('gpt-6.2-sol', {
    input_tokens: 100_000,
    output_tokens: 10_000,
    input_tokens_details: { cached_tokens: 80_000 },
  });
  // 20k uncached * $2/M + 80k cached * $0.10/M + 10k out * $10/M = 0.04 + 0.008 + 0.10 = 0.148
  assert.ok(Math.abs(readCost - 0.148) < 1e-9, `expected 0.148, got ${readCost}`);

  const writeCost = estimateCostUsd('gpt-6.1-terra', {
    input_tokens: 12_000,
    output_tokens: 100,
    input_tokens_details: { cached_tokens: 0, cache_write_tokens: 12_000 },
  });
  // 12k cache_write * $1.25/M + 100 out * $5/M = 0.015 + 0.0005 = 0.0155
  assert.ok(Math.abs(writeCost - 0.0155) < 1e-9, `expected 0.0155, got ${writeCost}`);

  const orWriteCost = estimateCostUsd('openai/gpt-6.1-terra', {
    prompt_tokens: 100_000,
    completion_tokens: 0,
    prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 100_000 },
  });
  // 100k cache_write * $1.25/M = 0.125
  assert.ok(Math.abs(orWriteCost - 0.125) < 1e-9, `expected 0.125, got ${orWriteCost}`);
});
