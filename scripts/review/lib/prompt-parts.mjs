/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Shared prompt-framing and provider-payload helpers for the review lane.
 *
 * Keeping the trusted rubric in the system/developer channel and the fenced
 * untrusted diff in the user channel gives two wins:
 *   1. Prompt caching: Anthropic via OpenRouter requires explicit
 *      `cache_control: { type: 'ephemeral' }` on the static prefix; OpenAI
 *      GPT-6.2 Responses API caches a leading `developer` item in `input`
 *      (whereas top-level `instructions` is appended after `input` and billed
 *      uncached on GPT-6.2+); Claude CLI `--system-prompt` drops the ~15k-token
 *      default coding-agent prompt and caches the rubric cleanly.
 *   2. Instruction hierarchy: untrusted PR bytes stay in the user turn only.
 */

export const MAX_CLI_SYSTEM_PROMPT_BYTES = 65_536;

/**
 * Build OpenRouter Chat Completions `messages`.
 * Anthropic models get an explicit ephemeral cache breakpoint on the system
 * rubric; other providers get a plain string system message (universally
 * supported and eligible for automatic prefix caching).
 */
export function buildOpenRouterMessages({ prompt, systemPrompt = null, model = '' }) {
  if (!systemPrompt) return [{ role: 'user', content: prompt }];
  const systemContent = String(model).startsWith('anthropic/')
    ? [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }]
    : systemPrompt;
  return [
    { role: 'system', content: systemContent },
    { role: 'user', content: prompt },
  ];
}

/**
 * Build OpenAI Responses API `input` following the GPT-6.2 caching rule:
 * static rubric in a leading `developer` message inside `input` (NOT top-level
 * `instructions`, which GPT-6.2 appends after `input` and bills uncached).
 */
export function buildOpenAiInput({ prompt, systemPrompt = null }) {
  if (!systemPrompt) return prompt;
  return [
    { role: 'developer', content: systemPrompt },
    { role: 'user', content: prompt },
  ];
}

/**
 * Build the headless Claude Code CLI argument list (verified on v2.1.341).
 * `--tools ""` removes every built-in tool from the model's tool schema (closing
 * the `stop_reason: "tool_use"` -> `CLI_SILENT_EXIT` failure mode measured on
 * v2.1.278 when new tools bypassed the deny-list). `--disallowedTools` stays as
 * defence in depth. `--system-prompt` strips the ~15k-token default coding-agent
 * prompt and keeps the rubric in the trusted system channel.
 */
export function buildClaudeCliArgs({
  model,
  disallowedTools,
  effort = null,
  systemPrompt = null,
}) {
  const args = [
    '-p',
    '--output-format', 'json',
    '--model', model,
    '--max-turns', '1',
    '--tools', '',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--setting-sources', '',
    '--strict-mcp-config',
    '--mcp-config', '{"mcpServers":{}}',
    '--disallowedTools', disallowedTools,
  ];
  if (effort) args.push('--effort', effort);
  const canPassSystemPrompt =
    typeof systemPrompt === 'string' &&
    systemPrompt.length > 0 &&
    Buffer.byteLength(systemPrompt, 'utf8') <= MAX_CLI_SYSTEM_PROMPT_BYTES;
  if (canPassSystemPrompt) args.push('--system-prompt', systemPrompt);
  return { args, systemPromptPassed: canPassSystemPrompt };
}
