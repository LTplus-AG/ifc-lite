# Native merge queue fallback drill

Status: drilled 2026-12-04 in a throwaway public repository. **Nothing on
`LTplus-AG/ifc-lite` was changed.** This closes rollback step 4 of the queue
cutover runbook ("verify the effective rules and exact-tree `merge_group`
checks in an isolated repository before using the fallback on `main`"). The one
readiness gap the drill found on ifc-lite, a missing `merge_group` producer for
`CLA`, was fixed by #12747 on 2026-12-05 (see [Readiness gaps](#readiness-gaps-on-ifc-lite)).

The fallback order is: queue bot, then Mergify, then GitHub's native merge
queue. The native queue is the last resort, for when neither of the other two
can merge.

## Summary

- **The switch is one ruleset `PUT`.** Clear `bypass_actors`, drop the
  `update` rule, add a `merge_queue` rule, and keep the required checks. The
  previous merge authority loses its bypass in the same request that turns the
  queue on. Restoring the saved payload in another single `PUT` reverses it.
- **`update` and `merge_queue` cannot coexist.** The API accepts a ruleset
  with both, but every enqueue then fails with `Cannot update this protected
  ref`. The `update` rule has to go.
- **Turning the queue off drops every entry at once.** Removing the
  `merge_queue` rule took the queued PR out of the queue within a second and
  cleared its auto-merge. Its group's checks kept running and went green, but
  nothing landed.
- **Merge-group-only stubs work, including for a check that is a commit status
  at PR level.** The drill's `CLA` is a commit status on the PR and a check run
  on the merge group. Both come from GitHub Actions (integration 15368), and
  one required-check entry was satisfied by both.
- **A required check with no `merge_group` producer stalls the queue for the
  full `check_response_timeout_minutes`.** It also stalls every entry behind
  it. ifc-lite's `CLA` was in exactly this state until #12747 added its stub
  on 2026-12-05.
- **ifc-lite already ran the native queue until 2026-10-31.** The ruleset
  history and 828 `merge_group` runs show it. `CLA` became required on
  2026-11-10, after the switch to Mergify, so it has never had to report on a
  merge group.

## Drill setup

Repository: `LTplus-AG/queue-fallback-drill`. It is public because the
native merge queue on an org repository needs a public repo on the Team plan
(a private one needs Enterprise). It holds generic content only: a README, a
trivial `scripts/check.sh`, and four workflows that mirror ifc-lite's shape:

| Drill check | Trigger | Mirrors on ifc-lite |
|---|---|---|
| `Build + Test` (`ci.yml`) | `pull_request` **and** `merge_group` | `Build + WASM + Rust + Node`, `parity (...)` |
| `PR review signal` (`review-signal.yml`) | `pull_request` only | `PR review signal` |
| `CLA` (`cla.yml`) | `pull_request`, posted as a **commit status** with `GITHUB_TOKEN` | `CLA` (`cla.yml`, commit status) |
| `PR review signal`, `CLA` (`merge-group-stubs.yml`) | `merge_group` only, stub check runs | `merge-group-required-checks.yml` |

`check.sh` fails only on a `merge_group` run whose tree contains
`fail-in-queue.txt`. That gives a PR that is green on `pull_request` and red
in the queue.

The bypass list stayed empty throughout. Neither Louis, admins nor
`cursor[bot]` was ever added, and no GitHub App was installed. Two org-wide
apps (CodeRabbit, Macroscope) attached themselves to the new repo
automatically and reported non-required checks. Ruleset id: `28746790`.

Deviation: ifc-lite's `cla.yml` uses `pull_request_target`. In the new
drill repo that trigger ended in `startup_failure` with no further detail, so
the drill posts the same `CLA` commit status from `pull_request`. That does not
change what is being tested: a commit status on the PR head versus a check run
on the merge group.

### Phase A: queue-bot-era ruleset

`deletion`, `non_fast_forward`, `update` (`update_allows_fetch_and_merge:
false`), `required_linear_history`, `pull_request` (squash only, 0 approvals,
thread resolution required), `required_status_checks` (`Build + Test`, `PR
review signal`, `CLA`, all `integration_id: 15368`), and `bypass_actors: []`.
This is the queue-bot draft in `.github/rulesets-draft/` with the bypass left
out, as there is no queue bot here.

Result: PR #1 with every required check green read `mergeStateStatus:
BLOCKED`, and `gh pr merge --squash` was refused with `the base branch policy
prohibits the merge`. Only a bypass actor can move `main`, as intended.

### Phase B1: `merge_queue` added, `update` kept

The `PUT` was accepted and the effective rules listed both. The
`enqueuePullRequest` mutation then returned `UNPROCESSABLE: Pull request
Cannot update this protected ref.` for a PR whose checks were all green.
`gh pr merge --auto` set an auto-merge request, but the PR never entered the
queue.

### Phase B: the minimal switch

The minimal switch is a single `PUT`: remove `update`, keep everything else,
add `merge_queue`. The `GET /rules/branches/main` read-back showed
`deletion`, `non_fast_forward`, `required_linear_history`, `pull_request`,
`required_status_checks` and `merge_queue`, with no `update` and an empty
bypass list.

## Scenarios

Times are UTC on 2026-12-04. "Enqueue" means `gh pr merge <n> --auto` (with a
merge queue on `main`, gh enqueues and prints nothing) or the
`enqueuePullRequest` GraphQL mutation.

| # | Scenario | Result | Evidence |
|---|---|---|---|
| 1 | Green PR, alone | **PASS**: merged | Enqueued 12:44:45. The group `gh-readonly-queue/main/pr-1-<base>` started at 12:45:03 and merged at 12:47:40 (2 min 55 s, about 2 min of it spent waiting for a hosted runner). The group commit carried check runs `Build + Test`, `PR review signal` and `CLA` from `github-actions` (15368), and no commit statuses. `main` fast-forwarded to the **same SHA** as the group commit (`d614fb5`), so the tree is identical, with committer `GitHub`. The `merged` event names the enqueuer as actor |
| 2 | Green on PR, red only in `merge_group` | **PASS**: removed, not merged | Enqueued 12:50:05, removed 12:51:15 with reason `failed_checks`. The PR stays open with its PR-level checks still green (`CLEAN`), and its auto-merge request is cleared. Re-enqueueing would fail again |
| 3 | Two green PRs enqueued together (#3, #4) | **PASS**: grouped | Enqueued 12:48:29 and 12:48:34. Two speculative groups built in parallel: `pr-3` on `main`, and `pr-4` on top of `pr-3`. Both merged at 12:49:48 (1 min 19 s) in one fast-forward of `main` to the `pr-4` group commit. History keeps one squash commit per PR, not a combined commit |
| 4 | Missing `merge_group` producer for a required check (#5 removes the `CLA` stub) | **PASS** (the expected failure): timed out | Enqueued 12:52:54. Its group got `Build + Test` and `PR review signal` but never `CLA`. It was removed at 13:00:54 with reason `checks_timed_out`, about 8 min after enqueue on a 5 min timeout |
| 5 | Green PR queued behind #4 (#6) | **PASS**, with head-of-line cost | Its first group sat on top of #5, so it also lacked `CLA` and waited out the same timeout. After #5 was removed, the queue rebuilt #6 on `main` (13:00:58) and merged it at 13:05:24: 12.5 min for a 20 s check |
| 6 | Switch back to phase A while #7 is queued | **PASS**: entry dropped, nothing landed | `PUT` at 13:06:22. By 13:06:23 #7 was out of the queue with its auto-merge cleared, `BLOCKED`, and no `removed_from_merge_queue` timeline event. The orphaned group's runs finished green at 13:06:49, but `main` did not move. The `gh-readonly-queue/main/pr-7-*` branch was left behind and could be deleted normally |
| 7 | The switch commands below, run against the drill | **PASS** | save → `jq` → `PUT` native → read back → `PUT` saved → read back. The restored ruleset was byte-identical to the saved one (`bypass_actors`, `conditions`, `rules`). The `jq` ran without the thread-resolution line, a no-op on the drill ruleset (see step 3 below) |

Two more observations:

- **An auto-merge request set before the switch did not enqueue on its
  own.** PR #1's request, set while `update` still blocked it, had not entered
  the queue 50 s after the switch, even though the PR read `CLEAN`. An
  explicit enqueue worked at once. After a switch, re-enqueue every PR
  explicitly.
- **`mergeQueue(branch: "main")` returns `null` when no `merge_queue` rule is
  active.** It is not an empty list. Snapshot scripts should treat `null` as
  "queue off".

## Readiness gaps on ifc-lite

Read-only audit of `origin/main` on 2026-12-04, against the five required
checks of ruleset `11806334`, updated for #12747 (merged 2026-12-05):

| Required check | Producer | On `merge_group` today | Status |
|---|---|---|---|
| `Build + WASM + Rust + Node` | `test.yml` job `test` (aggregate gate) | `merge_group: [checks_requested]`. A group is a batch, so every lane runs, `viewer-e2e` included, and the late-changeset gate blocks | **Ready, but untested since 2026-10-28.** `test.yml` has changed a lot since then (no-op replay, push replay, fast PR lane, `QUEUE_REF_CI`). Its first run in a fallback is a live test |
| `parity (in-tree fixtures, committed reference)` | `ifcopenshell-parity.yml` job `quick` | `merge_group` trigger, and `if: pull_request \|\| merge_group` | Ready. Last group run 2026-10-28, success |
| `PR review signal` | `pr-review-signal.yml` (PR); stub in `merge-group-required-checks.yml` | Stub | Ready. Ran on groups until 2026-10-28 |
| `Issue queue` | `issue-queue.yml` (PR); stub in `merge-group-required-checks.yml` | Stub | Ready. Ran on groups until 2026-10-28 |
| `CLA` | `cla.yml` (PR, a **commit status** set on the PR head from `pull_request_target` / `issue_comment` / `workflow_dispatch`); stub in `merge-group-required-checks.yml` | Stub (since #12747) | **Fixed, not yet exercised on a real group.** Before #12747 nothing reported `CLA` on a group, so every entry would have waited out `check_response_timeout_minutes` and been removed with `checks_timed_out`, as drill scenario 4 shows. The drill also showed that a stub check run satisfies the required `CLA` entry that the PR meets with a commit status |

Workflow edits for the fallback:

1. **`CLA` stub: done in #12747** (merged 2026-12-05). It added a `cla` job
   named `CLA` to `.github/workflows/merge-group-required-checks.yml`, and
   added `CLA` to the pin in `scripts/pr-review-signal-workflow.test.mjs`. A PR
   cannot enter the queue without a green PR-level `CLA` status, so the stub
   does not weaken the gate. It lives in the `merge_group`-only file, not in
   `cla.yml`: a skipped twin on PR runs is what broke Mergify on 2026-11-17
   (see the file's header comment).

2. **Keep stubs landed ahead of need.** Any future required check that only
   runs at PR level needs its `merge_group` stub merged before an outage.
   During an outage nothing can merge until the fallback is on. A PR that adds
   a missing stub satisfies its own group, because `merge_group` runs use the
   workflow files of the group commit, but it still pays the full timeout for
   every entry queued ahead of it.

3. **Re-verify `test.yml` on `merge_group`.** A real group is the only full
   test. Until then, read the `changes` job's `merge_group:*` branch and the
   aggregate gate's skip handling for regressions since October. Turn on
   `SELF_HOSTED_QUEUE=true` for the fallback: the drill showed hosted-runner
   waits of about 2 min even for a 20 s job, and ifc-lite's full lane is the
   main cost.

Settings that are not workflow edits but matter:

- **`check_response_timeout_minutes`** must exceed the full `Test` run plus
  runner wait. The last group on 2026-10-28 took about 51 min from enqueue to
  merge, and earlier settings used 60 and then 240. The payload below uses
  120. A smaller value turns slow runners into false removals. A larger one
  makes any missing check a multi-hour stall.
- **`required_review_thread_resolution`** is `false` in the live ruleset,
  because Mergify enforced it in its own conditions. The native queue has no
  such conditions, so the payload sets it to `true` to keep the gate.
- **Mergify-only merge conditions** (`Viewer tests (shard 0)`, `Rust tests
  (feature builds)`) are lanes inside `test.yml`. On a group they run and feed
  the `Build + WASM + Rust + Node` aggregate, so they stay enforced.
- **Admission control is gone.** Anyone with write access can enqueue,
  including every agent acting as Louis. The queue bot's refusals (for example
  for PRs touching `.github/workflows/**` without confirmation) do not exist in
  the native queue. Keep the fallback short.

## Switch procedure for ifc-lite

### Never simultaneous merge authority

At every moment, at most one of these may be able to move `main`: Mergify, the
queue bot, or the native queue. The ruleset is the fence:

- Mergify and the queue bot can move `main` only through `bypass_actors`.
- The native queue can move `main` only while a `merge_queue` rule is active.
  With `update` present it cannot move `main` at all (phase B1).

So the forward switch removes the bypass and adds `merge_queue` **in the same
`PUT`**, and the reverse switch removes `merge_queue` and restores `update`
plus exactly one bypass actor **in the same `PUT`**. Never add `merge_queue`
in one request and remove the bypass in another. Stop the outgoing system
first anyway, so that it does not keep trying to write into the fence.

### Forward: queue bot or Mergify → native queue

Preconditions: every required check has a `merge_group` producer (true on
`main` since #12747), and both the queue bot and Mergify
are unavailable or deliberately stopped.

1. Stop the other authorities. Pause Mergify. Set `QUEUE_ENABLED=false` and
   confirm a healthy report-only tick. Recover any persisted journal. These are
   rollback steps 1 and 2 of the cutover runbook.
2. Save the live ruleset and the queue snapshot:

   ```bash
   gh api repos/LTplus-AG/ifc-lite/rulesets/11806334 > saved-ruleset.json
   jq '{name, target, enforcement, conditions, bypass_actors, rules}' saved-ruleset.json > restore-ruleset.json
   ```

3. Derive the native-queue payload and apply it in one `PUT`:

   ```bash
   jq '{name, target, enforcement, conditions,
        bypass_actors: [],
        rules: ([.rules[]
                 | select(.type != "update" and .type != "merge_queue")
                 | if .type == "pull_request"
                   then .parameters.required_review_thread_resolution = true
                   else . end]
                + [{type: "merge_queue", parameters: {
                      merge_method: "SQUASH", grouping_strategy: "ALLGREEN",
                      max_entries_to_build: 3, max_entries_to_merge: 5,
                      min_entries_to_merge: 1, min_entries_to_merge_wait_minutes: 5,
                      check_response_timeout_minutes: 120}}])}' \
     saved-ruleset.json > native-ruleset.json
   gh api -X PUT repos/LTplus-AG/ifc-lite/rulesets/11806334 --input native-ruleset.json
   ```

   Applied to today's live ruleset, this gives `bypass_actors: []` and the
   rules `deletion`, `non_fast_forward`, `pull_request` (squash, thread
   resolution on), `required_status_checks` (all five, unchanged) and
   `merge_queue`. A local dry run of this `jq` on the live payload (`GET`
   only, no `PUT`) produced exactly that on 2026-12-04.

   Limitation: the drill's live `PUT` cycle (scenario 7) used this `jq`
   without the `required_review_thread_resolution` line. The drill ruleset
   already had that field `true`, and running the documented `jq`, line
   included, on the drill ruleset gives a payload byte-identical to the one
   the drill applied. The line itself has not been through a live `PUT`.
   The drill repo is now archived, so it cannot be re-run there.

4. Read back the effective rules:

   ```bash
   gh api repos/LTplus-AG/ifc-lite/rulesets/11806334 --jq '.bypass_actors'   # []
   gh api repos/LTplus-AG/ifc-lite/rules/branches/main --jq '[.[].type]'     # merge_queue, no update
   gh api repos/LTplus-AG/ifc-lite/rules/branches/main \
     --jq '.[] | select(.type=="required_status_checks") | [.parameters.required_status_checks[].context]'
   ```

5. Smoke test with one small green PR (`gh pr merge <n> --auto`). Confirm all
   of the following:
   - its group runs on `gh-readonly-queue/main/pr-<n>-*`;
   - all five required checks appear on the group commit;
   - `main` moves to the group commit's SHA.

6. Re-enqueue the saved snapshot explicitly. Auto-merge requests set before
   the switch do not enqueue by themselves.

### Back: native queue → queue bot (or Mergify)

1. Stop enqueueing, and snapshot the **whole** queue. Removing the rule
   drops every entry, so a truncated snapshot loses PRs. `--paginate` follows
   `endCursor` until `hasNextPage` is false:

   ```bash
   gh api graphql --paginate -f query='query($endCursor: String) {
     repository(owner: "LTplus-AG", name: "ifc-lite") {
       mergeQueue(branch: "main") {
         entries(first: 100, after: $endCursor) {
           pageInfo { hasNextPage endCursor }
           nodes { position state pullRequest { number } }
         }
       }
     }
   }' --jq '.data.repository.mergeQueue.entries.nodes[]? | [.position, .state, .pullRequest.number] | @tsv' > queue-snapshot.tsv
   wc -l < queue-snapshot.tsv   # one line per entry; 0 when the queue is off (mergeQueue is null)
   ```

2. Restore the target payload in one `PUT`. That is `restore-ruleset.json` from
   step 2 above, or the rendered queue-bot draft with exactly one bypass actor:

   ```bash
   gh api -X PUT repos/LTplus-AG/ifc-lite/rulesets/11806334 --input restore-ruleset.json
   gh api repos/LTplus-AG/ifc-lite/rules/branches/main --jq '[.[].type]'   # update present, no merge_queue
   gh api repos/LTplus-AG/ifc-lite/rulesets/11806334 --jq '.bypass_actors' # exactly one actor
   ```

   Every queued entry is dropped at once and its auto-merge cleared. A group
   whose checks are still running finishes but does not land (scenario 6). A
   group that is merging at that exact instant is fenced by the restored
   `update` rule.

3. Delete leftover `gh-readonly-queue/main/*` branches. They sit outside
   `queue/**`, and `test.yml` does not trigger on them, but they are clutter.
4. Resume the target system (`QUEUE_ENABLED=true`, or resume Mergify), and
   requeue the snapshot from step 1 through its own admission path.

## Drill repository cleanup

`LTplus-AG/queue-fallback-drill` is archived (read-only) as of 2026-12-05.
It holds no secrets and no ifc-lite code. Its ruleset is back in phase A, and
all PRs are merged or closed. It can be deleted at any time; re-running a
scenario first needs it unarchived.
