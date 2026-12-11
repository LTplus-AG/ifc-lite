/* SPDX-License-Identifier: MPL-2.0 */
// OpenRouter & OpenAI model metadata checked 2026-12-10.
// DeepSeek v4 Flash accepts only high/xhigh effort, so cheap-defaults disables
// its optional reasoning. Newer cheap seats (gpt-6-luna, claude-haiku-5.5,
// deepseek-v4.1-flash-1017, qwen4-35b-a3b) support medium effort cleanly.
// Strong seats retain high reasoning in `high` and `cheap-defaults`, and use
// medium reasoning in `balanced` (for cost/latency comparison vs `high`).
export const VALID_CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export function normalizeClaudeEffort(raw, fallback = 'high') {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return fallback;
  if (!VALID_CLAUDE_EFFORTS.has(value)) {
    throw new Error(`Unknown Claude CLI effort level: ${value}`);
  }
  return value;
}

export function reviewReasoning(model, profile = 'high') {
  if (!['high', 'cheap-defaults', 'balanced', 'judge'].includes(profile)) {
    throw new Error(`Unknown review reasoning profile: ${profile}`);
  }
  if (profile === 'judge') {
    if (model === 'deepseek/deepseek-v4-flash') return { enabled: false };
    if (model === 'google/gemini-3.5-flash-lite') return { effort: 'minimal' };
    return { effort: 'low' };
  }
  if (profile === 'cheap-defaults' || profile === 'balanced') {
    if (model === 'openai/gpt-6-luna' || model === 'gpt-6-luna') return { effort: 'medium' };
    if (model === 'anthropic/claude-haiku-5.5') return { effort: 'medium' };
    if (model === 'deepseek/deepseek-v4.1-flash-1017') return { effort: 'medium' };
    if (model === 'qwen/qwen4-35b-a3b') return { effort: 'medium' };
    if (model === 'google/gemini-3.5-flash-lite') return { effort: 'minimal' };
    if (model === 'deepseek/deepseek-v4-flash') return { enabled: false };
    if (profile === 'balanced') return { effort: 'medium' };
  }
  return { effort: 'high' };
}
