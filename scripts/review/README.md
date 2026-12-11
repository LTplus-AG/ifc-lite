# Review provider measurement

The `Claude review` workflow starts with the OpenRouter ensemble when configured,
then falls through to Claude Code CLI (`@anthropic-ai/claude-code@2.1.341`),
OpenRouter sequential failover, and direct OpenAI Responses API.
Its default `cheap-defaults` reasoning profile uses tuned cheap-seat settings while
strong reviewers retain high reasoning; `REVIEW_ENSEMBLE_REASONING_PROFILE=high`
replays all-high and `balanced` applies medium reasoning to strong seats too.
The reviewer, corrective retry, and daily canary all read the same variables.

## Prompt framing, caching, and CLI hardening (2026-12)

- **System/developer prompt split and caching:** The static rubric travels in the
  system/developer channel (`system` with explicit Anthropic `cache_control: { type: "ephemeral" }`
  on OpenRouter; leading `developer` item inside `input` plus `prompt_cache_key` on
  OpenAI Responses API, avoiding GPT-6.2's uncached top-level `instructions` path;
  `--system-prompt` on Claude CLI, dropping its ~15k-token default agent prompt).
  Untrusted PR bytes stay inside the user turn and nonce fence.
- **Claude CLI tool isolation:** `run-reviewer.mjs` pins `--tools ""`,
  `--disable-slash-commands`, `--no-session-persistence`, `--setting-sources ""`,
  and `--effort` (default `high` for reviewer, `low` for judge; overridable via
  `REVIEW_CLAUDE_EFFORT` / `JUDGE_CLAUDE_EFFORT`), alongside `--disallowedTools`
  and `--max-turns 1`. This closes the `stop_reason: "tool_use"` -> `CLI_SILENT_EXIT`
  failure observed on `v2.1.278` when newer built-in tools bypassed the deny-list.
- **Separate judge fallback model:** Direct OpenAI judge failover uses `gpt-6-luna`
  at `low` effort (`OPENAI_JUDGE_MODEL`) instead of the reviewer's strong model,
  and OpenRouter judge defaults to `openai/gpt-6-luna,anthropic/claude-haiku-5.5`.
- **Telemetry:** Ensemble, sequential OpenRouter failover, and direct OpenAI
  failover calls append to the same `*.telemetry.jsonl` sidecar inside
  `review-outcomes-*`. Billed `usage.cost` is preferred; static rates (including
  cached-token discounts) are labelled `estimated`; absent usage is `unknown`.
  Paid empty answers and failed calls retain receipts.

## Comparison campaigns

Dispatch `Rubric eval` with:
- `provider=openrouter` (`comparison=strong`: `gpt-6.1-terra`, `gpt-6.2-sol`,
  `claude-sonnet-5.5`, `claude-opus-5.5`, `gemini-4-neon`, `gemini-4-hydrogen`;
  `comparison=cheap`: `gpt-6-luna`, `claude-haiku-5.5`, `deepseek-v4.1-flash-1017`,
  `qwen4-35b-a3b`).
- `provider=openai` (direct OpenAI Responses API: `gpt-6-sol`, `gpt-6.2-sol`,
  `gpt-6.1-terra`, `gpt-6-luna`) with `reasoning_profile` (`high`, `cheap-defaults`,
  `balanced`) and `prompt_mode` (`split`, `combined`).
- `provider=claude` (Claude Code CLI `v2.1.341`).

`context_ref` pins comparisons to the same 40-hex context tree across all three
providers. The paid-provider workflow jobs (`openrouter` and `openai`) enforce a
32,768 output-token limit and a $10 conservative client-side reservation ledger
per candidate, alongside the production prompt, context pack, mechanical validator,
and one corrective retry; a stopped `openrouter` or `openai` run can be resumed
with `resume_run_id` on the same rubric, prompt mode, and context tree. The
`provider=claude` job runs `run-reviewer.mjs` against Claude subscription OAuth
quota using the same prompt, context pack, validator, retry, and judge without a
reservation ledger or fixed output-token ceiling.

### Measured results (2026-12-10)

**Dec 7 production telemetry (24 runs, 18 active OpenRouter PRs before the $80/week cap):**
- `anthropic/claude-opus-5.5`: 15/15 accepted, 15 validated -> 12 post-judge findings
  (10 sole survivors), **$0.7616/PR** (93% of spend; 0.0% cached; exhausted the $80/week
  limit in ~14 hours).
- `deepseek/deepseek-v4-flash`: 17/18 accepted, 17 validated -> 4 post-judge (3 sole), $0.0064/PR.
- `openai/gpt-6-luna`: 18/18 accepted, 8 validated -> 3 post-judge (2 sole), $0.0110/PR.
- `google/gemini-3.5-flash-lite`: 17/18 accepted, **0 findings across 18 live PRs**
  (and 0/15 in PR #6706's 18-case eval), $0.0278/PR.

**Dec 10 direct OpenAI 18-case corpus comparison (TypeSafe semantic matcher, same pinned context `5836faa5ce`, `--no-judge`):**
- `gpt-6.1-terra` (`high`): **8/15 (53%)**, 36 extras, 0 retries/0 failed, **$0.0479/PR**, 63.6s avg, 12.2% cached.
- `gpt-6.1-terra` (`balanced`/medium): **7/15 (47%)**, 25 extras, 0 retries/0 failed, **$0.0355/PR**, 45.3s avg, 12.2% cached.
- `gpt-6.2-sol` (`high`): **7/15 (47%)**, 35 extras, 0 retries/0 failed, **$0.0826/PR**, 48.7s avg, 12.2% cached.
- `gpt-6.2-sol` (`balanced`/medium): 6/15 (40%), 33 extras, 0 retries/0 failed, $0.0646/PR, 18.4s avg, 12.2% cached.
- `gpt-6-sol` (`high`, previous default): 6/15 (40%), 20 extras, 0 retries/0 failed, $0.0983/PR, 41.2s avg, 12.2% cached.
- `gpt-6-sol` (`balanced`/medium): 5/15 (33%), 16 extras, 0 retries/0 failed, $0.0733/PR, 16.7s avg, 12.2% cached.
- `gpt-6-luna` (`balanced`/medium): 4/15 (27%), 9 extras, 4/4 clean controls, 1 retry/0 failed, **$0.0042/PR**, 18.2s avg, 12.5% cached.
- `gpt-6-luna` (`high`): 4/15 (27%), 10 extras, 4/4 clean controls, 1 retry/0 failed, $0.0058/PR, 36.7s avg, 11.8% cached.

Adjudication of clean-control extras for `gpt-6.1-terra` and `gpt-6.2-sol` showed concrete
behavioral/caller-contract and second-site defects (not style nits). Based on this evidence,
`OPENAI_REVIEW_MODEL` is promoted from `gpt-6-sol` to `gpt-6.1-terra` (overridable via repo
var `OPENAI_REVIEW_MODEL`). OpenRouter strong/cheap re-measurement awaits the weekly key
reset (`2026-12-14T00:00:00Z`), so `REVIEW_ENSEMBLE_STRONG_MODEL` defaults to Opus 5.5 until
re-evaluated in the full ensemble+judge path.

Download all `review-eval-*` artifacts and compare `score.json`, per-case validation
records, and usage sidecars before changing repo variables; incomplete or budget-limited
jobs must not be reported as full-corpus scores. Remember known findings are a recall floor,
not an exhaustive false-positive oracle.

The self-hosted Qwen/PR-Agent lane was removed (2026-12) after it stayed disabled.
