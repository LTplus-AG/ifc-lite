# @ifc-lite/queue-bot

This private workspace package holds the self-built merge queue that will replace Mergify.
`docs/contributing/grok-bot-pipeline-build-plan.md` describes it, in workstreams WS-C and WS-D.
Nothing here is deployed or switched on. `.github/queue-bot.yml` is inert, and Mergify still runs the queue.

## What exists

| Task | Module | What it does |
|---|---|---|
| C-1 | `src/core/policy.ts` | Strict parser for `.github/queue-bot.yml`. An unknown key, a wrong type, an invalid regex or a malformed hook tuple throws `PolicyError`, and the error names the path. |
| C-2 | `src/core/readiness.ts` | Checks a PR against the readiness rules in a fixed order and returns the first one that blocks. That reason becomes the `Queue` check title. |
| C-3 | `src/core/plan.ts`, `plan-batches.ts`, `plan-context.ts`, `order.ts`, `glob.ts` | The state machine. |
| C-3 | `src/core/memory.ts` | Pure reducers for outcomes that only the runtime learns. |
| C-4 | `src/core/classify.ts` | Maps a failed job to `pr`, `flake-suspect`, `infra` or `unknown`. |

`src/core` is pure: it does no network calls and uses no GitHub client and no Cloudflare APIs.
The GitHub side lives in `src/github/` (client, tree builder, merge path). It comes in a separate PR stacked on this one.

## How a tick works

```
World ──▶ step(world) ──▶ { actions, memory }
               │
               └─ plan(world) = step(world).actions
```

1. The runtime reads a `World`, calls `step`, and applies the actions.
2. Once those actions have been applied, the runtime persists `memory`.
3. Some outcomes are known only at apply time: the tree builder's tip and trees, a conflict, a merge that passed its tree check, a tree mismatch.
   The runtime records them with the reducers in `memory.ts`: `recordBuild`, `recordMerge` and `pauseQueue`.
   The next tick plans from the result.
4. `plan` never assumes that a mutating action succeeded. Its actions are idempotent per `(batchId, pr, headSha, kind)`.
   For example, `mergeEntry` is emitted again on every tick until `recordMerge` runs.

### State machine

A PR moves through these states: WAITING → admit hook → QUEUED → TESTING → MERGED, or EJECTED and back to WAITING.

- **Readiness.** A PR stays in WAITING until it is ready. Each change of reason posts a new `Queue` check. An unchanged check is not posted again.
- **Admission.** A PR that becomes ready triggers the `admit` decision request. A PR labelled `risk:high` triggers `admit_high_risk` instead, which has no deadline and defaults to `hold`.
  The deadline default applies on timeout. If the kill switch reads `on` or `unknown`, the default applies at once and no request is made.
- **Ordering.** The order is hotfix (the `queue:hotfix` label), then release train (head branch `changeset-release/*`), then high (`/queue priority`), then normal.
  Within one rank, PRs go first in, first out by the time they became ready, and the lower PR number breaks a tie.
- **Batches.** Each batch holds one PR. Up to `batching.parallel` batches run at once, stacked like Mergify speculative checks: batch N is built on batch N−1's tip.
  A batch is built only once the batch below it has a tip.
- **Singletons.** A PR touching `singletons.paths` (for example `tests/perf-ratchets/**`) runs alone. It waits at the head of the queue until the running batches finish, and nothing stacks on it.
- **Merging.** A green batch merges only when it sits directly on `main` and the queue is not paused. `mergeEntry` always carries the tree the batch tested (`expectTree`).
  After a merge, `memory.baseEquivalent` records the tip whose tree `main` now equals, so a batch stacked on it stays valid.
- **Ejection.** These events eject a PR, delete the batch's ref and rebuild every batch stacked above it:
  - a red required check on the queue ref (`ci-failure`, evidence: job, step, log URL);
  - a tree-builder conflict (`conflict`);
  - a non-transient readiness loss mid-test, such as a new thread or a failed check (`not-ready`).

  After a `ci-failure` or a `conflict`, the same head is not admitted again; a new push resets the PR.
- **No ejection.** In these cases the batch is dropped and the PR goes back to WAITING without an eject:
  - a head push or `queue:hold` mid-test;
  - unlabelling or closing the PR (its `Queue` check gets one closing update);
  - a timeout (`batch_timeout_min`, counted from the start of testing, or from creation for a batch stuck in `building`; it also sends an info alert);
  - a stale base.

  Transient readiness signals, such as GitHub recomputing mergeability or a check going back to pending, never eject a tested PR.
