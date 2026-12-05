# Queue cutover and rollback rehearsal

The production Worker is in shadow mode. The active `main` ruleset (11806334) grants only Mergify (App 10562) bypass. The separate queue-ref ruleset (28704735) grants the production Queue Bot (App 6011664) access to `queue/**` and `queue-build/**`.

Cutover and rollback are scripted in `scripts/queue/handback.mjs`. The script was rehearsed live on the sandbox on December 4, 2026 (see the live handback rehearsal below).

## Evidence

- The [production canary](https://github.com/LTplus-AG/ifc-lite/actions/runs/47224218070) was triggered by the production App. Its tested tree matched the pinned main tree `ddc397b5532f80a9ac84daaab66445c6ab492bf3`; fresh native execution and the aggregate passed.
- The rollback component rehearsal passed 67 tests across Durable Object control, tick recovery, action application and the merge adapter on `ab5201d678`. Coverage includes report-only writes, interrupted journal recovery, merge outcome reconciliation and safety pauses.
- A read-only exercise used the live ruleset to model Mergify → Queue Bot → no bypass → Mergify. Each snapshot preserved all five rules and had at most one bypass actor. The final configuration matched the original.
- The live provider handback passed on `LTplus-AG/grok-queue-sandbox` with the sandbox App as the bypass actor: two cutovers, a rollback with one entry in flight, four PRs landed by the queue bot, no double merge. The sandbox Worker was redeployed on the current Cloudflare account with its own D1 database first.

## Overnight shadow comparison

Observation starts with the first healthy tick at 21:48 UTC on December 3, 2026. The GitHub Actions policy change at 03:59 UTC on December 4 separates the two cohorts. Through approximately 06:00 UTC, D1 recorded 875 of 875 healthy ticks before the policy change and 335 of 335 after it, with 2,416 shadowed actions and zero merge attempts. Both production write switches remained off.

The comparison joins Mergify's merges into `main` to each PR's latest recorded Queue Bot check decision before its merge. This measures observed readiness, not whether the Worker would have tested or merged the PR.

| Cohort | Mergify merges | Latest decision queued | Other or missing decision |
| --- | ---: | ---: | --- |
| Before policy change | 9 | 6 | #12522 and #12532 removed from queue, #12410 waiting for CLA |
| After policy change | 2 | 1 | #12381 has no pre-merge decision in the window |

The final live snapshot showed #12441 waiting on a failed PR review signal and no displayed CLA holds. The two post-change merges are insufficient to establish parity. Explain the unmatched cases and finish the shadow window before cutover. The exposed runner PAT revocation remains unverified. The native fallback rehearsal remains open.

## The handback script

```bash
node scripts/queue/handback.mjs status   --repo OWNER/NAME --queue-app-id N --worker-url URL
node scripts/queue/handback.mjs cutover  --repo OWNER/NAME --queue-app-id N --worker-url URL [--apply] [--mergify]
node scripts/queue/handback.mjs rollback --repo OWNER/NAME --queue-app-id N --worker-url URL \
     --restore-from handback-out/<stamp>-cutover-snapshot.json [--apply] [--mergify]
```

- **Dry run by default.** Without `--apply` it reads the state, writes the snapshot and prints the plan.
- **Snapshot first.** Every run writes `<stamp>-<command>-snapshot.json` to `--out-dir` (default `handback-out/`) before any change. The snapshot holds the full `main` ruleset, `QUEUE_ENABLED`, the `main` SHA, the Worker `/status` (batches and per-PR state), the open queue-labelled PRs and, with `--mergify`, Mergify's pause state. A `<stamp>-<command>-report.json` records every step with its timing and API read-back.
- **One writer at a time.** Every bypass list it writes has at most one actor, which must be a GitHub App. Users, teams, repository roles, organisation admins, deploy keys and `--deny-app` ids are refused. A `main` that already lists the queue App next to another actor stops the run before any write.
- **Cutover** swaps the bypass actor in one ruleset update and reads it back. The rules, conditions and enforcement must be unchanged and the bypass list must be exactly the queue App. It then sets `QUEUE_ENABLED=true` and waits for a healthy Worker tick that read it (`--tick-timeout`, default 180 s).
- **Rollback** removes the queue App first (the fence) and reads it back. It sets `QUEUE_ENABLED=false`, waits for a healthy report-only tick, and lists the in-flight entries before and after the fence. Each entry is joined with GitHub's PR state (merged, open and to requeue, or closed). Only then does a second update restore the previous actor, from `--restore-from <cutover snapshot>` or `--previous-actor Integration:<id>[:exempt]`. If the restore fails, the run stops with `main` fenced (no bypass at all). A rerun resumes from there.
- **Mergify.** `--mergify` pauses Mergify before the cutover swap and resumes it after the rollback restore, through `PUT`/`DELETE https://api.mergify.com/v1/repos/{owner}/{repo}/merge-queue/pause`. It reads the result back with `GET` on the same path. The token comes from `MERGIFY_TOKEN`. Without the flag, the script prints the manual step. The manual fallback is the Mergify dashboard's pause option or the Mergify CLI (`mergify queue pause --reason "..."`, `mergify queue unpause`). The API path was taken from Mergify's docs and has not been exercised: Mergify is not installed on the sandbox.
- **Secrets.** GitHub calls go through `gh api`. `QUEUE_CONTROL_TOKEN` (optional) lets it ask the Worker for an immediate tick through `/control`. Neither token, nor `MERGIFY_TOKEN`, is printed or written to the snapshot.

Tests: `node --test scripts/queue/handback.test.mjs` (plans, refusals, read-back checks, and the cutover and rollback flows against a fake GitHub and Worker).

## Live handback rehearsal (sandbox, 2026-12-04)

Setup: `LTplus-AG/grok-queue-sandbox`, main ruleset 28473642 (`deletion`, `non_fast_forward`, `update`, `required_linear_history`, `pull_request`, `required_status_checks: ci`), sandbox App `ltplus-queue-bot` (6010683) as the queue actor. The stand-in for the Mergify era is an empty bypass list: GitHub refuses Mergify's App as a bypass actor on a repository where it is not installed (step 1). Script commit: `54eaeb1868` plus the in-flight wording change in this PR.

```bash
node scripts/queue/handback.mjs <command> --repo LTplus-AG/grok-queue-sandbox --queue-app-id 6010683 \
  --worker-url https://queue-bot-sandbox.<subdomain>.workers.dev --queue-labels queue [--apply] ...
```

| # | Step (UTC) | Result | Evidence |
| --- | --- | --- | --- |
| 0 | Sandbox Worker redeploy | Pass | New Worker `queue-bot-sandbox` on the current Cloudflare account, D1 `queue-bot-sandbox` created and migrated, three secrets set, App webhook pointed at it. `/status`: configured, ticks `ok`. 16 of 16 webhook deliveries from 12:48 answered 202 (signature valid). |
| 1 | Baseline: `rollback --previous-actor Integration:10562:exempt --apply` (12:47) | Pass (fail-safe) | Fence read back as no bypass in 1.2 s, report-only tick 5.3 s after `QUEUE_ENABLED=false`. Restore refused by GitHub: 422 "Actor Mergify integration must be part of the ruleset source or owner organization". The run stopped with `main` fenced. Baseline is "no bypass". |
| 2 | Fence probe (12:53) | Pass | No-op update of `main` (same SHA) as `ltplus-queue-bot[bot]`: 422 "Repository rule violations found. Changes must be made through a pull request." |
| 3 | `cutover --apply` (12:54) | Pass | One ruleset update to `Integration:6010683(always)`, read back in 1.6 s, required checks `[ci]` and rules unchanged. `QUEUE_ENABLED` read back `true`, active tick 15.4 s later. |
| 4 | Land two PRs through the queue | Pass | #16 merged 13:00:08 (batch b-0001), #17 merged 13:00:22 (b-0003), both by `ltplus-queue-bot[bot]`. About 6 min from cutover, mostly Actions queueing. |
| 5 | `rollback --restore-from <step 3 snapshot> --apply` with #18 in batch b-0004 testing (13:07) | Pass | In-flight #18 (b-0004, testing, open) listed before and after the fence. Fence read back in 1.5 s. Report-only tick 10.3 s after `QUEUE_ENABLED=false`. `main` unchanged (`9f8f181de1`). Restore (no bypass) read back in 0.8 s. |
| 6 | Fence probe after rollback (13:07) | Pass | Same no-op update: 422 rule violation. |
| 7 | In-flight batch finishes while fenced | Pass | b-0004 CI succeeded at 13:14:23. The Worker showed "merges suspended (queue disabled)". #18 stayed open and `main` did not move. D1 `merges`: 2 rows for 2 merged PRs. |
| 8 | `cutover --apply` again (13:15) | Pass | Swap read back in 1.7 s, active tick 19.2 s later. The held green batch merged #18 at 13:15:45 without a retest (`main` had not moved). |
| 9 | Cleanup PR #19 through the queue | Pass | Merged 13:19:02 (b-0005). |
| 10 | No double merge | Pass | D1 `merges` has exactly one `merged` row each for #16, #17, #18 and #19, matching GitHub's merge commits `18aaf9a86a`, `9f8f181de1`, `a419d1e6da` and `cff59e6438`. |

Observations:

- **Restoring an actor can fail after the fence.** That leaves `main` with no writer, which is safe. On ifc-lite, Mergify is installed, so step 1's refusal should not recur. If the restore is refused, the queue stays fenced until a human restores the actor or reruns the rollback.
- **A fenced queue keeps its green batch.** With `QUEUE_ENABLED=false`, the Worker holds a finished batch instead of dropping it, and the next cutover merges it at once. During a real handback, either dequeue such entries from the queue bot before cutting over again, or accept that they land first.
- **Transient build failure.** Batch b-0002 failed with "422 Reference does not exist" when it updated a `queue-build/**` ref it had just created. The bot rebuilt the batch as b-0003. This is a GitHub read-after-write race, unrelated to the handback.
- **Previous sandbox Worker.** A copy in the former Cloudflare account was still ticking against the sandbox with the same App key. It was paused through `/control` before the new Worker received the key, so each PR in this rehearsal showed a single Queue check run. It was deleted after the new Worker was verified.
- **Sandbox `ci` workflow.** It was disabled before the rehearsal. It was enabled for the run and disabled again afterwards.

The sandbox ends as it started: queue App bypass on `main`, `QUEUE_ENABLED=true`.

## Cutover

1. Close the credential prerequisite and complete the live shadow comparison.
2. Dry run: `node scripts/queue/handback.mjs cutover --repo LTplus-AG/ifc-lite --queue-app-id 6011664 --worker-url <prod Worker URL>`. Keep the snapshot. It is the saved Mergify-only ruleset that the rollback restores.
3. Pause Mergify and confirm it has stopped merging. Keep its installation and queue entries for standby. Use `--mergify` with `MERGIFY_TOKEN` set, or pause it by hand ([Mergify pause and resume](https://docs.mergify.com/merge-queue/pause/)).
4. Run the same command with `--apply`. It replaces the bypass actor with the Queue Bot in a single ruleset update and reads back the effective settings, including the unchanged required checks. It then sets `QUEUE_ENABLED=true` and waits for a healthy active tick. It refuses to start, and fails after the tick, while the Worker has a manual or safety pause set, since no batch would start; clear a manual pause with `/control` `{"command":"resume"}`; a safety pause needs human review and `{"command":"resume","scope":"safety"}`, which adopts the current `main`. Then rerun. Confirm separately that the production App still owns the queue ref namespace (ruleset 28704735).
5. Keep Grok writes disabled. Compare each of the first ten landed trees to its tested tree. Keep Mergify on standby for the two-week overlap. Do not list Mergify next to the Queue Bot during the overlap; the script refuses that (never simultaneous merge authority).

## Rollback to Mergify

1. `node scripts/queue/handback.mjs rollback --repo LTplus-AG/ifc-lite --queue-app-id 6011664 --worker-url <prod Worker URL> --restore-from handback-out/<stamp>-cutover-snapshot.json [--mergify] --apply`. A dry run first prints the plan and the in-flight entries.
2. The script removes the Queue Bot from the `main` bypass list and confirms the effective ruleset has no bypass actors. The GitHub ruleset is the write fence. A manual Worker pause (`/control pause`) beforehand lets a green batch finish instead. A persisted journal is recovered before the next tick reads `QUEUE_ENABLED`.
3. It sets `QUEUE_ENABLED=false` and confirms a healthy report-only tick. Reconcile each listed in-flight entry against the actual `main` SHA and GitHub PR state before restoring service. Preserve existing refs and evidence. A green batch the Worker holds stays queued in its memory: it merges at the next cutover unless the PR is dequeued.
4. It restores the saved Mergify-only bypass and confirms the required checks are intact. With `--mergify` it resumes Mergify; otherwise resume it by hand and verify it owns the queue. Check the listed queue-labelled PRs for eligible ones missing from Mergify, and use the existing admission label and documented requeue command for those entries.
5. If Mergify is unavailable, keep the production App fenced while preparing the GitHub native queue fallback. Verify the effective rules and exact-tree `merge_group` checks in an isolated repository before using the fallback on `main`. Never grant simultaneous merge authority.
