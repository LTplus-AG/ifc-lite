# Development Setup

Choose the tools for the work you plan to do. After [installing dependencies](#2-install-dependencies), run commands from the repository root.

| Goal | What you need |
|------|---------------|
| Check TypeScript | Node.js and pnpm. The repository includes the WASM type declarations. |
| Run the viewer | Node.js, pnpm and a WASM runtime. Fetch the published runtime or build it from source. |
| Run Rust tests | Rust via rustup. Cargo reads the pinned toolchain in the checkout. |
| Test local WASM changes | Node.js, pnpm, Rust and `wasm-pack`. Use the [real WASM checks](testing.md#real-wasm-checks). |

## Prerequisites

### Required Tools

| Tool | Version | Purpose |
|------|---------|---------|
| Node.js | 22.x from 22.22.3, or 24.x from 24.11.1 (not 23) | JavaScript runtime (`engines` in `package.json`) |
| pnpm | 10.x (`engines` requires 10.0+) | Package manager (pinned via `packageManager: pnpm@10.8.1`) |
| Rust | pinned nightly | WASM compilation; `rust-toolchain.toml` pins the nightly channel and the `wasm32-unknown-unknown` target, and rustup installs both automatically on first use in the repo |
| wasm-pack | 0.14+ | WASM toolchain (only needed to rebuild WASM; see `pnpm build:wasm:fetch` below) |

### Installing Prerequisites

Choose one platform below. The Rust and `wasm-pack` steps are optional for
TypeScript work. If Corepack is available, use `corepack enable` instead of
the global pnpm install.

=== "macOS"

    ```bash
    # Install Node.js via Homebrew
    brew install node@22
    export PATH="$(brew --prefix node@22)/bin:$PATH"

    # Install pnpm
    npm install -g pnpm@10.8.1

    # Install Rust (rustup reads rust-toolchain.toml and installs the
    # pinned nightly plus the wasm32-unknown-unknown target automatically)
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

    source ~/.cargo/env
    cargo install wasm-pack
    ```

=== "Linux"

    ```bash
    # Install Node.js (Ubuntu/Debian)
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    sudo apt-get install -y nodejs

    # Install pnpm
    npm install -g pnpm@10.8.1

    # Install Rust (rustup reads rust-toolchain.toml and installs the
    # pinned nightly plus the wasm32-unknown-unknown target automatically)
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
    source ~/.cargo/env

    # Install wasm-pack
    cargo install wasm-pack
    ```

=== "Windows"

    ```powershell
    # Install Node.js via winget
    winget install OpenJS.NodeJS.LTS

    # Install pnpm
    npm install -g pnpm@10.8.1

    # Install Rust via rustup-init.exe (download from https://rustup.rs).
    # rustup reads rust-toolchain.toml and installs the pinned nightly
    # plus the wasm32-unknown-unknown target automatically.

    # Install wasm-pack
    cargo install wasm-pack
    ```

On Windows, check that the installed LTS release matches the supported
Node.js range above. Reopen the terminal after installing Node.js or rustup so the
new commands are available. The WASM build launcher looks for Git Bash
on Windows. If needed, set `BASH_PATH` to the path of its `bash.exe`.

## Clone and Build

### 1. Clone Repository

```bash
git clone https://github.com/LTplus-AG/ifc-lite.git
cd ifc-lite
```

The sample `apps/viewer/public/samples/hello-wall.ifc` ships in Git. The
larger test corpus is fetched separately. Git LFS is unnecessary for a new
clone. If you have old LFS hooks, see [push troubleshooting](#push-fails-with-you-need-push-access-to-upload-git-lfs-objects).

### 2. Install Dependencies

```bash
node --version
pnpm --version
pnpm install
```

Check the versions against [Required Tools](#required-tools). If you only
need to check TypeScript, run `pnpm typecheck` now. It builds workspace
dependencies and checks test sources too. You can stop here for that task.

### 3. Fetch Test Fixtures

For a first parser check, fetch and verify just one model:

```bash
pnpm fixtures ara3d/AC20-FZK-Haus.ifc
pnpm fixtures:check ara3d/AC20-FZK-Haus.ifc
```

The check reads the local file and reports `all 1 fixtures present and verified`.
If it reports a missing file or a size or hash mismatch, repeat the fetch.
For an unknown path, copy the exact spelling from `tests/models/manifest.json`.
Omit the path from both commands to fetch and verify the whole corpus.
The viewer can start without these fixtures.

### 4. Build All Packages

For the viewer, choose one runtime source **before** building:

- **Published runtime.** Without Rust, run `pnpm build:wasm:fetch`. It installs
  the engine from `@ifc-lite/wasm` and context metadata WASM from `@ifc-lite/tiles3d`.
- **Local source.** With rustup and `wasm-pack` installed, the workspace build
  invokes the WASM builds. Use this route to exercise local Rust changes.

Run `pnpm build` to build the workspace and exit. If you want to start the
viewer immediately, `pnpm dev` already runs this build before launching Vite.

### 5. Verify Build

Run `pnpm dev` if the server is not running. Open the URL printed by Vite
and load `apps/viewer/public/samples/hello-wall.ifc`.
Look for the wall in the 3D view. Stop the server with Ctrl+C.

For a separate parser check, use the model from step 3:

```bash
pnpm test --filter=@ifc-lite/parser -- src/parse-model.test.ts
```

Look for the selected file in Vitest's results. Its ArchiCAD case skips if
the model is missing. See [Testing](testing.md) for broader validation.

## Project Structure

```
ifc-lite/
├── Cargo.toml             # Rust workspace root (members under rust/ and apps/server)
├── rust/                  # Rust crates
│   ├── core/              # ifc-lite-core (STEP parser)
│   ├── geometry/          # ifc-lite-geometry (geometry kernel, CSG)
│   ├── processing/        # ifc-lite-processing
│   ├── clash/             # ifc-lite-clash
│   ├── export/            # ifc-lite-export
│   ├── ffi/               # ifc-lite-ffi (native bindings)
│   ├── wasm-bindings/     # ifc-lite-wasm (WASM crate)
│   ├── python/            # ifclite-geom PyO3 wheel (excluded from the workspace)
│   └── ...                # landxml, geometry-runtime, diff, cache, git, testkit, and more
├── packages/              # TypeScript packages (@ifc-lite/*)
│   ├── parser/            # @ifc-lite/parser
│   ├── geometry/          # @ifc-lite/geometry
│   ├── renderer/          # @ifc-lite/renderer
│   ├── query/             # @ifc-lite/query
│   ├── data/              # @ifc-lite/data
│   ├── export/            # @ifc-lite/export
│   ├── wasm/              # @ifc-lite/wasm (built bundle in pkg/)
│   └── ...                # cli, sdk, mcp, ids, bcf, collab, and more
├── apps/
│   ├── viewer/            # Viewer app
│   ├── viewer-embed/      # Embeddable viewer
│   ├── server/            # HTTP server (Rust)
│   ├── landing/           # Landing page
│   └── ...                # certify-web, certify-service, cloud-service, ...
├── examples/              # Example projects (also pnpm workspace members)
└── docs/                  # Documentation (MkDocs)
```

## Development Workflow

### Watch Mode

After an initial build, start a TypeScript compiler in watch mode from the
root. Choose the package you are editing:

```bash
pnpm --filter @ifc-lite/parser dev
# Or, in a separate terminal
pnpm --filter @ifc-lite/renderer dev
```

### Running the Viewer

Use `pnpm dev` for a full build and launch. If dependencies and the runtime
are already built, start only Vite with `pnpm --filter @ifc-lite/viewer dev`.
Open the printed URL (the configured port is 3000).

### Building WASM

```bash
pnpm build:wasm
```

The output goes to `packages/wasm/pkg/`. This needs the pinned nightly
toolchain and `wasm-pack`. Without a Rust toolchain, use
`pnpm build:wasm:fetch` to download the prebuilt bundle from npm.

### Running Rust Tests

The Cargo workspace root is the repo root:

```bash
cargo test --workspace
```

### Generating Documentation

**Rust Documentation (rustdoc):**

```bash
# Generate and open in browser (from the repo root)
cargo doc --no-deps --open

# Generate for a specific crate
cargo doc -p ifc-lite-core --open

# Generate without opening
cargo doc --no-deps
# Output: target/doc/<crate_name>/index.html (e.g. target/doc/ifc_lite_core/)
```

**MkDocs (Project Documentation):**

```bash
# One-off: install MkDocs and plugins
pip install -r requirements-docs.txt

# Serve the docs site
pnpm docs:serve
# Opens at http://127.0.0.1:8000
```

## IDE Setup

### VS Code

Install recommended extensions:

```json
{
  "recommendations": [
    "rust-lang.rust-analyzer",
    "tamasfe.even-better-toml",
    "bradlc.vscode-tailwindcss",
    "oxc.oxc-vscode"
  ]
}
```

### Settings

!!! note "No Prettier, no ESLint, and no format-on-save"

    This repo has no `.prettierrc` and no ESLint config, and neither is a
    devDependency. Linting is [oxlint](https://oxc.rs/) via `pnpm lint`, whose
    ERROR tier is the CI gate. Turning on format-on-save with a formatter the
    repo does not configure reformats files against nobody's settings and
    buries the real diff — the same reason `cargo fmt` is never run repo-wide
    here (see AGENTS.md).


```json
{
  "[rust]": {
    "editor.defaultFormatter": "rust-lang.rust-analyzer"
  },
  "rust-analyzer.cargo.features": "all"
}
```

## Common Tasks

### Adding a Dependency

TypeScript packages:

```bash
cd packages/parser
pnpm add new-package
```

Rust crates:

```bash
cd rust/core
cargo add new-crate
```

### Creating a New Package

```bash
mkdir packages/new-package
cd packages/new-package

# Initialize
pnpm init
```

`pnpm-workspace.yaml` already includes `packages/*`, so the new directory is a
workspace member with no further registration. A published package also needs
a `README.md` (`pnpm docs:check-readmes`), a changeset (`pnpm changeset`), and
an API-surface snapshot entry (`pnpm api-surface:update`).

### Updating Dependencies

```bash
# TypeScript
pnpm update -r

# Rust
cargo update
```

## Troubleshooting

### WASM Build Fails

- **Missing exports.** The fetcher checks the engine against the committed
  `packages/wasm/pkg/ifc-lite.d.ts`. To replace a stale local runtime, run
  `pnpm build:wasm:fetch --force`. If the published engine also lacks required
  exports, build from source with `pnpm build:wasm`. The fetcher leaves the
  declarations intact and refuses an incompatible replacement.
- **Engine installed but context WASM missing.** The fetch can exit with an
  error after installing the engine. Install `wasm-pack` and run `pnpm build`
  to build the tiles3d context module as well. For a partial test run in a
  POSIX shell, `IFC_LITE_ALLOW_MISSING_CONTEXT_WASM=1 pnpm test` allows
  tests that require the missing context module to skip.
- **Build reused a runtime or only found declarations.** Check
  `rustup show active-toolchain` and `wasm-pack --version` from the checkout.
  For a build that must compile current Rust sources, use the
  [real WASM checks](testing.md#real-wasm-checks).

### Node Modules Issues

```bash
# Clean install (keep pnpm-lock.yaml; it is the source of truth)
rm -rf node_modules
pnpm install
```

### TypeScript Errors

Run `pnpm typecheck` from the root so Turbo builds upstream declarations.
If an imported workspace package still exposes stale types, use
`pnpm build` with a [runtime installed](#4-build-all-packages), then repeat
the root check. Test source errors are included in that check.

### A gate judges my branch against a stale `main`

Several scripts compare your branch with `main` when you give them no base:
`scripts/check-module-size.mjs`, `scripts/check-source-text-assertions.mjs`,
`scripts/check-raw-entity-enumeration.mjs`, the base-freshness sweep
(`scripts/lib/base-freshness-io.mjs`) and `scripts/perf/ab.sh`. They find
`main` through the remote whose URL is `LTplus-AG/ifc-lite`, not through the
remote's name, so a clone made from a fork needs no flags as long as the
canonical repository is one of its remotes and has been fetched:

```bash
git remote add upstream https://github.com/LTplus-AG/ifc-lite.git
git fetch upstream +refs/heads/main:refs/remotes/upstream/main
```

What each situation resolves to (`scripts/lib/canonical-remote.mjs`):

| Situation | Base used |
|---|---|
| `origin` is `LTplus-AG/ifc-lite` (a direct clone, every CI checkout of it) | `origin/main` |
| `origin` is a fork and another remote is `LTplus-AG/ifc-lite` | `<that remote>/main` |
| You pass a base (`--base <ref>`) | exactly that ref; the remotes are not consulted |
| No remote is `LTplus-AG/ifc-lite` (a fork's own CI, a mirror) | `origin/main` |
| The canonical remote exists but its `main` was never fetched | each script's own behaviour for a missing base, naming the ref to fetch: locally, `check-module-size` and `check-source-text-assertions` fall back to `refs/heads/main` and warn, while under CI there is no fallback and both fail closed; `check-raw-entity-enumeration` fails; `ab.sh` falls back to `HEAD~1`; the base-freshness sweep falls back to `HEAD` and refuses unless that is the `main` GitHub reports |

`scripts/perf/ab.sh <fixture> --print-base` prints the base it would build,
without building anything.

### Push fails with "You need Push access to upload Git LFS objects"

Verbatim output from a real push of a text-only commit to a contributor's fork.
The push dies while Git LFS is uploading objects, before any ref reaches the
remote.

```
batch response: You need Push access to upload Git LFS objects.
Uploading LFS objects:   0% (0/80), 0 B | 0 B/s, done.
error: failed to push some refs
```

The 80 is not your commit: it is the number of Git LFS pointer blobs this
repository's history still holds, as counted over the refs of a plain clone.
`git lfs ls-files --all` in a fresh clone prints the same 80 files. Your own
clone may report more, because `--all` walks every ref it has and a long-lived
clone also has remote-tracking refs for forks. None of those objects are at
HEAD: no `.gitattributes` in this repo declares `filter=lfs` any more.

Three fixes, least invasive first. Fixes 2 and 3 both touch a hooks directory
that may not be the one you think, so read
[Check which hooks directory you are about to change](#check-which-hooks-directory-you-are-about-to-change)
before picking either.

```bash
# 1. Change nothing on disk, get this one push out.
#    Skips EVERY pre-push hook, not just the Git LFS one.
git push --no-verify <remote> <branch>

# 2. Narrowest lasting fix: this hook only, no config touched.
#    Read it first (see below) and delete only if it is git-lfs's.
rm "$(git rev-parse --path-format=absolute --git-path hooks)/pre-push"

# 3. Whole-clone fix: removes the hooks and this clone's lfs filters.
git lfs uninstall --local
```

Two cautions on the first two.

`--no-verify` skips **all** pre-push hooks. If your clone runs anything else at
push time, run those checks yourself before leaning on it.

Before running the `rm`, read the file. A hook git-lfs wrote is a shebang, an
optional "is git-lfs installed" guard, and `git lfs pre-push "$@"`, and dropping
it costs nothing here because this repo has no LFS content. If yours also runs
your own commands, delete only the git-lfs lines and keep the rest.

`--local` is clone-scoped in its **config** effect. Per
`git lfs uninstall --help` it removes the lfs smudge and clean filters from
this repository's git config instead of the global `~/.gitconfig`, so Git LFS
keeps working in your other repositories. `git lfs install --local` puts this
clone's LFS setup back if you ever need it.

#### Check which hooks directory you are about to change

`git lfs uninstall` also deletes git-lfs's hook files, and `--local` does not
scope that part. The hooks it deletes are the ones in whatever `core.hooksPath`
resolves to, which is not always the `.git/hooks` of the checkout you are
standing in:

- every **linked worktree** of a clone resolves to the main clone's
  `.git/hooks`, with nobody having configured anything;
- `core.hooksPath` can be set, locally or globally, to an absolute path in a
  **different repository**, and then that repository's hooks are the ones on
  the chopping block.

Measured with git-lfs 3.7.1 and git 2.50.1: `git lfs uninstall --local` run
inside a repo whose `core.hooksPath` pointed at another repository's
`.git/hooks` deleted that other repository's `pre-push`, `post-checkout`,
`post-commit` and `post-merge`. An unrelated `pre-commit` in the same directory
survived, so it removes git-lfs's own hooks rather than everything, but the
repository that owned them is now without a `pre-push`, and per
`git lfs pre-push --help` that hook is what uploads a commit's LFS objects.
Pushes from that repository silently stop uploading them.

It only deletes a hook whose body it recognises as one it wrote: given a
hand-edited body it prints `Hook already exists: <name>` and leaves the file.
That is a narrower blast radius than the paragraph above might suggest, but it
is not a safety net, because the hooks git-lfs installed are exactly the ones
it recognises.

This directory-resolution surprise is not hypothetical here. An earlier,
automated version of `pnpm check:git-lfs` could delete the hooks itself; run
from a throwaway directory, it resolved through `core.hooksPath` and deleted
the real clone's hooks. That is why the check is detection-only now and prints
commands for you to run instead. The same resolution applies to the commands.

So before running fix 2 or fix 3, print the directory and satisfy yourself that
no other checkout shares it:

```bash
git config --get core.hooksPath                         # empty means unset
git rev-parse --path-format=absolute --git-path hooks   # what will be changed
```

If it is shared, fix 1 is the one that touches nothing. Reach for fix 2 only
once you know the checkout that owns that directory does not need its
`pre-push`.

`pnpm check:git-lfs` reports whether your clone has the leftover hooks and
never writes anything. Two things about it are worth knowing before you read
its output: it inspects the repository the script file lives in, not your
current directory, and the hooks directory it names is that same
`core.hooksPath` resolution, so it names the directory for you and warns when
`core.hooksPath` is set. It only stays quiet about the hooks when a
`filter=lfs` rule actually applies to a path in your checkout, which it asks
`git check-attr`; a stale rule matching nothing does not buy silence. Run it
again after the fix; if a hook is still listed, read that file and delete it
yourself.

Who hits this: clones made before this repo retired Git LFS, and clones where
someone ran `git lfs install`. A clone made today is unaffected; cloning this
repository now leaves `.git/hooks` with nothing but git's own `.sample` files.

What is happening: `git lfs install` leaves a `pre-push` hook in `.git/hooks`,
and hooks are not version-controlled, so retiring LFS on a branch cannot remove
a hook that already exists in your clone. The hook asks git which objects are
about to be pushed with `git rev-list --objects <sha> --not --remotes=<remote>`.
When your clone has no remote-tracking refs for that remote, which is the normal
state right after `git remote add fork ...`, the `--not` side excludes nothing,
so the range widens to the entire history, which still contains LFS pointer
blobs from before the migration. git-lfs queues every one of them for upload,
and the push fails while it is uploading them, even though the commits you are
pushing contain only `.ts`/`.md` files. Fetch from that remote once, so the
clone has remote-tracking refs, and the same push queues nothing: the same
mechanism seen from the other side.

Why the LFS server refuses the upload is not something we have reproduced, so
this page does not guess at it. The fix does not depend on the answer: stop the
hook from offering the objects and the push goes through.

## Contributing Changes

### 1. Create a Branch

```bash
git checkout -b feature/my-feature
# or
git checkout -b fix/bug-description
```

### 2. Make Changes

Make your changes and test them:

```bash
# Run tests
pnpm test

# Type check and lint
pnpm typecheck
pnpm lint

# Build to verify
pnpm build
```

### 3. Create Pull Request

Push your branch and open a PR on GitHub:

```bash
git push origin feature/my-feature
```

If the push fails with `You need Push access to upload Git LFS objects`,
`git push --no-verify` gets it out unchanged; for the lasting fix, and for the
one thing to check before you run it, see
[Push fails with "You need Push access to upload Git LFS objects"](#push-fails-with-you-need-push-access-to-upload-git-lfs-objects).

**PR Requirements:**
- All tests pass
- Code builds successfully
- Clear description of changes
- `Closes #<issue>` naming an issue labelled `ready`, unless a maintainer labels
  the PR `unqueued`; the `Issue queue` check fails otherwise (see
  [Picking what to work on](https://github.com/LTplus-AG/ifc-lite/blob/main/CONTRIBUTING.md#picking-what-to-work-on))
- A signed CLA (the `CLA` check; see [CLA](cla.md))

## Next Steps

- [Testing](testing.md) - Testing guide
