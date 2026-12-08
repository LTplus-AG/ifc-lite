# Queue bot shadow comparison against Mergify

The production queue bot (`apps/queue-bot`) runs in report-only mode, with the `QUEUE_ENABLED` repository variable unset, next to Mergify. This page compares the two decision by decision. It explains every case where they differed, from the start of the shadow window (2026-12-03 21:48 UTC) to 2026-12-04 12:52 UTC. It also proposes the parity bar for the end of the shadow week, around 2026-12-11.

## How it is measured

[`scripts/queue/shadow-compare.mjs`](https://github.com/LTplus-AG/ifc-lite/blob/main/scripts/queue/shadow-compare.mjs) makes GET requests only. It reads two sides.

- **Mergify.** The script reads every PR that carried a queue label in the window, is open with one now, was merged in the window, or has a Mergify comment and was updated in the window. The last query catches a PR that lost its queue label in the window, which Mergify then removed from the queue. Each queue entry comes from the JSON payload that Mergify keeps at the top of its status comment: `queued_at`, `left_at`, `state` and `dequeue_reason`.
- **Queue bot.** By default the script reads the `Queue` check runs that the bot's App (`ltplus-queue-bot-prod`) posts on PR heads. The bot posts one even in report-only mode whenever a PR's display changes. With `--prod-d1`, the script instead reads the production D1 `decisions` rows of kind `queueCheck`. The bot posts only when the display changes, so the state at time *t* is the latest decision at or before *t*. That decision may have been posted days before the window opened. The bot posts on the PR's head at the time. The script reads the PR's current commits, plus the before and after commits of every force-push in its timeline. If GitHub no longer knows a force-pushed head, the run prints that PR as `partial`, because its `Queue` checks are missing.

| Event | Match when |
| --- | --- |
| Mergify merged a PR at *T* | At *T*, the bot showed the PR queued or testing. |
| Mergify queued a PR at *T* | The bot showed the PR in the queue at some point in *T* ± 15 min. The report also prints the lag. |
| Mergify removed a PR at *T* | The bot was out of the queue at *T*, or left it at some point before *T* + 15 min or Mergify's next entry for that PR, whichever comes first. A removal with no bot decision for the PR at all is **no-data** and counts with the mismatches. A `CHECKS_FAILED` or `CHECKS_TIMEOUT` removal is **shadow-blind**, not a mismatch. Mergify's own queue CI failed, and a report-only bot never runs queue CI. |
| Snapshot at the end of the window | Each open labelled PR is in or out of the queue on both sides. A PR whose last Mergify exit was a CI failure and which the bot still shows queued is shadow-blind. A PR with no Mergify entry and no bot decision at all is no-data and counts with the mismatches. |

Two artefacts are filtered out.

- **Closing check.** When a PR merges, the bot posts `Not queued: removed from the queue`. This check is dropped if it is posted after the merge or up to 2 min before it. A removal next to a PR that was closed without merging is kept. The tick that posts it starts just before the merge but reads the PR after it. D1 stamps decisions with the tick start, so a naive "latest decision before merge" join picks up this closing check.
- **Mergeability blip.** The bot briefly shows `Waiting: GitHub is computing mergeability` after every push to `main`. This is not a readiness decision, so the previous state stands.

## Finding 0: a second Worker posts as the production App

Two Workers are ticking against `LTplus-AG/ifc-lite` with the same GitHub App (6011664) and installation (187934062):

- the production Worker behind `queue-bot-prod.louis-6c5.workers.dev`, which writes to the D1 database `e415568a-…`;
- a Worker also named `queue-bot-prod`, in a different Cloudflare account, with its own D1 database `queue-bot-prod`. It was deployed by hand on 2026-12-01 at 20:32 UTC and has not been redeployed since. That predates #12405 and the GraphQL page fix #12414.

Evidence for two distinct Workers:

- `/status` reports ticks of 19 requests and 2 actions. The other D1 database holds ticks of 17 requests and 1 action, at different instants.
- From 21:48 to about 04:00, 625 of 641 failing ticks in the other database are GraphQL 502 or 504 errors, which is the failure #12414 fixed. The production rehearsal recorded 875 of 875 healthy ticks over the same period.
- 581 of the `Queue` check runs posted on PR heads in the window match that Worker's D1 rows one to one, by PR, title, and a post 30 s after the tick start. The rest are the production Worker's posts.

Consequences:

- **Cut-over blocker.** `QUEUE_ENABLED` is a repository variable that both Workers read (`read-world.ts` `readVariable`). Setting it would put two independent planners with the same bypass identity in charge of `main`. They would both name their batches `queue/main/b-0001`, and so on. Remove this Worker, or at least its `GITHUB_APP_PRIVATE_KEY`, before cutover. This page did not change it: the prod Worker is read-only here.
- **Interleaved checks.** The two Workers' `Queue` checks interleave on GitHub, so a PR's latest `Queue` check can come from the stale Worker. For example, #12522 at 21:17 was shown "position 5 of 5", while the production Worker said "position 12 of 12".
- **Shared API budget.** Both Workers spend the same installation's API budget.
- **Comparison input.** This comparison subtracts that Worker's posts with `--foreign-d1-json`. Both Workers can post the same title for one PR minutes apart. Each of that Worker's D1 rows therefore claims the check run whose delay after the row's tick start is closest to that Worker's typical delay of about 30 s, one to one, rather than the earliest identical post.

**Update:** the second Worker was deleted at about 13:10 UTC on 2026-12-04, as reported by its owner. This session could no longer read its account afterwards, so the deletion was not independently checked. Windows that start after the deletion need no `--foreign-d1-json`. A window that overlaps the second Worker's life, such as the one on this page, still needs its saved decision log.

## The five open cases

Mergify and queue bot timestamps come from GitHub, and each queue bot decision is a `Queue` check run on the PR head. The production D1 database (`e415568a-…`) was not readable from this session (see "Not verified").

| PR | Mergify | Queue bot (production Worker) | Verdict | Evidence |
| --- | --- | --- | --- | --- |
| [#12522](https://github.com/LTplus-AG/ifc-lite/pull/12522) | Queued at 20:35:59 and merged at 23:39:17. Five speculative drafts were rebuilt as PRs ahead of it failed; it was never removed. | Queued from 22:05:57 until the merge (position 12 → 10). It posted the closing check `Not queued: removed from the queue` at 23:39:49. | **Match**. The overnight "removed from queue" label is a **comparison artefact**: the closing check came from a tick that started about 23:39:16 and read the PR after the merge. | [checks at `ccd4c5a`](https://github.com/LTplus-AG/ifc-lite/commit/ccd4c5a98bc27bd9cf4b001e17e1201b8bb0ac3d/checks), [Mergify comment](https://github.com/LTplus-AG/ifc-lite/pull/12522#issuecomment-7391492346) |
| [#12532](https://github.com/LTplus-AG/ifc-lite/pull/12532) | Removed at 21:48:21 (`CHECKS_FAILED` on speculative draft #12578). Requeued by command at 21:51:24 and merged at 00:34:13. | Queued from 19:00 (Dec 3) until the merge. The closing check posted at 00:34:42 has the same artefact as #12522. | **Match** for the merge. The 21:48 removal is **shadow-blind**: Mergify's queue CI failed, and the report-only bot never runs queue CI. | [checks at `b7d1b73`](https://github.com/LTplus-AG/ifc-lite/commit/b7d1b7386dfc5848fcf93f373e0dc73ec016b286/checks), [dequeue payload](https://github.com/LTplus-AG/ifc-lite/pull/12532#issuecomment-7379786656) |
| [#12410](https://github.com/LTplus-AG/ifc-lite/pull/12410) | Queued at 22:14:13 and merged at 02:16:37. | `Waiting: CLA pending` from 22:06:27 until the merge. | **Queue bot bug, now fixed.** The `CLA` check run at `0c0bcd2` reads `status: in_progress` with `conclusion: success` and a `completed_at`, in both GraphQL and REST. The bot read any non-`COMPLETED` run as pending, so it would never have queued this PR. The `CLA` commit status is green as well. | [checks at `0c0bcd2`](https://github.com/LTplus-AG/ifc-lite/commit/0c0bcd21192a479b03760e8db08fe948f8d855c5/checks), [CLA run](https://github.com/LTplus-AG/ifc-lite/runs/143709142952) |
| [#12381](https://github.com/LTplus-AG/ifc-lite/pull/12381) | Removed on Dec 2 (`CHECKS_TIMEOUT`). Requeued by command at 22:27:21 and merged at 04:40:47. | `Workflow change: waiting for maintainer confirmation (/queue approve-workflows)`, posted on Dec 2 at 11:22 and 12:53 and unchanged since. The PR changes 25 `.github/workflows` files. | **Expected difference.** `readiness.workflow_changes: require_maintainer_confirm` intentionally has no Mergify counterpart. The "no pre-merge decision in the window" note is a **telemetry-window gap**: the bot posts only on change, so the deciding check predates the window. The script reads decisions from before the window. | [checks at `87bd6c6`](https://github.com/LTplus-AG/ifc-lite/commit/87bd6c6e3e105efa2572eb3532f9bc931c51eecf/checks) |
| [#12441](https://github.com/LTplus-AG/ifc-lite/pull/12441) | Queued at 00:00:32 and merged at 08:38:39. | `Waiting: PR review signal failed` from 00:00:17 until the merge. | **Queue bot bug, now fixed.** Head `fc5c32c` has two `PR review signal` runs. The run started at 23:33:29 was cancelled by the workflow's concurrency, and the run started at 23:35:43 passed. The bot folded duplicate runs to the worst state, so the cancelled run read as failure. GitHub's required-check rule and Mergify's `check-success` both read the newer run. | [checks at `fc5c32c`](https://github.com/LTplus-AG/ifc-lite/commit/fc5c32cf0dd0f58ae2c156be919d66e2a9c568f3/checks) |

The 03:59 UTC Actions policy change has no bearing on any of the five. The same two root causes, the CLA misread and the cancelled duplicate, plus the intended workflow gate, explain the mismatches on both sides of it. None of the bot's readiness inputs read Actions settings.

### The fix (needs a deploy)

The fix is in `apps/queue-bot/src/github/read-world-query.ts`, with unit tests in `test/runtime/read-world-query.test.ts`.

- **A check run with a conclusion is finished**, whatever its `status` says. A run with no conclusion and a non-completed status is still pending.
- **A `CANCELLED` check run is dropped only when a non-cancelled run with the same name is provably newer.** GitHub numbers check runs in creation order, so the higher `databaseId` is newer. Without IDs, the run's `startedAt` (else `completedAt`) must be strictly later. A missing time or a tie keeps the cancellation, and two cancelled runs never drop each other. A cancelled run with nothing newer still fails, a newer failure still fails, and a newer queued run waits.
- **Both context queries now ask for `databaseId`, `startedAt` and `completedAt`**: the main PR query and the follow-up page.

The production Worker runs the old code, so these two mismatch classes stay in the shadow data until it is redeployed. Judge the shadow week from the deploy instant. Add it with `--split`.

## Every Mergify event in the window

Window: 2026-12-03 21:48 to 2026-12-04 12:52 UTC. Tolerance: 15 min. The bot's decisions come from the GitHub `Queue` checks, minus the 581 that the second Worker posted.

| Cohort | Merges matched | Entries matched | Removals | Mismatches |
| --- | ---: | ---: | --- | ---: |
| Before 03:59 | 8 / 9 | 21 / 24 | 1 match, 3 shadow-blind | 4 |
| After 03:59 | 12 / 14 | 8 / 9 | 7 shadow-blind | 3 |
| End snapshot (11 open labelled PRs) | n/a | n/a | 5 shadow-blind | 1 |

The run found 23 Mergify merges, 33 queue entries, 11 removals and 8 mismatches. All 8 fall into three causes:

| Cause | Rows | Class |
| --- | --- | --- |
| `CLA` check run left `in_progress` with a conclusion | #12410 entry and merge | Queue bot bug, fixed here |
| Cancelled `PR review signal` with a newer green run | #12441 entry and merge | Queue bot bug, fixed here |
| Workflow-file PRs wait for `/queue approve-workflows` | #12381 entry and merge; [#12693](https://github.com/LTplus-AG/ifc-lite/pull/12693) entry and snapshot | Expected (intended gate) |

The other rows behave as follows.

- **Merges.** For the other 21 merges, the bot showed the PR queued at the moment Mergify merged it.
- **Queue entries.** Of the 29 entries that matched, the bot was ready at the same time as Mergify or earlier. The bot needs no requeue after a removal for a CI failure, so it was often ready earlier. Its longest delay was 0 min.
- **Removals.** All 10 removals that were not a match are `CHECKS_FAILED` or `CHECKS_TIMEOUT` from Mergify's speculative drafts. The bot cannot observe those in shadow mode. After cutover, it would test those PRs on its own CI and eject on its own classification. The [replay harness](https://github.com/LTplus-AG/ifc-lite/blob/main/apps/queue-bot/README.md) and the first ten merges after cutover cover that behaviour, not this comparison.

Rerun the comparison to get the full row list. It prints one row per event.

## Parity criterion for the end of the shadow week

Measure from the deploy that carries the fix above to the end of the week. Use the production D1 decision log (`--prod-d1`) once a single Worker remains. Parity holds when all of the following are true:

1. **One Worker.** Only the production Worker posts as App 6011664. With `--prod-d1`, every `Queue` check on GitHub in the window maps to a production D1 row, and `--foreign-d1` is no longer needed.
2. **Health.** At least 99 % of production ticks are healthy, with zero merge attempts and zero executed mutating actions. Every write is `shadow`.
3. **Merges.** For every Mergify merge, the bot showed the PR queued or testing at that moment. The only allowed exception is a PR held by an intended gate: workflow-change confirmation, `queue:hold`, or an admission hold. Each exception must be listed by PR.
4. **Entries.** For every Mergify queue entry, the bot was in the queue within ±15 min, with any delay ≤ 15 min. The bot being earlier is fine. The same exceptions as in item 3 apply.
5. **Removals.** Removals caused by labels, pushes or drafts match within 15 min. CI-caused removals (`CHECKS_FAILED`, `CHECKS_TIMEOUT`) are reported as shadow-blind and excluded.
6. **Volume.** At least 50 Mergify merges in the measured window, spread over at least 4 days, with 0 unexplained mismatches and no new mismatch class in the last 72 h.

Any mismatch outside these rules either blocks cutover or gets an entry in this page with a class: bug (fixed and redeployed), expected, telemetry, or Mergify-side.

## Rerun

Run from the repository root. The command needs `gh`, logged in with read access, and Node 18 or later. It makes GET requests only and prints no token.

```sh
# Only for windows before 2026-12-04 ~13:10 UTC, when the second Worker ran:
# use its saved decision log (it was produced with this single SELECT).
node scripts/queue/shadow-compare.mjs --print-sql > /tmp/shadow.sql
npx -y wrangler@4 d1 execute queue-bot-prod --remote --json --command "$(cat /tmp/shadow.sql)" > /tmp/foreign-d1.json   # Node 22+

node scripts/queue/shadow-compare.mjs \
  --from 2026-12-03T21:48:00Z --to 2026-12-04T12:51:54Z --split 2026-12-04T03:59:00Z \
  --foreign-d1-json /tmp/foreign-d1.json --json /tmp/shadow-compare.json
```

For windows after the second Worker's deletion, read the production decision log directly. This needs Cloudflare credentials for its account, through wrangler's login or `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment.

The shadow week counts from the deploy of the fixed Worker, 2026-12-05 04:02:23 UTC. Leave out `--to` to get the end-of-window snapshot as of now:

```sh
node scripts/queue/shadow-compare.mjs --from 2026-12-05T04:02:23Z --prod-d1 e415568a-435c-4a18-b5ae-fe227ddb086e
```

The script exits 0 and ends with `TOTAL MISMATCHES: n`. `--json` writes every input and row for review. The end-of-window snapshot needs each PR's labels at the end of the window, and the script reads labels as they are when it runs. It therefore prints the snapshot only when `--to` is not given. The event rows do not depend on current labels. The first command above passes `--to 2026-12-04T12:51:54Z`, so it reproduces this page's event rows and their 7 mismatches, not a window that runs up to today. A run over this window takes about 700 `gh` calls and two minutes.

## Not verified

- **Production D1 not read.** The production D1 database `e415568a-…` was not readable from this session. No local Cloudflare credentials hold that account, and the only available wrangler login belongs to the account that holds the second Worker. The production Worker's decisions above are the GitHub `Queue` checks it posted, which is the same information its `queueCheck` rows carry. Exact tick start times, and with them the tick-start explanation for #12522 and #12532, are inferred from the second Worker's measured gap of about 30 s between tick start and post.
- **Nature of the 03:59 change.** Only its time is known here. The audit log was not read.
- **Second Worker's deletion.** It was found but not changed from this session. Its deletion at about 13:10 UTC on 2026-12-04 is reported by its owner and was not checked here.
