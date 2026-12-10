#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { readStdinUtf8 } from '../lib/read-stdin.mjs';
import { buildOpenAiInput, MAX_CLI_SYSTEM_PROMPT_BYTES } from './lib/prompt-parts.mjs';
import { appendTelemetry, costRecord } from './lib/review-telemetry.mjs';
import { redactSecrets } from './lib/redact-secrets.mjs';

// Measured 2026-12-10 on the 18-case corpus (TypeSafe semantic matcher):
// gpt-6.1-terra (high) 8/15 @ $0.048/PR vs gpt-6.2-sol (high) 7/15 @ $0.083/PR
// and gpt-6-sol (high) 6/15 @ $0.098/PR. Overridable via OPENAI_REVIEW_MODEL.
export const OPENAI_REVIEW_MODEL = 'gpt-6.1-terra';
export const OPENAI_JUDGE_MODEL = 'gpt-6-luna';

/**
 * Shared timeout default with OpenRouter (#4981 finding-4). `resolveProviderFallbacks`
 * passes the judge's shorter budget (120000ms) to both providers alike.
 */
export const OPENAI_TIMEOUT_MS_DEFAULT = 300_000;

export function responseText(response) {
  if (typeof response?.output_text === 'string' && response.output_text.trim()) {
    return response.output_text.trim();
  }
  return (response?.output ?? [])
    .flatMap((item) => item?.type === 'message' ? item.content ?? [] : [])
    .filter((part) => part?.type === 'output_text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
    .trim();
}

export class OpenAiReviewError extends Error {
  constructor(message, { usage = null, finishReason = null } = {}) {
    super(message);
    this.usage = usage;
    this.finishReason = finishReason;
  }
}

export async function requestOpenAiReviewWithUsage({
  prompt,
  systemPrompt = null,
  apiKey,
  model = OPENAI_REVIEW_MODEL,
  reasoning = { effort: 'high' },
  maxOutputTokens = 32768,
  cacheKey = null,
  fetchImpl = fetch,
  timeoutMs = OPENAI_TIMEOUT_MS_DEFAULT,
}) {
  const payload = {
    model,
    input: buildOpenAiInput({ prompt, systemPrompt }),
    store: false,
    tools: [],
    max_output_tokens: maxOutputTokens,
    ...(reasoning && reasoning.enabled !== false ? { reasoning } : {}),
    ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
  };
  const response = await fetchImpl('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.text();
  let parsed;
  try { parsed = JSON.parse(body); } catch { parsed = null; }
  if (!response.ok) {
    const detail = redactSecrets(String(parsed?.error?.message ?? body ?? '(empty)').slice(0, 2000));
    throw new OpenAiReviewError(`OpenAI Responses API returned HTTP ${response.status}: ${detail}`, { usage: parsed?.usage ?? null });
  }
  const metadata = {
    usage: parsed?.usage ?? null,
    finishReason: parsed?.status ?? null,
    model: parsed?.model ?? model,
  };
  if (parsed?.status !== 'completed') {
    throw new OpenAiReviewError(`OpenAI response did not complete (status=${parsed?.status ?? 'missing'}).`, metadata);
  }
  const text = responseText(parsed);
  if (!text) throw new OpenAiReviewError('OpenAI response completed without output text.', metadata);
  return { text, ...metadata };
}

export async function requestOpenAiReview(opts) {
  const { text } = await requestOpenAiReviewWithUsage(opts);
  return text;
}

/**
 * Run async fetch in an isolated child while the Claude CLI path stays
 * synchronous. `timeoutMs` bounds the fetch INSIDE the child; the `spawnSync`
 * `timeout` is the parent-side backstop for any hang below `fetch`.
 */
export function runOpenAiFallback({
  prompt,
  systemPrompt = null,
  apiKey,
  model = OPENAI_REVIEW_MODEL,
  reasoning = { effort: 'high' },
  cacheKey = null,
  spawn = spawnSync,
  timeoutMs = OPENAI_TIMEOUT_MS_DEFAULT,
}) {
  const childTimeoutMs = timeoutMs + 30_000;
  const passSys = typeof systemPrompt === 'string' && systemPrompt.length > 0 && Buffer.byteLength(systemPrompt, 'utf8') <= MAX_CLI_SYSTEM_PROMPT_BYTES;
  const stdinPrompt = passSys || !systemPrompt ? prompt : `${systemPrompt}\n\n${prompt}`;
  const childEnv = {
    ...process.env,
    OPENAI_API_KEY: apiKey,
    OPENAI_TIMEOUT_MS: String(timeoutMs),
    OPENAI_MODEL: model,
    ...(reasoning ? { OPENAI_REASONING_JSON: JSON.stringify(reasoning) } : {}),
    ...(cacheKey ? { OPENAI_PROMPT_CACHE_KEY: cacheKey } : {}),
    ...(passSys ? { REVIEW_SYSTEM_PROMPT: systemPrompt } : {}),
  };
  if (!passSys) delete childEnv.REVIEW_SYSTEM_PROMPT;
  if (!cacheKey) delete childEnv.OPENAI_PROMPT_CACHE_KEY;
  if (!reasoning) delete childEnv.OPENAI_REASONING_JSON;
  const result = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    input: stdinPrompt,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: childTimeoutMs,
    env: childEnv,
  });
  if (result.error) throw new Error(`Could not spawn OpenAI fallback: ${result.error.message}`);
  if (result.signal) {
    throw new Error(`OpenAI fallback was killed by signal ${result.signal} after exceeding its ${childTimeoutMs}ms budget.`);
  }
  const stderr = String(result.stderr ?? '');
  if (result.status !== 0) {
    throw new Error(`OpenAI fallback exited ${result.status}: ${stderr.trim() || '(empty)'}`);
  }
  const text = String(result.stdout ?? '').trim();
  if (!text) throw new Error('OpenAI fallback exited 0 without output text.');
  const modelUsed = stderr.match(/^MODEL_USED:(\S+)$/m)?.[1];
  return modelUsed ? { text, model: modelUsed } : text;
}

