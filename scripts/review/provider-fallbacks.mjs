/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ONE shared builder for the independent-provider chain, used by both
 * run-reviewer.mjs and run-judge.mjs.
 *
 * ORDER: OpenRouter first (itself a chain of models, see openrouter-reviewer.mjs),
 * then direct OpenAI. Reviewer and judge pass their own model env vars, defaults,
 * reasoning settings, and cache keys so the judge does not accidentally spend
 * flagship high-reasoning tokens on a keep/drop filter.
 */

import {
  runOpenRouterFallback, resolveModelChain, resolveTimeoutMs,
  OPENROUTER_REVIEW_MODELS_DEFAULT, OPENROUTER_TIMEOUT_MS_DEFAULT,
} from './openrouter-reviewer.mjs';
import { runOpenAiFallback, OPENAI_REVIEW_MODEL } from './openai-reviewer.mjs';

export function resolveProviderFallbacks(env, {
  openRouterModelsEnvVar = 'OPENROUTER_REVIEW_MODELS',
  openRouterModelEnvVar = 'OPENROUTER_REVIEW_MODEL',
  openRouterDefaultModels = OPENROUTER_REVIEW_MODELS_DEFAULT,
  openRouterTimeoutMsDefault = OPENROUTER_TIMEOUT_MS_DEFAULT,
  openRouterReasoningProfile = null,
  openAiModelEnvVar = 'OPENAI_REVIEW_MODEL',
  openAiDefaultModel = OPENAI_REVIEW_MODEL,
  openAiReasoning = { effort: 'high' },
  cacheKey = null,
  spawn = undefined,
} = {}) {
  const providers = [];
  const timeoutMs = resolveTimeoutMs(env.OPENROUTER_TIMEOUT_MS, openRouterTimeoutMsDefault);
  const openRouterKey = String(env.OPENROUTER_API_KEY ?? '').trim();
  if (openRouterKey) {
    const models = resolveModelChain({
      modelsRaw: env[openRouterModelsEnvVar],
      modelRaw: env[openRouterModelEnvVar],
      defaults: openRouterDefaultModels,
    });
    providers.push({
      label: 'openrouter-fallback',
      supportsSystemPrompt: true,
      run: (prompt, opts = {}) => runOpenRouterFallback({
        prompt,
        systemPrompt: opts.systemPrompt ?? null,
        apiKey: openRouterKey,
        models,
        timeoutMs,
        reasoningProfile: openRouterReasoningProfile,
        ...(spawn ? { spawn } : {}),
      }),
    });
  }
  const openAiKey = String(env.OPENAI_API_KEY ?? '').trim();
  if (openAiKey) {
    const model = String(env[openAiModelEnvVar] ?? '').trim() || openAiDefaultModel;
    providers.push({
      label: 'openai-fallback',
      supportsSystemPrompt: true,
      run: (prompt, opts = {}) => runOpenAiFallback({
        prompt,
        systemPrompt: opts.systemPrompt ?? null,
        apiKey: openAiKey,
        model,
        reasoning: openAiReasoning,
        cacheKey,
        timeoutMs,
        ...(spawn ? { spawn } : {}),
      }),
    });
  }
  return providers;
}

/** The "provider fallback:" log line, shared so the two callers say the same thing the same way. */
export function describeProviderFallbacks(providers) {
  if (providers.length === 0) {
    return 'provider fallback: NOT configured (set OPENROUTER_API_KEY or OPENAI_API_KEY).';
  }
  return `provider fallback: configured (${providers.map((p) => p.label).join(' then ')}).`;
}