- **`main` moved outside the queue.** The queue pauses with kind `base-moved` and sends a paging alert. Nothing builds or merges until `resumeQueue`.
  `resumeQueue` adopts the current `main`, and the next tick rebuilds the batches on it. No pause of any kind lets a merge through.
- **`QUEUE_ENABLED` off (report-only, shadow mode).** Mutating actions come out as `{ kind: 'shadow', would }` and are never executed. They feed the replay diff (C-10).
  `Queue` checks and decision requests continue. The queue follows `main` instead of pausing, because Mergify is the one merging.
  Batches that were already running are left untouched and merge nothing.
- **Kill switch.** When it reads `on` or `unknown`, there are no `emitEvent` or `requestDecision` actions. Events are also filtered by `grok.relay_events`.

### Failure classes (C-4)

Each signature is a case-insensitive regex. It is tested against `"<job>:<failed step>"` and against the failed step's log excerpt.

| Class | When |
|---|---|
| `infra` | An `infra_signatures` match, a failure in one of the `setup_steps`, or `cancelled` with no failed step |
| `flake-suspect` | A `flake_signatures` match |
| `pr` | A named step failed and nothing points at the runner |
| `unknown` | Everything else, for example `timed_out`, or a failure with no step information |

For a whole batch, the strongest class across its failed jobs wins, in this order: `pr`, then `unknown`, then `flake-suspect`, then `infra`. A batch is therefore `infra` only when every failure is infra.
The failure policy that acts on these classes is C-5: reruns, the circuit breaker, and the `classify_unknown` decision. Today `plan` ejects on any red required check.

## Data model changes from the build plan

`src/core/world.ts` follows the build plan's WS-C sketch, with these refinements:

- **`PrState`**
  - New `headRef`, to detect release-train PRs.
  - New `forkWorkflowsApproved`, for the readiness rule on fork PRs whose workflows are not yet approved.
- **`RunState` and `JobState`**
  - These are defined here: run id, head sha, ref, attempt, status and jobs.
  - Each job has a name, status, conclusion, `failedStep`, `logExcerpt` and `url`.
- **`Command`**
  - Holds the raw `/queue` comment.
  - Parsing it is C-6 (`commands.ts`, not in this PR), and `plan` does not read commands yet.
- **`Action`**
  - `buildBatch` carries `ref` as well as `base`, and `base` is a commit sha.
  - `queueCheck` carries `headSha` and `title` (the one blocking reason) as well as `summary`.
  - `requestDecision` carries a `decisionId`.
  - `startTrain` uses `train` instead of `kind2`.
  - New action `shadow` for report-only mode.
  - New type `MutatingAction` names the action kinds that report-only mode suppresses.
- **`DoMemory`**
  - Spelled out: `baseSha`, `baseEquivalent`, `paused` (with a `PauseKind`), `batches` (`BatchMemory`, in stack order), `entries` (per-PR `EntryMemory`), `decisions`, `priorities`, `lastCheck` and `counters`.
- **`EjectReason`**: `ci-failure`, `conflict` or `not-ready`.
- **Optional policy keys** with defaults, so `.github/queue-bot.yml` stays exactly as in build plan §4.1:
  - `failure.flake_signatures` defaults to `[]`;
  - `failure.setup_steps` defaults to `Set up job`, `Set up runner`, `Initialize containers`.

## Not yet covered

- Batches with more than one PR (C-8). `recordMerge` handles a partly merged batch, but `plan` would rebuild it, which is safe but wasteful.
- Commands (C-6), decision timeouts beyond admission (C-7), and the train (C-9).

## Tests

- `test/fixtures/plan-transitions.ts`: 60 single-tick transition fixtures.
- `test/plan.test.ts` runs those fixtures and checks invariants across all of them:
  - every `mergeEntry` has an `expectTree`;
  - report-only mode emits no mutating action;
  - the kill switch blocks all Grok traffic;
  - nothing merges while paused.

  It also runs two multi-tick scenarios, E-1 and E-8.
- Separate files test the policy parser, readiness (one case per rule, plus a combined case), the reducers and glob, and classification.

Run them through the root turbo tasks (`pnpm test`, `pnpm typecheck`), as AGENTS.md requires.