if (isMainEntry(import.meta.url)) {
  const startedAt = Date.now();
  const model = String(process.env.OPENAI_MODEL ?? '').trim() || OPENAI_REVIEW_MODEL;
  const reasoning = process.env.OPENAI_REASONING_JSON ? JSON.parse(process.env.OPENAI_REASONING_JSON) : { effort: 'high' };
  const cacheKey = String(process.env.OPENAI_PROMPT_CACHE_KEY ?? '').trim() || null;
  const systemPrompt = process.env.REVIEW_SYSTEM_PROMPT || null;
  try {
    const apiKey = String(process.env.OPENAI_API_KEY ?? '').trim();
    if (!apiKey) throw new Error('OPENAI_API_KEY is missing.');
    const envTimeout = Number(process.env.OPENAI_TIMEOUT_MS);
    const timeoutMs = Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : OPENAI_TIMEOUT_MS_DEFAULT;
    const answer = await requestOpenAiReviewWithUsage({
      prompt: readStdinUtf8(),
      systemPrompt,
      apiKey,
      model,
      reasoning,
      cacheKey,
      timeoutMs,
    });
    if (process.env.OPENROUTER_TELEMETRY_PATH) {
      appendTelemetry(process.env.OPENROUTER_TELEMETRY_PATH, {
        provider: 'openai-fallback',
        calls: [{
          model,
          answered: true,
          elapsedMs: Date.now() - startedAt,
          reasoning,
          usage: answer.usage,
          finishReason: answer.finishReason,
          ...costRecord(model, answer.usage),
        }],
      });
    }
    process.stderr.write(`MODEL_USED:${model}\n`);
    process.stdout.write(answer.text);
  } catch (error) {
    if (process.env.OPENROUTER_TELEMETRY_PATH) {
      appendTelemetry(process.env.OPENROUTER_TELEMETRY_PATH, {
        provider: 'openai-fallback',
        calls: [{
          model,
          answered: false,
          elapsedMs: Date.now() - startedAt,
          reasoning,
          usage: error?.usage ?? null,
          finishReason: error?.finishReason ?? null,
          ...costRecord(model, error?.usage),
        }],
      });
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
