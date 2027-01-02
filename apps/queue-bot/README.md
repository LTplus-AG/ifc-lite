# @ifc-lite/queue-bot

This private workspace package implements a merge queue as a Cloudflare Worker. Its readiness rules and batching policy are configured in [the queue policy](../../.github/queue-bot.yml). The [deployment workflow](../../.github/workflows/queue-bot-deploy.yml) is gated by the repository variable `QUEUE_BOT_DEPLOY_ENABLED`.

## What exists

| Task | Module | What it does |
|---|---|---|
| C-1 | `src/core/policy.ts` | Strict parser for `.github/queue-bot.yml`. An unknown key, a wrong type, an invalid regex or a malformed hook tuple throws `PolicyError`, and the error names the path. |
| C-2 | `src/core/readiness.ts` | Checks a PR against the readiness rules in a fixed order and returns the first one that blocks. That reason becomes the `Queue` check title. |
| C-3 | `src/core/plan.ts`, `plan-batches.ts`, `plan-context.ts`, `order.ts`, `glob.ts` | The state machine. |
| C-3 | `src/core/memory.ts` | Pure reducers for outcomes that only the runtime learns. |
| C-4 | `src/core/classify.ts` | Maps a failed job to `pr`, `flake-suspect`, `infra` or `unknown`. |
| C-5 | `src/core/plan-failure.ts`, `plan-eject.ts` | Failure policy: rerun a flake suspect once, infra circuit breaker, `classify_unknown` decision, eject a real failure. |
| C-8 | `src/core/batching.ts` | Adaptive batch size and bisection of a failed multi-PR batch. See [Batching](#batching-c-8). |
| C-10 | `scripts/queue/replay.mjs`, `collect-history.mjs`, `metrics.mjs` | Replays a recorded Mergify week through `step()` and reports the differences. See "Replay" below. |

`src/core` is pure: it does no network calls and uses no GitHub client and no Cloudflare APIs.
The GitHub side lives in `src/github/` (client, tree builder, merge path).

## How a tick works

```
World ──▶ step(world) ──▶ { actions, memory }
               │
               └─ plan(world) = step(world).actions
```

1. The runtime reads a `World`, calls `step`, and applies the actions.
2. Once those actions have been applied, the runtime persists `memory`.
3. Some outcomes are known only at apply time: the tree builder's tip and trees, a conflict, a merge that passed its tree check, a tree mismatch.
   The runtime records them with the reducers in `memory.ts`: `recordBuild`, `recordMerge`, `pauseQueue` and `resumeQueue`.
   The next tick plans from the result.
4. `plan` never assumes that a mutating action succeeded. Its actions are idempotent per `(batchId, pr, headSha, kind)`.
   For example, `mergeEntry` is emitted again on every tick until `recordMerge` runs.

### State machine

A PR moves through these states: WAITING → admit hook → QUEUED → TESTING → MERGED, or EJECTED and back to WAITING.

- **Readiness.** A PR stays in WAITING until it is ready (including targeting `policy.base`). Non-base PRs are excluded from admission and active batches, and `merge.ts` re-checks the target branch right before merging. Each change of reason posts a new `Queue` check. An unchanged check is not posted again.
- **Workflow changes.** ifc-lite is public, so GitHub cannot block pushes to workflow files. A PR whose changed files include `.github/workflows/**` is held with the check title `Workflow change: waiting for maintainer confirmation (/queue approve-workflows)` until a maintainer confirms. See [Workflow-change hold](#workflow-change-hold).
- **Admission.** A PR that becomes ready triggers the `admit` decision request. A PR labelled `risk:high` triggers `admit_high_risk` instead, which has no deadline and defaults to `hold`.
  The deadline default applies on timeout. If the kill switch reads `on` or `unknown`, the default applies at once and no request is made.
- **Ordering.** The order is hotfix (the `queue:hotfix` label), then release train (head branch `changeset-release/*`), then high (`/queue priority`), then normal.
  Within one rank, PRs go first in, first out by the time they became ready, and the lower PR number breaks a tie.
- **Batches.** Each batch holds up to `batching.max_size` PRs, one squash commit each (see [Batching](#batching-c-8)). Up to `batching.parallel` batches run at once, stacked like Mergify speculative checks: batch N is built on batch N−1's tip.
  A batch is built only once the batch below it has a tip.
- **Singletons.** A PR touching `.github/queue-bot.yml` runs alone. It waits at the head of the queue until the running batches finish, and nothing stacks on it.
- **Release trains.** A release-train PR (head branch `changeset-release/*`) is only built on `main` itself, never stacked on another batch. It waits at the head of the queue until the running batches finish, holding the freed slot so nothing behind it starts first. Ordinary PRs may stack on it. Stacked on a batch that adds a changeset, its tree would carry a changeset it did not consume, and test.yml's late-changeset gate (`scripts/check-release-late-changesets.mjs`) would refuse it. Mergify gets the same result by interrupting the running checks (`allow_checks_interruption`); the bot waits instead, so no lane's work is thrown away.
- **Merging.** A green batch merges only when it sits directly on `main` and no safety pause holds. A manual pause does not stop it. `mergeEntry` always carries the tree recorded for that entry on the batch ref (`expectTree`); for the last entry that is the tested tip tree.
  A batch of several PRs merges one entry per tick, in order, and only once every unmerged entry is ready.
  After the last merge, `memory.baseEquivalent` records the tip whose tree `main` now equals, so a batch stacked on it stays valid. When stacking onto a chain whose bottom batch survived via `baseEquivalent` (`bottom.baseSha !== main`), `buildBatch` anchors the new staging ref on real `main` with one commit carrying the predecessor's tree, preventing the queue commit graph from drifting off `main` across sequential merges and breaking 3-way merges (`merge-base`) for PRs rebased onto newer `main`.
- **Ejection.** These events eject a PR, delete the batch's ref and rebuild every batch stacked above it:
  - a red required check on the queue ref (`ci-failure`, evidence: job, step, log URL);
  - a tree-builder conflict (`conflict`);
  - a non-transient readiness loss mid-test, such as a new thread or a failed check (`not-ready`).

  After a `ci-failure` or a `conflict`, the same head is not admitted again; a new push resets the PR.
- **No ejection.** In these cases the batch is dropped and the PR goes back to WAITING without an eject:
  - a head push or `queue:hold` mid-test;
  - unlabelling or closing the PR (its `Queue` check gets one closing update);
  - a timeout (`batch_timeout_min`, counted from the start of testing, or from creation for a batch stuck in `building`; it also sends an info alert). A batch whose required checks have already passed is not timed out by `batch_timeout_min` (unless a pending PR-side readiness signal holds the merge past a 15-minute grace); once a batch has started landing, a 15-minute `LANDING_TIMEOUT_MS` bound applies instead (see [Batching](#batching-c-8));
  - a stale base.

  Transient readiness signals, such as GitHub recomputing mergeability or a check going back to pending, never eject a tested PR.
- **`main` moved outside the queue.** The queue takes a safety pause (cause `base-moved`) and sends a paging alert. Nothing builds or merges until a human lifts the safety pause.
  That resume adopts the current `main`, and the next tick rebuilds the batches on it. `main` is checked on every tick, so a resume that adopted a stale `main` pauses again at once.
- **Pauses.** See [Pause semantics](#pause-semantics).
- **`QUEUE_ENABLED` off (report-only, shadow mode).** Mutating actions come out as `{ kind: 'shadow', would }` and are never executed. They feed the replay diff (C-10).
  `Queue` checks and decision requests continue. The queue follows `main` instead of pausing, because Mergify is the one merging.
  Batches that were already running are left untouched and merge nothing.
- **Kill switch.** When it reads `on` or `unknown`, there are no `emitEvent` or `requestDecision` actions. Events are also filtered by `grok.relay_events`.

### Pause semantics

A pause has a kind, and the kind decides what still happens. `memory.pause` holds one slot per kind, `{ manual, safety }`, so lifting one never lifts the other.

| Kind | Set by | New batches | Running and green batches | Lifted by |
|---|---|---|---|---|
| `manual` | `/queue pause`, or a Grok `pause_resume` decision (`source: 'command' \| 'grok'`) | Not started | Finish and merge in stack order when green | `resumeQueue({ scope: 'manual' })`: `/queue resume` or a Grok decision |
| `safety` | A tree mismatch after a merge (`tree-mismatch`), `main` moved outside the queue (`base-moved`), the infra circuit breaker (`breaker`), a merge whose outcome is unknown (`merge-unknown`) | Not started | Nothing merges | `resumeQueue({ scope: 'safety', baseSha })` only: the explicit human resume |

- If both are set, safety wins (`activePause`).
- A manual resume, from a human or from Grok, never lifts a safety pause. The runtime calls the safety resume only for an unmarked comment by a maintainer. A Grok decision never lifts one.
- A safety resume adopts `baseSha` as `main`. If `main` is still diverged from that sha, the next tick takes a new `base-moved` safety pause and pages again.
- `pauseQueue` keeps the first reason and time of a kind that is already set.
- The `pause` and `resume` actions carry `scope: 'manual' | 'safety'`.
- Check titles name the governing pause: `(queue paused: <reason>)` for queued PRs, `(queue paused: <reason>; merges when green)` for a running batch, and `(queue safety-paused: <reason>; nothing merges until a maintainer resumes)` under a safety pause.

### Workflow-change hold

ifc-lite is public, so a push ruleset cannot block changes to `.github/workflows/**`. The queue holds such PRs instead.

- **Policy.** `readiness.workflow_changes` is `require_maintainer_confirm` (the default when the key is missing) or `allow`. Top-level `maintainers` lists the GitHub logins that may confirm.
  `require_maintainer_confirm` with no maintainer fails the strict parser.
- **Rule.** Readiness rule `workflow-change` runs after `draft` and `fork-workflows` and before `hold`. It blocks, with status `held`, when the PR changes `.github/workflows/**` and `PrState.workflowApproval` is not valid.
  The check title is exactly `Workflow change: waiting for maintainer confirmation (/queue approve-workflows)`.
- **Valid confirmation.** The latest unedited, unmarked comment whose first `/queue` line is `/queue approve-workflows`, written by a listed maintainer who still holds write on the repo (and not previously discarded by expiry or pending-queue overflow), decides. When GitHub does not answer a maintainer's write check, it approves nothing and keeps any stored anchor. Outsider, Grok-marked, edited, discarded or revoked-maintainer comments cannot approve or withdraw a valid maintainer approval, and cannot clear an earlier unread (`null`) comment.
- **Later pushes.** The reader remembers that comment and its approved SHA. Approval carries forward to a descendant head when GitHub returns a complete comparison with no changes to `.github/workflows/**`, including renames into or out of that directory. Workflow edits, rewritten history, and unavailable, malformed or potentially truncated comparisons require a fresh approval to proceed. The reader reuses the comparison result while the approval comment and head stay the same. It compares up to eight heads per tick after required GitHub reads, reserving request capacity for queue actions. Heads deferred by that limit or the remaining request budget stay held and can be compared on a later tick.
- **Comment window.** The reader fetches the 30 newest PR comments. Once 30 newer comments push the approval out of that window, the reader drops the stored approval and a maintainer must approve the current head again. Commands are read past the window (see [Reading comments](#reading-comments-13724)); approvals are not.
- **Tested end to end** through `runTick` (step, journal, apply against a fake GitHub) in `test/runtime/workflow-gate.test.ts`. The live sandbox cannot exercise it: its push ruleset blocks workflow edits and the App has no `workflows` permission.

### Review signal

Readiness reads what Mergify gates on today (`.mergify.yml` `merge_protections_settings.auto_merge_conditions`): `PR review signal` green, zero unresolved review threads, and `PR viewer selection` neither failing nor pending. `CLA` and `PR review signal` are `readiness.required_pr_checks`; both are also required by the `main` ruleset.

After workflow comparisons, the reader follows review cursors for otherwise ready PRs. It reserves requests for queue actions and spends at most ten extra requests per tick across all PRs. PRs least recently served go first. Walks too large to finish within that budget stay pending. Verified cursors can be reused at the same head and count to request all pages together again. Resolution results are never cached. The final GraphQL request reads every page together and checks the head, count, cursor chain and distinct thread IDs. GitHub does not guarantee a transactional snapshot. Incomplete reads hold a batch under the normal pending-check grace period. A confirmed open thread blocks readiness immediately.

`readiness.require_review_posted_at_head` (optional, default `false`) additionally waits for the `Review posted` check run (job `review-posted` in `.github/workflows/claude-review.yml`) to be green on the PR's current head. It is off on ifc-lite because Mergify does not require it either; turn it on to make the queue stricter than Mergify. The check is bound to the head because it is read from the head commit's `statusCheckRollup` and a rollup for any other commit is ignored.

Verified read-only against ifc-lite PRs #12207, #12190 and #12193 (2026-12-01): `Review posted`, `PR review signal` and `Claude review` are check runs on the head sha from `github-actions`. Two findings changed the reader:

- `CLA` reports two check runs on every head, one `SKIPPED` and one `SUCCESS`. Duplicates fold to the worst state, and `skipped` now ranks below `success`, so a skipped duplicate no longer hides the success (before, no ifc-lite PR could ever become ready). `skipped` alone is still not green.
- Heads carry 120 to 180 check contexts, more than the query's first page of 100. The reader pages the rest (`MAX_CONTEXT_PAGES`, 10 extra pages) in batches shared across PRs. Each restart on a commit adds entries, so a head can pass 500; pages past the fourth are read only while the tick keeps 60 requests for its other work. A head with more than 1,100 entries is never read in full: its `Queue` check names the count and asks for a new commit. Follow-up pages are skipped for draft and held PRs that are not in an active batch, because readiness stops before it reads checks. A check it never reads stays missing, which is not green.

### Failure classes (C-4)

GitHub can report a job time limit as `timed_out` or as `cancelled` with a job-level time limit annotation. For current required or gated cancellations, the reader checks up to three [annotation pages](https://docs.github.com/en/rest/checks/runs#list-check-run-annotations) using the app's Checks access. The reader skips attempts already waiting for a rerun. If the pages are unavailable or the remaining budget is reserved for other requests, the job stays cancelled. A rate limit or exhausted client budget stops the tick.

Step order matters for ordinary cancellations, even if annotations are unavailable. A failed upload after a cancelled step counts as cleanup, so the cancellation follows the infrastructure policy. A failure before a cancelled step stays visible. For example, a failed test before cancellation makes the dependency gate `unknown` instead of an infrastructure fault. When the steps do not establish their order, the existing direct-job and gate rules apply.

The first timeout in a workflow run gets one retry even after a runner loss, regardless of log availability or infrastructure signatures. If the run hits a limit again, the bot names the timed-out job and ejects the PR or splits the group. Neither timeout increments the infrastructure counter.

For other failures, each signature is a case-insensitive regex. It is tested against `"<job>:<failed step>"` and against the failed step's log excerpt.

| Class | When |
|---|---|
| `infra` | An `infra_signatures` match, a failure in one of the `setup_steps`, or `cancelled` with no failed step |
| `flake-suspect` | A `flake_signatures` match |
| `pr` | A named step failed, its log excerpt was read, and nothing points at the runner (a `flake-suspect` instead when `failure.rerun_unclassified_once` is on) |
| `unknown` | Everything else, for example a failure with no step information, or a failed job whose log excerpt could not be read and whose job/step name matched no signature |

When `Build + WASM + Rust + Node` fails at `Gate on dependencies`, the classifier checks jobs from that run attempt against `queue_ref.fail_fast_jobs`. When the only blockers are timeouts or a mix of timeouts and cancellations, the timed-out dependencies count just like required jobs. A separate dependency failure or explicit adapter rejection keeps the gate in the normal decision process. The gate is infra if its log excerpt is available, the only blocking conclusions are cancellations, and there is no native-adapter reuse rejection in the log. The gate accepts skipped dependencies and can also reject an invalid native-adapter reuse verdict.

**A missing excerpt is never evidence.** When a failed job's log could not be downloaded (or was not read because the tick's allowance of 3 excerpts or its request budget ran out), only the `"<job>:<failed step>"` haystack is matched. If no signature matches there, the job is `unknown` (rule `no log excerpt (<stage> <status>)…`) and goes to the `classify_unknown` decision. It is never `pr` by the catch-all, nor a flake suspect through `rerun_unclassified_once`: on the live sandbox (run 46701751253) an exit-137 OOM kill was ejected as `pr` because its excerpt had silently failed to download.

For a whole batch, the strongest class across its failed jobs wins, in this order: `pr`, then `unknown`, then `flake-suspect`, then `infra`. A batch is therefore `infra` only when every failure is infra.
The failure policy that acts on these classes is C-5, below.

### Failure policy (C-5)

`src/core/plan-failure.ts` runs when a required check on a batch tip is red. The reader fetches a log excerpt for the failed jobs, required jobs first (`src/github/job-logs.ts`: 40 lines from 10 above the first failure marker, then the log's last 12 lines, where the runner's `##[error]Process completed with exit code N.` sits). The batch is then classified and:

| Class | What happens |
|---|---|
| `flake-suspect` | `rerunFailed` for each failed run, once per (batch, run). The batch stays TESTING. A green next attempt merges. A repeat failure is `pr` ("failed again after one rerun"). A first timeout has its own retry as described above. With `rerun_flake_once: false` it ejects at once. |
| `infra` | Never ejects. `counters.consecutiveInfra` goes up. At `infra_breaker_consecutive` the breaker sets a safety pause (cause `breaker`), pages, and drops the batch; every PR keeps its place and is rebuilt after the human safety resume. Below the threshold the failed jobs are rerun once; infra again after that rebuilds the batch (PRs keep their place). A merge or a `pr` failure resets the count. |
| `unknown` | A `classify_unknown` decision with the policy default (`[300, pr]` on ifc-lite). The batch waits. The answer, the default at the deadline, or the default at once when the kill switch is on, is acted on as its class (`flake` → rerun once, `infra` → infra path, anything else → `pr`). |
| `pr` | Eject the culprit with evidence; batches above are rebuilt without it. A batch of several PRs is bisected instead ([Batching](#batching-c-8)). |

**A job GitHub still shows running.** A job counts as finished once it has a conclusion or its run is `completed` (a job with no conclusion in a completed run counts as `cancelled`). GitHub's jobs API has reported a job `in_progress` with `conclusion: failure` for over an hour while its run was completed (sandbox run 46712379857). A rerun is asked only once the run reads `completed`; a 403 "already running" after that counts as a refused request, so after `MAX_RERUN_REFUSALS` (3, spaced 30/60/120 s) infra rebuilds the batch (never ejects) and a flake suspect is `pr`, each with an alert saying GitHub kept refusing. `batch_timeout_min` bounds every wait.

Each failed run attempt is acted on once: `BatchMemory.failures` records the action under `<runId>#<attempt>`, so the same red attempt read on the next tick, before GitHub shows the rerun, changes nothing. `BatchMemory.reruns` holds the runs already rerun. Both are optional, so older stored memory loads.

**Job-log download.** `GET /repos/{o}/{r}/actions/jobs/{id}/logs` needs the App's `actions: read` (the App has `actions: write`, which includes it), takes `Accept: application/vnd.github+json` (GitHub answers `text/plain` with 415, which is how every excerpt was lost on the sandbox) and answers 302 to a signed blob URL valid for one minute. The reader asks with `redirect: 'manual'`, then fetches the `Location` with no `Authorization` and no GitHub headers; a direct 200 body is read too. It keeps the first 1 MiB and the last 64 KiB, stops reading after 8 MiB and then fetches the real end with a `Range` request. A failure is kept with its stage (`logs-request`, `redirect`, `blob-fetch`, `parse`) and HTTP status in the job's `logError`; that and the first marker line (`logMarker`, trimmed and scrubbed of tokens, signed-URL signatures and emails) are written to `ci_runs.jobs_json`, and the stage appears in the classification rule recorded with the decision.

**Fail fast (`queue_ref.fail_fast_jobs`, `src/core/plan-fail-fast.ts`).** `Build + WASM + Rust + Node` reports only after every job it `needs` has finished, so a job that failed in minute 10 used to hold the batch, and every batch stacked on it, until the slowest lane finished (observed 2026-12-06: a job failed at 09:02, the run concluded at 09:35). The optional policy key lists the jobs that aggregate gates, as Actions names them (`*` matches a matrix value). Absent or empty turns fail fast off. The key goes into `.github/queue-bot.yml` only once a Worker that parses it is deployed: an older Worker's strict parser refuses it, and an invalid policy stops every tick. Its value is pinned in `FAIL_FAST_JOBS` (`test/fixtures/fail-fast-jobs.ts`). `test/fail-fast-jobs.test.ts` derives that list from test.yml's `needs:`, leaving out the two jobs the gate excuses and any continue-on-error job, and fails on drift or if the committed key differs from it.

When one of those jobs ends `failure` or `timed_out` on the **bottom** batch (the one on `main`), in a run still going, while the required checks still read pending, the failed jobs are classified:

| Class | What happens early |
|---|---|
| `pr`, `unknown` | `classify_unknown` is asked now; with the kill switch on, its default (`pr`) applies at once. `pr` or the default ejects now (the evidence names the job, marked "failed before the run finished"), discards the batch and rebuilds the ones above. Any other answer waits for the run. `pr` is decided rather than ejected outright because the aggregate's own failure reaches C-5 as "Gate on dependencies", which is `unknown`, so a gated job's failure has always gone through `classify_unknown`; classify.ts has no `pr` signatures, only the catch-all "a named step failed". |
| `flake-suspect`, `infra` | Wait for the run to finish. GitHub can only rerun failed jobs on a completed run. The bot then evaluates the aggregate and its dependencies as described under Failure classes. |

A stacked batch never fails fast: it holds the PRs below it, so its gated job can fail because of a batch that is still testing. When the run finishes with the aggregate `unknown`, C-5 reuses an early decision about the same run attempt (open or answered) instead of asking again. Any other class at the end is judged on its own, so an early `flake` answer never hides a red required job.

Only a job's own conclusion counts. A viewer shard retrying inside its job (`CI_SHARD_RETRY`) has none until the retry ends, and `cancelled` or `skipped` never count. A job whose excerpt the tick could not read waits a tick rather than opening a decision on no evidence. Early records go under `early:<runId>#<attempt>`, apart from C-5's keys. Failed fail-fast jobs on the bottom batch get log excerpts right after the bottom batch's failed required jobs (ahead of stacked batches and already-checked non-ejecting fail-fast jobs).

**CI of a discarded batch is cancelled (`cancelRuns`).** Deleting a queue ref does not stop its runs, and a discarded run kept about 60 jobs on the Team plan's 60 runners. Every batch discard (ejection, hold, new head, broken stack, timeout, breaker) with a tip emits `cancelRuns {batchId, ref, sha}`. The planner only names refs under `queue_ref.prefix`. The executor lists `actions/runs?head_sha=<tip>` (paginated up to 10 pages) and cancels only unfinished runs with `head_sha === <tip>` whose `head_branch` is that exact ref — or `null` after `deleteRef` removes the queue ref, since the batch tip commit is unique to the discarded batch. It needs the App's `actions: write`, the same permission `rerun-failed-jobs` needs. It is best-effort: a 409 (already finished) counts as done, and any other refusal is logged and recorded as `failed`. It never throws and is never retried; the batch is already gone, and the tick goes on. Stray refs that no batch owns are only deleted.

**`failure.rerun_unclassified_once`** (optional, default `false`). The live sandbox run found that a job failing on attempt 1 only was ejected: the sandbox CI mirror's `flake` mode prints `::error::simulated flake …` in a generic `run:` step, which no general rule can tell from a real test failure without overfitting to the sandbox. With the switch on, a failure that only the catch-all rule calls `pr` (a named step failed, no signature matched) is a flake suspect, so it is rerun once and ejected if it fails again. ifc-lite keeps it off, so a real failure still ejects on its first red attempt; the sandbox policy turns it on.

### Batching (C-8)

`src/core/batching.ts`, used by `build` in `plan.ts`, `plan-batches.ts` and `plan-failure.ts`.

- **Size.** A new batch takes up to `batching.max_size` consecutive PRs from the head of the queue while the recent failure rate is below `batching.adaptive_below_failure_rate`. At or above the threshold, or when the rate is unknown, the limit is `batching.min_size`. The optional setting defaults to 1 and must be an integer from 1 through `batching.max_size`.
- **Failure rate.** Per PR, over the last 20 PRs that finished queue testing (`DoMemory.recentOutcomes`). A PR counts as `merged` when it lands from a batch (`recordMerge`) and as `failed` when it is ejected for a real CI failure (`ci-failure`: class `pr`, or `unknown` decided as `pr`). Conflicts, readiness losses, head pushes, timeouts, flake and infra failures are not outcomes. Below 5 outcomes the rate is unknown.
- **What a batch never mixes.** Only queue-policy changes and release trains run alone. Policy isolation keeps the Worker from reading an untested intermediate policy. Release trains start directly on `main`. Perf-ratchet ceiling changes batch normally. A batch never mixes priorities, so a hotfix is batched only with hotfixes, and never mixes bisect groups. Held, workflow-gated, non-`policy.base` and unready PRs are not queued, so they never enter a batch; the batch fills with the next ready PRs.
- **The batch ref.** The tree builder applies each PR's squash in order on the base and records the tree after each one (`entries[].tree`); the tip tree is recorded too (`tipTree`). The last entry's tree must equal the tip tree, or the batch pages and never starts merging.
- **Merging, one squash commit per PR.** Only the tip tree is tested; the intermediate commits on `main` are exact but untested trees, as in Mergify's batch mode. Each entry goes through `merge.ts` like a single PR: `merge.ts` reads `main` fresh right before the merge request (the previous entry's merge commit, or the batch base for the first) and performs **post-merge verification** on the resulting commit's tree (`expectTree`) and single parent (`expectedBaseSha`). If `main` moves inside that one-round-trip window, the merge can land on the new parent and post-merge verification triggers a `tree-mismatch` safety pause that halts further merges (without undoing that commit). One entry lands per tick, because each needs the commit the previous one landed as. `recordMerge` stores that commit on the entry (`mergeSha`); the next tick keeps a partly merged batch only while `main` is still there. Anything else on `main` in between is a safety pause (`base-moved`, from `checkBase` or from `merge.ts`) and nothing more merges. Only after post-merge verification succeeds on the last entry is `main`'s tree guaranteed to equal the tested tip tree; a batch that cannot finish (a new head, retarget, or readiness loss on a later entry, a safety resume onto another `main`, 3 merge refusals, or landing timeout) is dropped with an info alert and its remaining PRs requeued, leaving `main` on an exact but untested intermediate tree until rebuilt.
- **Nothing merges until every entry is ready.** A pending signal on any unmerged entry holds the whole batch, so a batch that starts landing finishes (unless `MAX_MERGE_REFUSALS` is already reached on the next entry, in which case the exhausted batch drops at once).
- **A refused merge never waits for the timeout.** A clean refusal (GitHub did not merge: 405 "Base branch was modified", which GitHub answers right after the entry before landed, 409, 422, or a PR closed or retargeted since testing) is not kept in the ledger and comes back to the planner as `mergeRefused` on the entry. The planner asks again after 30 s, then 60 s; `merge.ts` re-checks `main` and the head before each resend. On the 3rd refusal the batch is dropped at once with an info alert, and its unmerged PRs are rebuilt on the new `main`.
- **Bounded landing.** `batch_timeout_min` never drops a batch that has started landing (it would leave `main` on an intermediate tree for no reason); the refusal bound above and `LANDING_TIMEOUT_MS` (15 min) limit its merges instead: the batch is dropped when 15 min pass with no landed entry, and each landed entry and each safety resume restarts that window. A green batch with nothing merged yet still times out if a pending PR-side check holds it past `batch_timeout_min` + 15 min grace.
- **A stacked failure waits for the batch below.** A stacked batch contains every PR below it, so its red job may be theirs. Its failure is judged only once the batch below has passed; if that one fails, the stacked batch is dropped unjudged (no eject, no outcome), and `batch_timeout_min` bounds the wait. This applies to single-PR stacks too, and is what keeps bisect from ejecting an innocent PR: the singles are stacked, so all of them contain a culprit at the bottom.
- **Bisection.** A real (`pr`) failure of a batch with several unmerged PRs ejects nobody. Each PR gets a bisect group (`EntryMemory.group`) and they go back to the front of the queue in their original order (they keep their readiness time). Up to `batching.parallel` PRs, each is its own group, so the stack retests them all at once, each on the one before; a larger batch is halved. A group that fails again is split again, and a group of one that fails is ejected as before. The failed batch counts no outcome; the culprit counts one `failed`, each innocent PR one `merged`. Flake and infra handling is unchanged for any size.
- **Conflicts** are judged after validating the batch base and preceding prefix. A ready PR that conflicts after unmerged queue entries waits for that prefix or main to change. The Queue check names those earlier PRs. A conflict on main still ejects the conflicting head. A stale build result is discarded.
- **Crash safety.** Unchanged: each `mergeEntry` is journalled and keyed `(batchId, pr, headSha)`. A merge in flight at a restart is recovered with the `expectedBaseSha` the journal holds (the previous entry's commit): landed with the recorded tree on that parent → recorded, and the next tick merges the next entry; not landed and nothing moved → resent once through the checked path; anything else → safety pause. Tested in `test/runtime/batch-merge.test.ts`.
- **Display.** `Queue` checks name the batch's members: `Testing in queue/main/b-0012 with #1, #2, #3`, `Merging from queue/main/b-0012 (2 of 3)`. `/queue status` prints the batch size and the failure rate behind it; `/status` lists each batch's PRs.

## Replay (C-10)

```
node scripts/queue/collect-history.mjs --from 2026-11-24 --to 2026-12-01T15:21:02Z   # read-only gh api, cached in the temp dir
node scripts/queue/metrics.mjs                     # Mergify's headline numbers from the timeline
node scripts/queue/replay.mjs [--strict-checks]    # the bot on the same week, as a markdown report
```

- `test/replay/week-2026-11-24.json.gz` is the recorded week. It holds public PR metadata only: label events, head pushes, check results and queue runs.
- `test/replay/mini-timeline.json` is a hand-built fixture for the tests in `scripts/queue/*.test.mjs`.
- The replay plays the runtime:
  - builds always succeed;
  - each queue-ref run returns the outcome Mergify recorded for the same PR head;
  - when the core asks for a rerun, the simulator consumes the next outcome for
    that head on the same run ID;
  - the recording includes failed step names but no log excerpts. Failures
    without a matching signature use the core’s default decision path;
  - stack-caused failures are dropped: late-changeset false positives, failures beside a PR ahead that failed, and cancelled runs.
- Admission decisions are answered `admit`, and merges happen at once.
- The report counts CI attempts on both sides. A simulated retry keeps the same run ID
  and contributes another attempt. A verdict counts only when the attempt starts and
  settles inside the window before or at discard. At a tied tick, settlement counts
  because the core sees the completed jobs before discarding the ref.
- The report explains every class of divergence.

## Data model changes from the build plan

`src/core/world.ts` follows the build plan's WS-C sketch, with these refinements:

- **`PrState`**
  - New `headRef`, to detect release-train PRs.
  - New `forkWorkflowsApproved`, for the readiness rule on fork PRs whose workflows are not yet approved.
  - New `workflowApproval` (`{ by, atHeadSha, grokRun } | null`), for the workflow-change hold.
- **`RunState` and `JobState`**
  - These are defined here: run id, head sha, ref, attempt, status and jobs.
  - Each job has a name, status, conclusion, `failedStep`, `logExcerpt` and `url`.
- **`Command`**
  - Holds the raw `/queue` comment.
  - `src/core/commands.ts` parses it and `step` applies it (see [`/queue` commands](#queue-commands-srccorecommandsts-srccoreplan-commandsts)).
- **`Action`**
  - `buildBatch` carries `ref` as well as `base`, and `base` is a commit sha.
  - `queueCheck` carries `headSha` and `title` (the one blocking reason) as well as `summary`.
  - `requestDecision` carries a `decisionId`.
  - `startTrain` uses `train` instead of `kind2`.
  - `pause` and `resume` carry `scope` (`manual` or `safety`).
  - New action `shadow` for report-only mode.
  - New type `MutatingAction` names the action kinds that report-only mode suppresses.
- **`DoMemory`**
  - Spelled out: `baseSha`, `baseEquivalent`, `pause` (`{ manual, safety }`, see [Pause semantics](#pause-semantics)), `batches` (`BatchMemory`, in stack order), `entries` (per-PR `EntryMemory`), `decisions`, `priorities`, `lastCheck` and `counters`.
- **`EjectReason`**: `ci-failure`, `conflict` or `not-ready`.
- **Optional policy keys** with defaults:
  - `failure.flake_signatures` defaults to `[]`;
  - `failure.setup_steps` defaults to `Set up job`, `Set up runner`, `Initialize containers`;
  - `readiness.workflow_changes` defaults to `require_maintainer_confirm`, and `maintainers` defaults to `[]`. Both are set in `.github/queue-bot.yml`, which differs from build plan §4.1 only by these two keys.

## Commands and Grok budgets (C-6, G-5)

Added by the `feat/queue-bot-commands` PR; this section is that PR's own.

### Queue admission

A queue label counts only if the latest GitHub label event for it was applied
by a login in the policy's `maintainers` list. Agents operating through that
account can label PRs on its behalf. A label applied by another writer, or one
whose history cannot be verified, does not admit the PR. A maintainer can
remove and reapply the queue label to authorize it. Holds and the normal
readiness gates still apply.

The changesets version PR is the one exception. Release automation applies
`queue` to it as `github-actions`. A PR from this repo's
`changeset-release/<base>` branch into the base, opened by
`ifc-lite-release-bot` (the `RELEASE_PAT` account in `release.yml`), whose
head commit is among the commits read and whose every commit is authored by
that account and signed by GitHub (the release action commits through
the API), is admitted on any applied queue label, whoever applied it:
anyone who can label PRs can queue it. Its label history is not read: it
runs to hundreds of label events, beyond what REST can page back through.
A commit by another author, or made locally with the release account's
email, ends the exception; a writer who pushes an existing signed
release-account commit keeps it.

The world query reads the label events with `timelineItems(last: 100)`, but
GitHub can return fewer nodes than the connection's `filteredCount` (label
events only; `totalCount` counts every timeline item) with both page flags
false: on #12042 it returned the 47 oldest of 56 label events and dropped the
newest `queue`. `src/github/label-provenance.ts` trusts that slice only when
`nodes.length === filteredCount`, every node is a readable label event (a
null node may be the newest event), neither page flag is set, and every
applied queue label has an event in it. Otherwise the verdict comes from:

1. the verdict cached for that PR in the command cursor (`heads[pr].labelEvents`),
   while `filteredCount` is unchanged, so no label event happened since; or
2. `GET /issues/{pr}/events`: page one, then from the `last` page backwards
   along `prev`, at most 10 pages, until each applied queue label's newest
   `labeled`/`unlabeled` event is found. These reads are never conditional: page
   one's ETag can outlive a new event on a later page, and a 304 can omit `Link`.
   A "last" page that itself links `next` means events landed mid-walk, so the
   PR stays unresolved this tick. A label not found within 10 pages is denied
   (and that denial is cached).

The REST reads run after the tick's essential reads (commands, queue refs,
runs, switches), only for readiness-eligible PRs (not drafts, held or other-base
PRs outside a batch), active batch members first, at most 24 requests per tick,
and never below the 10-request queue-action reserve. A PR left unresolved
(deferred, REST error) is never admitted: if it was already queued (batch member
or queue entry) it keeps its label and place but readiness holds it as pending
(`label-provenance`), so a batch holds its merge instead of ejecting it. That
hold never masks a real block (changes requested still ejects), and a
speculative conflict with the queue prefix still defers. Any other unresolved
queue label is dropped. Rate limits still fail the tick.
Separately, the client's ETag store keeps each page's `Link` header and
restores it on a 304 that omits it (a 304 that carries one replaces the stored
link), so `paginate()` keeps its current next links.

### `/queue` commands (`src/core/commands.ts`, `src/core/plan-commands.ts`)

`World.commands` holds the unprocessed `/queue` comments; `step` applies them first, oldest first, before the state machine runs. Every command that is not ignored gets exactly one `comment` action in reply.

| Command | Where | Who | Effect |
|---|---|---|---|
| `/queue hold [reason]` · `/queue release` | PR | write | `label` action adds / removes `queue:hold`, also applied to this tick's PR copy |
| `/queue priority hotfix\|high\|normal` | PR | write | `DoMemory.priorities` |
| `/queue retry` | PR | write | Clears `ejectedHead` so an ejected head is rebuilt; a marked retry counts against `max_attempts_per_finding` per head |
| `/queue decide <id> <verdict> [reason]` | PR (its own decisions) or control issue | write | Answers a pending decision; verdicts are checked per hook; late answers are ignored with a reply |
| `/queue pause [reason]` · `/queue resume` | control issue | write | Manual pause (`source: grok` when marked) |
| `/queue resume safety` | control issue | maintainer, unmarked | Lifts the safety pause and adopts `main` as it is now |
| `/queue approve-workflows` | PR | maintainer, unmarked | Approves the current head and later heads whose workflow files the reader verifies are unchanged |
| `/queue train weekly\|hotfix` | control issue | write; `hotfix` maintainer, unmarked | `startTrain` |
| `/queue status` | anywhere | anyone | Snapshot reply |

- **What counts as a command.** A line that starts with `/queue`, outside fenced or indented code, inline code, block quotes and HTML comments. "please /queue force" mentions a command; it is not one and gets no reply. Only the first command line of a comment runs.
- **Unknown verbs** (`merge`, `force`, `skip`, `bypass`, anything else) are rejected with the list of valid commands. There is no verb that merges.
- **Marker.** A comment is Grok's when `Command.grokRun` is set *or* the body carries `<!-- grok-bot-run: <id> -->`. With the kill switch `on` or `unknown`, such commands are dropped with a reply, whatever the verb.
- **Order of checks:** not a command → ignore; marked + kill switch → drop; malformed → reject; write permission (except `status`); location (global verbs only on the control issue, PR verbs only on a PR); maintainer-only verbs need `policy.maintainers` and no marker.
- **Replies** never contain a line starting with `/queue` (`safeReply`), so the bot cannot read its own reply as a command. The GitHub layer should still skip the App's own comments.
- **Report-only mode.** Label, pause, resume and train actions are shadowed as usual; replies still go out and say that the queue is not acting yet.
- **Idempotency** (a comment applied twice after a restart) is the runtime's job (D-5 idempotency keys); `step` treats `World.commands` as unprocessed.

### Grok budgets (`src/core/budgets.ts`)

Counted from `PrState.grokCommits`: commits with a `Grok-Bot-Run:` trailer, plus an optional `Grok-Bot-Finding:` trailer, filled by the GitHub layer (`parseGrokTrailers` reads both). Limits come from policy `grok.*`; over means strictly more than the limit.

| Budget | Counted as |
|---|---|
| `max_pushes_per_pr_per_day` | Grok commits in the last 24 h, rolling (commits, not pushes: conservative) |
| `max_attempts_per_finding` | Distinct Grok runs per `Grok-Bot-Finding` value; commits without it count only towards the other two |
| `max_concurrent_fixes` | PRs with a Grok commit in the last hour; the fixes that started last are held |

Over budget, the PR gets `queue:hold` (shadowed in report-only mode) and one comment. While it stays over, the label is put back silently if removed. Only an unmarked `/queue release` by a writer lifts a budget hold; Grok commits up to that moment stop counting (`GrokMemory.budgetAcks`). A marked release is refused.

### Stray refs

The sweep also covers the staging namespace the tree builder uses: `queue/main/` → `queue-build/main/` (`stagingPrefix`). The staging ref of an active batch is kept. `World.queueRefs` must list both namespaces.

### Data model additions

- `Command.prHeadSha?` (head when the comment was made), `PrState.grokCommits?` (`GrokCommit[]`) and `DoMemory.grok?` (`GrokMemory`: budget holds, acks, retries) are optional, so worlds and stored memory without them still load.
- New actions: `label` and `cancelRuns` (mutating) and `comment` (not mutating).

## Not yet covered

- Release trains (C-9). `/queue train` is accepted and replies that the train is starting, but the runtime skips the `startTrain` action.

## Runtime

The Worker entry point and environment-specific bindings are in [wrangler.toml](wrangler.toml).

| Module | What it does |
|---|---|
| `src/github/read-world.ts`, `read-world-query.ts` | Builds a `World`: `main` and its tree, `.github/queue-bot.yml` at that sha, one paginated GraphQL query for labelled PRs (plus batch PRs by number and the control issue), refs under `queue/main/` and `queue-build/main/`, Actions runs and jobs for batches under test, and the switches. About 10 requests on a quiet repo, most of them 304s. Also fills `PrState.grokCommits`, `PrState.workflowApproval` and `Command.prHeadSha`, and skips bot comments (including its own replies) as commands. |
| `src/github/apply.ts`, `apply-types.ts`, `apply-recover.ts` | Executes planner actions through `tree-builder.ts` and `merge.ts`, plus `label` and `comment`. Keys each mutating action `(batchId, pr, headSha, kind)`, and a command reply by the comment it answers. `shadow` actions are logged, never executed. Outcomes come back as memory effects that go through the core reducers. A tree mismatch, `main` moving, or an unknown merge outcome sets a safety pause. |
| `src/runtime/tick.ts`, `state.ts` | One tick: finish an interrupted journal, read, `step`, journal the prepared actions, apply them one at a time, persist. |
| `src/runtime/queue-do.ts` | Durable Object `queue:main`: alarm tick (60 s idle, 5 s while work is pending), single flight, `/control` under the same lock, applied before it answers. |
| `src/runtime/worker.ts`, `webhook-filter.ts`, `auth.ts`, `status-page.ts`, `control.ts` | Routes `/webhook` (filter, then a direct, coalesced poke of the object), `/status`, `/control`, `/healthz`. |
| `src/runtime/telemetry.ts`, `migrations/` | D1 tables `ticks`, `ci_runs`, `decisions`, `ejections`, `merges`, `grok_events`. |

### Switches, fail-safe

- `QUEUE_ENABLED` (repo variable): only `true` enables mutations. Missing or unreadable means report-only (shadow).
- `GROK_BOT_KILL_SWITCH` (repo variable): `off` lets Grok traffic through, `on` blocks it, and anything else, including an unreadable value, is `unknown`. An open `grok-bot:halt` item counts as `on`.
- `GROK_MANAGER_ENABLED` (Worker variable): anything but `true` forces the kill switch on inside the Worker. `/control grok-halt` does the same until a maintainer sends `grok-enable`.
- `/status` reports `grokManagerEnabled: true` only when all of these hold: the Worker is configured, the Worker flag is `true`, Grok is not halted through `/control`, the last tick succeeded within the past 10 minutes, and that tick read the kill switch as `off`. When the field is false, `grokHaltReasons` lists the failed conditions.

### Which head a comment was made on

Each `/queue` comment reaches `World.commands` once, through a cursor in DO storage. The first boot starts the cursor at that moment, so older comments are never replayed.

### Reading comments (#13724)

The world query reads the 30 newest comments per PR and the 50 newest on the control issue. `CommandCursor.readAt` is the last read whose commands were handed over, less 5 minutes for clock skew. A window is trusted when it reaches back past `readAt` with no null node in that span. Otherwise the reader lists the target's comments by REST from the start of `readAt`'s hour, so a repeated read can be a 304 (`src/github/comment-read.ts`). A null GraphQL node (#13700) or a window that newer comments overran therefore costs one REST read, not a stopped tick or a lost command. REST leaves out comments GitHub hides, such as a suspended author's, which nobody can see either, so a null only GraphQL returns cannot hold a command. REST filters on the last edit, so older comments it returns because they were edited are dropped. Comments made at or after the tick's GraphQL `Date` header (or local `now` when absent), whose head may postdate the GraphQL read, are left out of both reads; the next tick reads them. The floor reaches back at most an hour, however long ticks failed: commands older than that and past the window are lost, as before. `readAt` stays put while a PR node or the control issue reads as null, since their comments were not read. The REST read stops after 10 pages. If more remain, a PR counts as read in part (its commands wait and its batch freezes) and keeps its own floor (`CommandCursor.floors`, capped at 200 entries) while the rest of the repo moves on, so the skipped comments are read again; a floor is kept too on a tick that does not read its PR, while the read is incomplete or the floor is within the hour horizon. The control issue stops the tick.

A command on a PR read in part waits (see `PlanContext.readInPart`). It is kept in `CommandCursor.pending`, so newer comments cannot push it out of the window, and nothing is asked for it while it waits. Once its PR reads in full it is read again before it applies: its current body, edit time and its author's write permission (asked once per author per tick). An edit that leaves no command, or a deleted comment, drops it. A comment the read no longer lists, where a window or the REST read reaches back past it, was deleted; otherwise it is fetched by id: a 404 or 410 drops it, and any other error — or a transient write-permission error — keeps the command held, unapplied, for the next tick (rate-limit and budget errors still stop the tick). Held commands older than the 1-hour read horizon expire with a one-time retry reply and are marked seen. When `CommandCursor.pending` exceeds 50 entries, oldest waiting commands are evicted before held ones; evicted commands are marked seen and answered once saying no action was taken.

Workflow approvals read only the window and pick the latest unedited, unmarked `/queue approve-workflows` comment by a policy maintainer who still holds write (an edited, marked, revoked or non-maintainer comment cannot approve or withdraw a valid maintainer approval). A null after the latest qualifying approval may be a newer approval that blocks, so it binds nothing; a null before it cannot be, so a fresh maintainer approval clears it. A pending command's head is taken again from the read that applies it. `PrState.approvalUnread` marks a null after the latest qualifying approval that the REST read does not account for: the stored approval is kept but approves nothing, and `/queue approve-workflows` is refused with a reply. REST accounts for a run of nulls only when it lists at least as many comments the window lacks between the run's neighbours, each for one null; another window's copy of a comment never counts. Comments are ordered by creation time, then by id, since GitHub dates them only to the second, and a REST row listed twice counts once. A window GitHub lists out of that order, with a null, binds no approval, since a null's place no longer dates it; a null REST leaves out (hidden, or made after the tick began) stays unread, so the maintainer approves again after it.

`/queue decide` is judged by when its comment was last edited (`Command.updatedAt`), not when the tick reads it. When the plan takes a decision's default it records it as the answer, so an answer written in time but first read after that is still late. When GitHub gives no edit time it is unknown, and the answer is judged at read time.

`Command.prHeadSha` and `WorkflowApproval.atHeadSha` bind a comment to a head only if the comment is newer than both of these:

- the earliest check suite on that commit, which GitHub creates and the author cannot backdate (commit dates can be backdated, so they are not used);
- the time the reader first saw the PR at that head (`CommandCursor.heads`, kept in DO storage). A suite dates the commit, not the moment it became the PR's head: a commit pushed elsewhere first, or a force-push back to an older head, carries old suites, and an approval of the head in between would otherwise bind to it.

A maintainer may approve a same-repository workflow PR before the queue first sees it. For that first read only, the latest [repository activity](https://docs.github.com/en/rest/repos/repos#list-repository-activities) for the exact branch can establish when it reached the current SHA. The push or branch creation must strictly precede the winning approval comment. The check suite is still required. This only binds that comment and leaves the first-seen time for other commands unchanged.

If the evidence is missing or ambiguous (including a push in the same second), the approval does not count. The maintainer comments again.

### Crash safety

A tick writes a journal to DO storage before its first side effect and after each one. The journal holds the stepped memory and every prepared action with its state. A restart finishes the journal before it reads GitHub again:

- `pending` actions run.
- A `started` action is recovered:
  - A merge is checked on GitHub. If it landed with the tested tree, it is recorded. If it never landed and nothing moved, it is resent once through the checked path. Anything else pauses the queue and pages.
  - A build deletes its half-built refs and runs again.
  - A rerun request is not repeated.
- A ledger of finished keys, kept for 7 days, stops a later tick from repeating a mutating action.

Recovery runs before the read, so it also runs on a tick whose read then fails: the journal's actions, planned on an earlier full read, finish, and nothing new is planned. It stays first because the read and the plan start from the recovered memory.

When every tick has failed for 30 minutes, the bot pages the control issue once (`src/runtime/stop-alert.ts`). The control issue comes from the last policy read, even one whose world read then failed. The page says when the stretch began and how many decisions passed their deadline meanwhile. Nothing settles while ticks fail; once they resume, an answer written before the deadline still counts, and otherwise the default applies. `/status` shows when the stretch began. The page has its own 3 requests, so a tick that failed on its budget can still send it. A refused page is tried again on the next failing tick.

### Routes

- `POST /webhook` reads the body with a byte count and answers 413 once it passes 25 MB, with or without `Content-Length`, before checking the signature. `POST /control` does the same at 16 KB before forwarding.
- `POST /webhook` verifies `X-Hub-Signature-256` in constant time. It returns 401 on a bad signature and 503 without a secret. Every verified delivery gets a 202 (see Webhooks). Webhooks only make the next tick come sooner, and a tick always reads GitHub itself.
- `GET /status` serves JSON by default and HTML when the request accepts `text/html`.
- `POST /control` applies the command inside the Durable Object before it answers: the change is written to storage and to the `/status` snapshot, an audit row goes to the D1 decision log inside the same lock (so a pause and a resume land as two rows, in order), and a state change brings the next tick forward to now. A maintainer's pause that arrives while a tick runs is seen by that tick before its next action: from then on it starts no new batch or train (a manual pause still lets running batches merge). A pause is also accepted while an interrupted journal awaits recovery; it is folded into the journal's memory, so the recovery keeps it and starts none of the journal's pending builds. Other state changes get 409 until the recovery is done.
- `POST /control` takes a bearer token from `CONTROL_TOKENS` (`name:token` pairs, tokens of at least 32 characters). The verbs are `status`, `tick`, `hold`, `release`, `priority`, `decide`, `pause`, `resume`, `grok-halt` and `grok-enable`. There is no merge verb. `resume` lifts the manual pause. `{"command": "resume", "scope": "safety"}` is the explicit human lift of a safety pause, and it adopts the current `main`. `retry` and `train` return 501 on `/control`; `/queue retry` works as a PR comment. A token whose name starts with `grok` may only hold, release, set priority, decide and read status, and only while `grokManagerEnabled` is true.

### Going live: `main` must have one writer

`mergeEntry` reads `main` right before `PUT /pulls/{n}/merge` and checks the merged commit's parent after it. GitHub's merge API cannot be conditioned on the base (its `sha` guards only the PR head), so a write to `main` in that one round trip lands before the parent check sees it, and the queue then safety-pauses. Before `QUEUE_ENABLED=true` on ifc-lite, `main`'s ruleset must let only the queue App merge, as Mergify's does today.

### Webhooks

A delivery only brings the next tick forward; the alarm ticks every 60 s (5 s while work is pending) whatever arrives. So `/webhook` spends nothing on a delivery the planner would not react to:

1. Verify the signature (401/503 as above). `ping` gets 200.
2. `src/runtime/webhook-filter.ts` decides from the event and payload alone. Dropped deliveries get `202` with `x-queue-bot: ignored`. Kept: `pull_request` opened/reopened/closed/synchronize/ready_for_review/converted_to_draft/labeled/unlabeled (and edited only when the base changed) on a queue-labelled PR, or labeled/unlabeled with a queue label; `pull_request_review` and `pull_request_review_thread` on a queue-labelled PR; `issue_comment` created/edited with a `/queue` line or on a queue-labelled PR; `push` to `main`, `queue/**`, `queue-build/**`; `label` for a queue label; `check_suite`/`check_run`/`workflow_run` `completed` on a `queue/**` branch. Everything else (unknown events, `assigned`, `review_requested`, title edits, other branches) is dropped. Queue labels are `WEBHOOK_LABELS` (prod mirrors `.github/queue-bot.yml` `labels`; a test keeps them equal), or `queue`, `queue:*` and `grok-bot:*` when it is unset.
3. A kept delivery pokes the Durable Object directly, at most once per second per isolate (`PokeGate`, `x-queue-bot: poked` or `coalesced`). The object brings its alarm forward to one second from now unless an alarm is already due that soon; such a poke touches no storage. A burst of 500 deliveries is one or two pokes and one tick.
4. A poke that throws or answers an error still returns 202: GitHub retries a 5xx, which would turn an outage into a delivery storm, and the alarm ticks anyway. Failures are counted per isolate and written to D1 `decisions` (`tick_id = 'webhook'`, `kind = 'webhook:poke-failed'`, `status` = failures since the last row) at most once a minute.

There is no Cloudflare Queue. It cost three queue operations per delivery (send, read, delete), and CI events on ifc-lite (`check_run`, `check_suite`, `workflow_run`) spent the free tier's 10,000 operations a day; the alarm already gives everything it guaranteed. Cost per delivery now: one Worker request; a kept one adds at most one Durable Object request (coalesced), a dropped one nothing. No queue operations, no D1 writes except the failure row.

**Recommended subscriptions for prod** (the events the planner reacts to faster than the alarm): Pull request, Pull request review thread, Issue comment, Label, Push. Optional: Pull request review, and Check suite (only `completed` on `queue/**` is kept, so it gives a quicker reaction to a finished batch run at the price of a Worker request per CI suite). Do not subscribe to Check run, Workflow run or Workflow job: they fire per job and the planner reads runs itself.

### Not yet built

- The relay to Grok Bot (D-7). `emitEvent` and `requestDecision` are recorded in D1 with `relayed = 0`.
- The nightly export of the decision log to a `queue-log` branch. See the TODO in `src/runtime/telemetry.ts`.

### First sandbox deploy (needs a maintainer)

1. The GitHub App exists: `ltplus-queue-bot` (App ID 6010683, bot login `ltplus-queue-bot[bot]`), installed on `LTplus-AG/grok-queue-sandbox` only (installation 187912239). Both are already in `[env.sandbox.vars]`. Its webhook is inactive and subscribes to no events yet.
2. Run `wrangler d1 create queue-bot-sandbox` and put the id into `database_id`. No Cloudflare Queue is needed (an environment deployed before the queue was removed drops its binding on the next `wrangler deploy`; `wrangler queues delete queue-bot-<env>-webhooks` then removes the queue).
3. Run `wrangler secret put <NAME> --env sandbox` for `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `CONTROL_TOKENS` and later `GROK_RELAY_TOKEN`.
4. Create the GitHub environment `queue-bot-sandbox` with a required reviewer, the secret `CLOUDFLARE_API_TOKEN` and the variable `CLOUDFLARE_ACCOUNT_ID`. Set the repository variable `QUEUE_BOT_DEPLOY_ENABLED=true`, then dispatch the workflow with `target=sandbox`.
5. Activate the App's webhook. Point it at `https://queue-bot-sandbox.<subdomain>.workers.dev/webhook`, use the same secret as `GITHUB_WEBHOOK_SECRET`, and subscribe to the recommended set under Webhooks (pull request, pull request review thread, issue comment, label, push; optionally pull request review and check suite).

Keep `QUEUE_ENABLED` unset (report-only) on the sandbox until the §5 suite starts.

### Runtime tests

`test/runtime/` uses injected doubles: a scripted `fetch` (`test/github/fake-github.ts`), an in-memory DO storage that can crash on the n-th write, and a D1 double that runs every statement against a real SQLite database (`node:sqlite`). The redeploy cases kill a tick on a storage write and resume over the same storage, then check that the merge API was called exactly once.

## Tests

- `test/fixtures/plan-transitions.ts`: the single-tick transition fixtures.
- `test/plan.test.ts` runs those fixtures and checks invariants across all of them:
  - every `mergeEntry` has an `expectTree`;
  - report-only mode emits no mutating action;
  - the kill switch blocks all Grok traffic;
  - nothing merges or builds while safety-paused;
  - nothing new is built while manually paused;
  - a manual pause never changes whether a fixture merges.

  It also runs multi-tick scenarios: E-1, E-8, the release train, and C-8 batching (a batch of 3 landing entry by entry; a failed batch of 3 bisected).
- Separate files test the policy parser, readiness (one case per rule, plus a combined case), the reducers and glob, and classification.

Run them through the root turbo tasks (`pnpm test`, `pnpm typecheck`), as AGENTS.md requires.
