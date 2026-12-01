# @ifc-lite/queue-bot

Private workspace package for the self-built merge queue that will replace
Mergify (see `docs/contributing/grok-bot-pipeline-build-plan.md`, WS-C/WS-D).
Nothing here is deployed or switched on; `.github/queue-bot.yml` is inert.

Status: package skeleton (C-1, in progress).

## Layout

| Path | What |
|---|---|
| `src/core/world.ts` | Data model: `World`, `PrState`, `RunState`, `Action`, `DoMemory` |
| `src/core/policy.ts` | Strict parser for `.github/queue-bot.yml` |
| `src/github/` | GitHub client, tree builder, merge path (separate PR, stacked on this one) |

`src/core` is pure: no network, no GitHub client, no Cloudflare APIs.

## Commands

Run through the root turbo tasks (`pnpm test`, `pnpm typecheck`), per AGENTS.md.
