# Release Process

This project uses [Changesets](https://github.com/changesets/changesets) for automated version management and publishing to npm and crates.io.

## How It Works

The release process is **fully automated** via GitHub Actions. All you need to do is:

1. Add changesets to your PRs
2. Merge the automated "Version Packages" PR when ready to release

There are two channels:

| Channel | npm dist-tag | When | Install |
|---|---|---|---|
| Stable | `latest` | when the Version Packages PR lands | `npm i @ifc-lite/<pkg>` |
| Nightly | `nightly` | nightly, from `main`'s tip once its CI passed | `npm i @ifc-lite/<pkg>@nightly` |

## Developer Workflow

### Adding Changes (Required for PRs)

When you make changes that should be included in the next release, add a changeset:

```bash
pnpm changeset
```

This will prompt you to:
1. **Select packages** that changed
2. **Choose bump type**: `patch` (bug fix), `minor` (feature), or `major` (breaking change)
3. **Write a description** of the changes (will appear in CHANGELOG.md)

This creates a markdown file in `.changeset/` that describes the change.

**Example changeset:**
```markdown
---
"@ifc-lite/parser": minor
"@ifc-lite/renderer": minor
---

Add support for IFC4X3 entities
```

### What Happens Next (Automatic)

1. **When PR is merged to main**:
   - GitHub Actions runs
   - Changesets bot creates/updates a "Version Packages" PR
   - This PR includes:
     - Version bumps in all `package.json` and `Cargo.toml` files
     - Updated `CHANGELOG.md` with all accumulated changes
     - Synced versions between npm and Rust

2. **When the Version Packages PR merges**, its protected-main push prepares a stable candidate. The build job has no publishing credentials. It checks that the Changesets publish plan contains exactly the changed public versions, packs dependency batches, and clean-installs those tarballs. The run summary identifies the source commit, versions and receipt digest. The upload has a 90-day retention period, subject to repository policy.
3. **Review and approve that run.** The release owner checks the candidate summary, prior versions and npm trusted-publisher inventory. A package name must already exist and its current stable tag must match the previous source version. A first publication has its own maintainer procedure. The `release-publish` job verifies the exact artifact ID, receipt, source and tarballs before attempting registry writes.
4. **Publish and reconcile.** npm publishes the approved bytes in dependency order. Before each write the job checks the exact version and `latest`. An existing version is accepted only when its SHA-512, registry provenance and `latest` match the candidate. After an upload, the writer checks the public tarball SHA-512 and provenance before advancing. It waits up to forty 15-second intervals for visibility without repeating the upload. Package tags point to the reviewed source. Rust keeps its own semver and registry checks and obtains the crates.io token after semver validation. The two registries report their outcomes independently.
5. **Resume an interrupted release by re-running the failed publish job in the same run.** Inspect npm and crates.io first. The successful build job's artifact and receipt are reused, and the protected publish job requires approval for the new attempt. A conflicting version, newer stable tag, unreadable registry, or missing or expired artifact calls for investigation before a further write. Rerunning the build cannot replace the existing artifact.
6. **Verify distribution.** Check the npm and crates.io verifiers and the published scaffold checks. The GitHub Release uses the root `v<version>` tag. A separate `server-v<server-bin version>` release triggers `.github/workflows/server-binaries.yml` to build and attach the native archives.

### Protected recovery of 17.1.0 (#13830)

This temporary exception overrides the automatic stable flow above. Never rerun
the original version push. It still uses the old workflow. Clear obsolete
approvals and reconcile any outstanding releases before landing this change.

#### Actions capacity and cutover

Ordinary merges continue during preparation, approval, publication and
verification. Never request a merge queue pause or defer admissions for a
release. A push classifies in its own run. Recovery holds the
`Release-protected-recovery` concurrency group through verification and tags.
The ordinary stable writer uses that same group after its candidate builds.
Nightly writes only its own dist-tag. Version PR refreshes remain independent.
This does not retire the Version Packages gate on the unfinished train.

GitHub keeps the workflow from each queued run's original revision. Before
using the new recovery group, the release owner inventories the old Release
group and confirms every possible writer there is terminal or safely held.
Record the exact disposition of each old approval before acting on it.
The queue-worker deployment has its own approval and deployment receipt.

#### Maintainer approval

Only `louistrue` (GitHub user 78563314) may start manual operations here.
GitHub may accept a dispatch request from another writer, but the route, nightly
and recovery jobs check both actors before checkout, including on a partial
rerun that reuses earlier routing results. The reusable recovery scaffold
check runs only on the first attempt. Scheduled
nightlies still require approval in the same environment before publishing.

Keep the existing `release-publish` environment (15417404548), its main-only
policy and registry bindings. Require the named maintainer as the sole user
reviewer, allow self-review and prohibit admin bypass. This lets the same
person dispatch and approve, removing independent human approval of the run.
Keep independent code review, artifact verification and run-specific approval.
GitHub approval history identifies the run and environment, not a specific
job. Review each deployment prompt separately, including continuation tags.
Stop if the runner cannot read the policy, bypass flag or approval history.

#### State after the partial Rust publication

Run [50874252583](https://github.com/LTplus-AG/ifc-lite/actions/runs/50874252583)
completed all 49 npm versions and the first seven crates through
`ifc-lite-ffi` at 35.1.0. Cargo passed its plugin flag to Node before
the script name, stopping before the kernel upload. Do not rerun that job
or bootstrap. Use only `continue` for this recovery. Keep the two older
Release deployments held. Inventory other writers before any dispatch.
After a write, retry missing registry reads only. A conflicting record stops
publication. Preserve approvals and safeguards on all runs using older YAML
until those runs are terminal.

The review downloads artifact `17463250999` from review `50855108274`.
Its original receipt SHA-256 must be
`3dd7149e01d5dca31b57202dd604de8fa1cd404895bb8144d97e1262a88b6f65`.
If unavailable, stop. The new receipt embeds this evidence under `prior`
and records the seven public crate checksums and three absent crates.
Verify the fresh receipt and all original archives from the frozen tree.
The original receipt cannot authorize another execution.

#### Common recovery procedure

1. **Land without publishing.** The consolidated version commit #14045
   `b9181251d0ca001bad60dc30d7e643141d33553d` (V) follows #14082
   `91ef7f0ddb1b88a28240ff40fdb11df95aa18e23`. Check the pinned tree
   and sole parent. V remains the server tag target. The package source F is
   #14145 (`ddb1da6e8c6af63c79574c299dddcd3d74940921`, tree
   `20f0e2f2485e2ac461904f32669afb3047b4451c`). Build and pack only from F,
   including the manual param-runtime archive. Use F for crates and scaffold
   verification too. F contains no pending changesets. Never rebuild the seven
   published versions for publication. Check their existing integrity pins.

   Select an independently reviewed green main commit H descending from
   the four-package bootstrap landing `c8f04a7af5518dca2251067e6fb6c68187264649`.
   Record its tree T. Verify that the landing did not publish. Compare the
   reviewed workflow and controller files with the actual dispatch commits.
   Both dispatches may use later protected main commits when these files are
   unchanged. Release jobs extract scripts from F, overlay only the reviewed
   authority, recovery artifacts helper and recovery entry point and detach
   at F. Verify the execution commit against npm provenance and verify the
   frozen package source separately against the receipt. A workflow or
   controller change requires a fresh review. Verify the server-v5.0.0 tag on V
   and download all six archives. Check each against its checksum and GitHub
   digest. Both phases require the server assets and refuse any existing
   root or package tag.
2. **Pin and review.** Independently set repository variable `RECOVERY_TARGET`
   to `H:T:trainHash` using full lowercase Git IDs and the SHA-256 of
   [the exact train](scripts/lib/param-recovery-train.json). On main, the first
   separately authorized Release dispatch uses operation `review`, phase
   `continue` after steps 5 and 6 below, target H, dry_run false, other fields
   empty. It verifies and packs the remaining archives without writer credentials. Record the
   successful run ID, artifact ID and SHA-256 of the downloaded `receipt.json`.
   Verify the receipt, ordered plan, registry observations, manifests and
   tarball hashes against the approved source. The artifact is internal.
3. **Authorize one attempt.** After a separate decision, request `execute`
   on the same target and phase with `review_run`, `artifact_id` and `receipt`
   from step 2. Keep the protected job waiting. Require a single custom
   branch policy for exactly `main`, the sole maintainer reviewer and
   disabled admin bypass on `release-publish`. Keep the main ref itself protected.
   Verify that the runner can read environment restrictions and approvals.
   If any proof is unavailable, stop. Never grant approval from dispatch inputs.
4. **Bind one writer.** Before approving the job, check the actual run ID,
   execution SHA and verified receipt. Obtain the owner's separate confirmation
   for the protected `RECOVERY_APPROVAL` environment secret. Only attempt 1 is
   eligible. Encode IDs as strings. The record has exactly these fields.

   | Key | Value |
   | --- | --- |
   | head, tree, train, versionCommit | H, T, trainHash, V respectively |
   | packageHead, packageTree | F and its full tree ID above |
   | phase, run | bootstrap or continue, execution run ID |
   | review, artifact, receipt | review run ID, artifact ID, receipt SHA-256 |
   | expires | expiry in integer Unix milliseconds |

   Set `scope` to `four-only` or
   `final-three-crates+tags+releases` for the corresponding phase.
   Include `executionHead` with the full execution workflow SHA. The guard
   checks expiry and the frozen working tree before writes. The environment
   approval is separate. Never reuse a record for a different run.

5. **Manual first publication.** Only Louis publishes
   `@ifc-lite/param-runtime@0.2.0`. The automated bootstrap excludes it and
   continuation requires it to exist. No automated writer owns this version.
   Reconcile all prior writers first and do not start continuation until
   the manual result is verified. Verify all seven public integrity and
   provenance records and clean-install the exact archive against them.
   Require an artifact-specific decision, registry absence, the owner account
   and SHA-256 `f7a1cfb26fd03a3c0ef4af1aa89ad1bb0d06e34e0861bb6b89e4dc68ed89c9ee`.
   Publish only that tarball to public npm latest with scripts disabled.
   Verify the public bytes, publisher and latest tag. If the client result is
   uncertain, reconcile the registry before taking any further action.
6. **Review the remainder from scratch.** Verify all eight public artifacts,
   provenance, manual publisher and a clean install. Independently pin
   `RECOVERY_EIGHT` to the SHA-256 of compact JSON in train order for those
   eight rows. Each object has keys `name`, `version`, `integrity` (SHA-512
   SRI), `provenance` (SLSA predicate type, or null if absent on the manual
   package), in that order. The metadata check complements independent
   attestation verification. Repeat steps 2–4 with phase `continue` and
   fresh approvals covering only the remaining 35.1.0 crates
   (`ifc-lite-ifcx-kernel`, `ifc-lite-wasm`, `ifc-lite-geometry-runtime`),
   all 49 package tags on F (including the eight prerequisites), and the root
   release on the original 17.1.0 commit
   `e948ac6af24641e5466746d0f0eb865e8c458dd8`. Leave the server release intact. Obtain separate maintainer permission for the
   exact `ifc-lite-ifcx-kernel` 35.1.0 artifact before authorizing continuation.
   The approved SHA-256 is `59920793e3669522ff993ad43864a01cb6642718673431b2afc51e3b4581a627`.
   Require the hosted review to report this digest. The execution job repeats
   the locked packaging check before crate writes. The npm step verifies all
   49 public archives and latest tags without publishing. Cargo repacks on publication,
   so a dedicated credential provider checks the final upload checksum too.
   A mismatch stops publication and requires reconciliation. Verify the public
   checksum again before tagging.
   The historical 35.0.0 gap is outside this train. Require npm, semver,
   crates and scaffold verification. Recheck the server binaries and checksums
   separately after the sidecar builds.

On controller drift, expired approval, partial failure or ambiguous result,
stop release writes. Requests already sent may finish. Inventory registry
writes, provenance, tags and releases against the approved starting state.
Start a fresh recovery review only if reconciliation proves no writes and
no drift. A partial recovery needs a separately reviewed plan for the remainder.
Never retry the recovery run or reuse approval. Clear the protected record
at termination. Ordinary merges remain independent throughout.

### Nightly releases

The `nightly` job in `.github/workflows/release.yml` publishes [Changesets snapshot](https://github.com/changesets/changesets/blob/main/docs/snapshot-releases.md) versions of every package that has a pending changeset, to the npm `nightly` dist-tag. A nightly version is the next stable version plus the build time and commit, e.g. `@ifc-lite/geo@0.2.1-nightly-20261214135630.g1d07f14` (`snapshot` in `.changeset/config.json`). Internal dependencies point at the nightly versions built with them.

- **What it never does.** It never publishes to `latest`, commits nothing, pushes nothing and creates no git tag: the versioned tree only exists on the runner. Private packages are never published. `scripts/release-nightly.mjs vet` leaves out, with a warning, a stable version in the plan (it belongs to the stable release), a package that is not on npm at all (its first version is published by hand), `@ifc-lite/server-bin` (its binary only exists for stable versions), and every package that depends on one of those.
- **Held back for now.** `create-ifc-lite` 1.16.2 and older pin the newest npm version of `@ifc-lite/data`, `geometry`, `parser`, `renderer`, `server-client` and `server-bin` into new projects, nightlies included. Until a newer `create-ifc-lite` (which skips prereleases) is `latest`, `scripts/lib/nightly-hold.mjs` applies:
  - `prune` removes, on the runner, every changeset entry for one of those six or a package they depend on, so none of them gets a nightly version. The other entries of a mixed changeset stay.
  - Main's source of a held package that lost an entry is then ahead of its npm version, so `vet` also leaves out every package that depends on one at any depth: it would declare the npm version while built against newer source. That leaves few packages (17 on 2026-12-14).
  - `@ifc-lite/lca` is the one exception (`NIGHTLY_ALLOW`). What it depends on is held at its npm version (only while lca is publishable: a private lca holds nothing), and before packing the job packs lca, installs it outside the repo with its dependencies from npm, and runs `scripts/nightly-smoke/lca.mjs`. A failure leaves lca out, and later runs on the same commit do not retry it.
  - Remove the module, the `prune` and `verify` steps and this note once that `create-ifc-lite` is out.
- **When it skips.** The tip is not green yet, main has moved past the run's commit (checked again right before publishing; that skip warns), no pending changesets, or every package's `nightly` tag already names that commit.
- **Which commit.** main's tip, once its `Build + WASM + Rust + Node` has passed, because npm provenance names the commit of the run. It runs at 01:43, 03:43 and 05:43 UTC; a tip still in CI is caught by a later run, and once a commit is out the later runs skip. No green commit in the last 40 fails the run.
- **Why it is in `release.yml`.** npm trusted publishing matches the workflow file and the `release-publish` environment, so the nightly publishes through the same OIDC trusted publisher, with provenance, as the stable release.
- **`@nightly` is not always newer than `latest`.** The tag only moves for packages with pending changesets. After a stable release, a package with no new changeset keeps its older nightly, and a package that never had one has no `nightly` tag at all; install `latest` for those.
- **Run it by hand.** Actions → Release → Run workflow on `main` (it skips while main's tip is still in CI). Tick `dry_run` to version, vet, build and pack without publishing; the run summary lists the versions.

The Python wheel `ifclite-geom` is not part of this flow. It publishes to PyPI from `.github/workflows/python-wheels.yml` when an `ifclite-geom-v*` tag is pushed.

### A Version Packages PR must be fresh when it lands

On pushes to `main`, `version-packages.yml` refreshes the version PR and `release.yml` publishes only from a tree with **no** pending changesets. So a push that carries a Version Packages commit *and* a pending changeset opens a new version PR and publishes nothing (#5647). That happens in two ways:

- The Version Packages PR is stale. It is refreshed by the Version Packages workflow for each push, which lags `main`, and the merge queue (`apps/queue-bot`) tests a temporary batch commit on `main` and squash-merges it onto whatever landed ahead of it. A changeset that landed after the last refresh is still in the tree.
- A PR with a changeset lands in the same push as the Version Packages commit. The merge queue (`apps/queue-bot`, `.github/queue-bot.yml`) ranks the Version Packages PR (`changeset-release/*`) ahead of normal PRs (behind only `queue:hotfix`), waits for active batches to finish, and tests it directly on `main` (never stacked on another batch), so this only happens when merged outside the queue.

The `.github/workflows/version-packages.yml` workflow serializes refreshes independently of the protected release job. It requires the checked-out commit, event SHA and live main tip to agree. A stale run fails and a fresh dispatch on main can repair it. A read-only runner generates the diff. A separate runner checks the release credential quota and applies that diff through the pinned action without installing dependencies. It also repairs private-package annotations on a fresh PR.

During #13830 recovery the writer drafts existing version PRs before regeneration and creates new ones as drafts. Freshness keeps them in draft even with a retained queue label. The queue also requires a successful `Version Packages freshness` status on the PR head at admission and again before merge. Missing or invalid train metadata keeps the fence active. Retirement requires a reviewed change to the gate. Both freshness and generation check version inputs since the merge base, including changeset deletions.

Three checks stop that from passing silently. All run `scripts/check-release-late-changesets.mjs`, which compares the tree with the start of the push: it fails when versions of existing workspace packages moved in that range *and* changesets are pending at the tip.

- **Merge queue (fail closed).** The check is the first step of the `changes` job in `.github/workflows/test.yml`. That job feeds the required `Build + WASM + Rust + Node` check, which the merge queue also requires on `queue/main/b-*` refs. On a pull request or `queue/main/b-*` batch commit it compares the commit with its parent; on `merge_group` it compares the queued commit with the current `main` tip. A failing entry is ejected from the queue (`/queue retry` or a fresh push re-queues it). If it is the Version Packages PR, wait for the Version Packages workflow for the latest `main` push to refresh it, then queue it again. If it is an ordinary PR queued behind the Version Packages PR, queue it again once that PR has landed. On a pull request the check fails the same required check, so a stale Version Packages PR cannot be queued. On a push to `main` the commit has already landed, so it only annotates: failing `changes` there would skip every other lane of that push.
- **Version Packages PR freshness (a draft cannot be queued or merged).** The Version Packages PR's own `pull_request` verdict is not recomputed when `main` moves (#5951). `.github/workflows/release-pr-freshness.yml` runs on every push to `main` and to `changeset-release/main`: it squashes the open Version Packages PR onto the current `main` tip and runs the same script. A stale PR (or one that no longer merges) is converted to a **draft**: GitHub refuses to merge a draft, and the merge queue (`apps/queue-bot`) requires a non-draft PR with zero unresolved threads and green required PR checks. A failing `Version Packages freshness v2` status says why. The queue requires a successful GitHub Actions commit status on the PR head with `Base <full main SHA>` as its description at admission and before landing. The Version Packages workflow for the latest `main` push refreshes the PR, and that push re-runs the workflow, which marks it ready only after the recovery fence is retired. So a drafted Version Packages PR is waiting for its refresh; do not un-draft it by hand. To hold a release, comment `/queue hold`: outside recovery a draft is undone by this workflow, and a removed `queue` label is re-added by the cadence at its next window. The workflow adds no label: a label added and removed on every push filled #13017's label history until the merge queue could no longer tell who had applied `queue`. After main moves, the queue waits for a new verdict even if the PR head is unchanged. On restart, unlanded release merges return to planning for the same check.
- **Release backstop (fail loudly).** If such a push reaches `main` anyway, the Release route fails the late-changeset check before publication. The independent Version Packages workflow can still repair the PR. Wait for recovery retirement and merge the refreshed version PR alone.

## Release Workflow Diagram

```
PR with changeset → Merge to main → "Version Packages" PR created
                                            ↓
                                    Review & Merge
                                            ↓
                    Build → Publish npm → Publish Rust (9 crates)
                                            ↓
                    Create GitHub Release v<version>
                    + server-v<server-bin version> → Build server binaries (6 platforms)
```

> See [version PR refresh](.github/workflows/version-packages.yml) and [publication](.github/workflows/release.yml).

## Manual Release (Emergency Only)

If you need to manually release:

```bash
# 1. Add changeset if you haven't
pnpm changeset

# 2. Bump versions
pnpm version

# 3. Commit changes
git add .
git commit -m "chore: version packages"

# 4. Build and publish
pnpm release
```

## Version Synchronization

Packages are versioned independently:

- **Independent versioning**: `@ifc-lite/*` packages only bump when they have their own changeset or when Changesets propagates an internal dependency update
- **Automatic sync**: `scripts/sync-versions.js` syncs the root package version, `Cargo.toml` workspace version, and internal Rust workspace dependency versions to the highest released workspace package version
- **Dependency propagation**: `updateInternalDependencies: "patch"` keeps dependents aligned when an internal package version changes
- **Rust-only majors**: `rust-major-offset.json` records how many majors ahead of npm the published crates run. `sync-versions.js` applies `majorOffset` to the Rust manifests only; npm, the root `package.json` and the `v*` tag keep the version changesets chose. At `0` both sides carry the same string. For each new Rust-only major, increment the offset exactly once, append the previous `latestBreak` to `reason` with exactly one separating space, rotate `latestBreak` to the new break, and append its issue/PR references to `refs`. `pnpm check:rust-major-offset` fails CI when the manifests and that five-key metadata contract disagree; see [docs/contributing/release.md](docs/contributing/release.md#expressing-a-rust-only-major)

## Publish Authentication

No long-lived registry tokens are stored as secrets. The release workflow uses
OIDC trusted publishing for both registries:

- **npm**: the workflow's `id-token: write` permission plus the npm CLI's OIDC
  handshake mints a short-lived credential at publish time (with SLSA
  provenance). New packages need one manual first publish before trusted
  publishing can take over.
- **crates.io**: `rust-lang/crates-io-auth-action` exchanges the workflow's
  OIDC token for a short-lived crates.io token.
- `GITHUB_TOKEN`: automatically provided by GitHub Actions.

### Release credential

The git side of a release authenticates with `secrets.RELEASE_PAT`: changesets/action's version commit and push to `changeset-release/main`, opening and updating the Version Packages PR, its per-package tags and GitHub releases on the publish path, the `v*` and `server-v*` tag pushes, and the server-bin GitHub release (`server-v<server-bin version>`, a namespace of its own so it cannot collide with a root `v*` release, #6900). (The root `v*` GitHub release uses `GITHUB_TOKEN`.) It cannot be `GITHUB_TOKEN` throughout: events that token creates do not start workflows, so the version PR would never get its required checks (#766) and `server-binaries.yml` would never see `release: published`.

A PAT spends its **owner's** hourly API quota (5,000 REST and 5,000 GraphQL points), shared with everything else that account does. If agent sessions or scripts run `gh` as the same account, they drain it and the Release run fails mid-job (#5693). So the PAT must belong to an account that nothing else uses:

1. Create a dedicated machine account (for example `ifc-lite-release-bot`) and give it **Write** access to `LTplus-AG/ifc-lite`. If the `main` ruleset restricts who may push `changeset-release/main` or create tags, allow this account too.
2. As that account, create a fine-grained PAT with **Resource owner: LTplus-AG**, repository access **Only select repositories: ifc-lite**, and repository permissions at least those of the current `RELEASE_PAT`: **Contents: Read and write**, **Pull requests: Read and write**, and **Workflows: Read and write** (the version branch is reset onto `main`, whose history changes `.github/workflows/`; Metadata: Read is implied). Set an expiry and note the rotation date.
3. If the organization requires approval for fine-grained PATs, approve the request (Organization settings, Personal access tokens, Pending requests). An unapproved token can still read `/rate_limit`, so the quota check below would pass and the run would fail at its first push.
4. Replace the **repository** secret `RELEASE_PAT` (Settings, Secrets and variables, Actions) with it. No workflow change is needed.
5. Never log agent sessions or local tooling in with this token.

Queue-bot admits the Version Packages PR by this account's login (`RELEASE_PR_AUTHOR` in `apps/queue-bot/src/github/label-provenance.ts`). If the PAT moves to an account with another login, change that constant too, or the release PR loses automatic admission and falls back to ordinary label provenance, which admits a maintainer's `queue` only when the latest event for that label can be verified: from the GraphQL label history when it is complete, or from REST issue events within the 10 pages queue-bot reads.

Both the protected publish job and the separate Version Packages writer run `scripts/check-release-credential-quota.mjs` before using the release credential for writes. It checks both API buckets, waits up to 20 minutes for a near reset and reports the account and reset time on failure.

## FAQ

### Q: Do I need to update version numbers manually?
**A:** No! Changesets handles all version bumps automatically.

### Q: When do packages get published?
**A:** Stable versions, to `latest`, only when the "Version Packages" PR is merged to main. Nightly snapshots, to `nightly`, once a day; see [Nightly releases](#nightly-releases).

### Q: Can I see what will be released before publishing?
**A:** Yes! Review the "Version Packages" PR to see all version bumps and CHANGELOG entries.

### Q: What if I forget to add a changeset?
**A:** The "Version Packages" PR won't include your changes. Add a changeset and push to main - the bot will update the PR.

### Q: Can I release a single package?
**A:** Yes. Packages version independently, although Changesets will still bump dependents when internal package ranges need to stay aligned.

### Q: What if publishing fails?
**A:** The workflow has built-in retry logic. `scripts/release-crates.mjs` publishes the crates in dependency order and waits for each one to appear in the crates.io index before publishing the next. If a version is already published, it's skipped safely.

## Best Practices

1. **Add changesets in feature PRs**: Include the changeset file in your PR for review
2. **Clear descriptions**: Write good changeset descriptions - they become your CHANGELOG
3. **Appropriate bump types**:
   - `patch`: Bug fixes, docs, tests
   - `minor`: New features (backwards compatible)
   - `major`: Breaking changes
4. **Batch releases**: Don't merge "Version Packages" PR immediately - let multiple changes accumulate
5. **Review before release**: Always review the "Version Packages" PR before merging

## Troubleshooting

### Changesets bot isn't creating a PR
- Check that changesets exist in `.changeset/` (not just README.md and config.json)
- Verify GitHub Actions has write permissions
- Check workflow logs in Actions tab

### Publishing fails
- Confirm the release workflow requests `id-token: write` (required for the OIDC handshake) alongside the other GitHub Actions permissions
- Verify the npm trusted-publisher config lists this repo + workflow for the `@ifc-lite/*` packages
- For a brand-new package, do the one-time manual first publish before trusted publishing can take over
- For Rust: confirm the crates.io trusted-publisher config is set for the crate
- Check if versions already exist on registries

### "Release credential out of API quota"
- Something else that uses the `RELEASE_PAT` account spent its hourly quota. Nothing was pushed or published; re-run after the reset time in the error. To stop it recurring, see [Release credential](#release-credential).
- On a release commit the publish verifier jobs still run (they are `always()`) and report every new version as missing. That follows from the stopped run, not a separate failure; the re-run publishes and they go green.

### "Release credential unreadable"
- `GET /rate_limit` failed with `RELEASE_PAT`: the secret is missing, expired or revoked. Rotate it as in [Release credential](#release-credential).

### "Release commit still carries changesets"
- The Version Packages PR was stale when it merged or was queued. See [A Version Packages PR must be fresh when it lands](#a-version-packages-pr-must-be-fresh-when-it-lands).

### Versions out of sync
- Run `node scripts/sync-versions.js` to realign the root `package.json`, the
  Cargo workspace version and the internal Rust dependency versions with the
  highest workspace package version. Do not run `pnpm version` for this: it
  runs `changeset version` first, which consumes every pending changeset.
- Commit the changes and push

## Migration Notes

This project migrated from manual versioning to Changesets. The old workflow:
- ❌ Manual version bumps in multiple files
- ❌ Manual git tags
- ❌ Publishing on every push to main
- ❌ Error-prone and easy to forget steps

The new workflow:
- ✅ Automated version bumps
- ✅ Single source of truth (changesets)
- ✅ Publishing only on explicit merge
- ✅ Clear audit trail via "Version Packages" PR
