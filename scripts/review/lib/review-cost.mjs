/* SPDX-License-Identifier: MPL-2.0 */
// Fallback rates checked against OpenRouter /api/v1/models on 2026-12-10.
/**
 * USD per MILLION tokens, { in, out, cacheRead? }. Static fallback pricing
 * keeps the review lane independent of a pricing API. Extend this table, never
 * invent a price for a model absent from it -- `estimateCostUsd` returns `null`
 * rather than guess.
 */
export const MODEL_PRICES_PER_MTOK = {
  // OpenAI (OpenRouter IDs; direct OpenAI IDs resolve via `resolveModelPrice`)
  'openai/gpt-6.2-astra': { in: 8.00, out: 40.00, cacheRead: 0.40, cacheWrite: 10.00 },
  'openai/gpt-6.2-sol': { in: 2.00, out: 10.00, cacheRead: 0.10, cacheWrite: 2.50 },
  'openai/gpt-6.1-sol': { in: 2.00, out: 10.00, cacheRead: 0.10, cacheWrite: 2.50 },
  'openai/gpt-6.1-terra': { in: 1.00, out: 5.00, cacheRead: 0.05, cacheWrite: 1.25 },
  'openai/gpt-6-sol': { in: 2.00, out: 10.00, cacheRead: 0.20, cacheWrite: 2.50 },
  'openai/gpt-6-luna': { in: 0.10, out: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  'openai/gpt-5.6-sol': { in: 5.50, out: 33.00, cacheRead: 0.55, cacheWrite: 6.875 },
  'openai/gpt-5.6-luna': { in: 0.20, out: 1.20, cacheRead: 0.02, cacheWrite: 0.25 },
  'openai/gpt-5.4-nano': { in: 0.20, out: 1.25, cacheRead: 0.02 },
  // Anthropic
  'anthropic/claude-fable-5.2': { in: 8.00, out: 40.00, cacheRead: 0.20 },
  'anthropic/claude-opus-5.5': { in: 4.00, out: 20.00, cacheRead: 0.20 },
  'anthropic/claude-sonnet-5.5': { in: 2.00, out: 10.00, cacheRead: 0.10 },
  'anthropic/claude-sonnet-5': { in: 2.00, out: 10.00, cacheRead: 0.20 },
  'anthropic/claude-haiku-5.5': { in: 0.10, out: 0.50, cacheRead: 0.01 },
  'anthropic/claude-haiku-4.5': { in: 1.00, out: 5.00, cacheRead: 0.10 },
  // Google
  'google/gemini-4-carbon': { in: 4.00, out: 20.00, cacheRead: 0.20 },
  'google/gemini-4-neon': { in: 3.00, out: 15.00, cacheRead: 0.15 },
  'google/gemini-4-hydrogen': { in: 1.50, out: 7.50, cacheRead: 0.075 },
  'google/gemini-3.8-flash': { in: 0.825, out: 4.125, cacheRead: 0.0825 },
  'google/gemini-3.5-flash-lite': { in: 0.30, out: 2.50, cacheRead: 0.03 },
  // DeepSeek / open-weight
  'deepseek/deepseek-v4.1-flash-1017': { in: 0.045, out: 0.25, cacheRead: 0.0025 },
  'deepseek/deepseek-v4.1-flash': { in: 0.12, out: 0.48, cacheRead: 0.0024 },
  'deepseek/deepseek-v4-flash': { in: 0.09, out: 0.18, cacheRead: 0.018 },
  'qwen/qwen4-35b-a3b': { in: 0.024, out: 0.144, cacheRead: 0.0012 },
  'qwen/qwen4-max': { in: 1.425, out: 4.275, cacheRead: 0.0713 },
  'z-ai/glm-5.4': { in: 1.40, out: 4.40, cacheRead: 0.26 },
  'minimax/minimax-m4': { in: 0.80, out: 3.10, cacheRead: 0.05 },
  'minimax/minimax-m3.1-flash': { in: 0.075, out: 0.30, cacheRead: 0.0075 },
};

/** Resolve either an OpenRouter-prefixed id (`openai/gpt-6.2-sol`) or a direct OpenAI id (`gpt-6.2-sol`). */
export function resolveModelPrice(model) {
  if (!model || typeof model !== 'string') return null;
  if (MODEL_PRICES_PER_MTOK[model]) return MODEL_PRICES_PER_MTOK[model];
  if (!model.includes('/')) {
    const prefixed = `openai/${model}`;
    if (MODEL_PRICES_PER_MTOK[prefixed]) return MODEL_PRICES_PER_MTOK[prefixed];
  }
  return null;
}

/** @returns {number|null} USD, or null when the model or the usage field is unknown. */
export function estimateCostUsd(model, usage) {
  // OpenRouter's actual charge includes cached and reasoning tokens and routing.
  if (typeof usage?.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) return usage.cost;
  const price = resolveModelPrice(model);
  if (!price || !usage) return null;
  const rawIn = usage.prompt_tokens ?? usage.input_tokens;
  const rawOut = usage.completion_tokens ?? usage.output_tokens;
  if (rawIn == null && rawOut == null) return null;
  const promptTok = Number(rawIn ?? 0);
  const completionTok = Number(rawOut ?? 0);
  if (![promptTok, completionTok].every((n) => Number.isFinite(n) && n >= 0)) return null;
  const rawCached = usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens ?? 0;
  const cachedTok = Number.isFinite(Number(rawCached)) && Number(rawCached) > 0
    ? Math.min(promptTok, Number(rawCached))
    : 0;
  const rawCacheWrite = usage.prompt_tokens_details?.cache_write_tokens ?? usage.input_tokens_details?.cache_write_tokens ?? 0;
  const cacheWriteTok = Number.isFinite(Number(rawCacheWrite)) && Number(rawCacheWrite) > 0
    ? Math.min(promptTok - cachedTok, Number(rawCacheWrite))
    : 0;
  const uncachedTok = promptTok - cachedTok - cacheWriteTok;
  const cacheReadRate = typeof price.cacheRead === 'number' ? price.cacheRead : price.in;
  const cacheWriteRate = typeof price.cacheWrite === 'number' ? price.cacheWrite : price.in;
  return (
    (uncachedTok / 1e6) * price.in +
    (cachedTok / 1e6) * cacheReadRate +
    (cacheWriteTok / 1e6) * cacheWriteRate +
    (completionTok / 1e6) * price.out
  );
}
