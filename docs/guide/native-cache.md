# Native Cache Builder

`ifc-build-cache` builds the binary `.ifclite` cache of an IFC file natively, outside the browser, in the format `@ifc-lite/cache` reads (format v31). A server, a build step or a function can prepare the cache once, and a browser then only downloads and reads it with `BinaryCacheReader` instead of parsing and tessellating the model itself.

The format is specified in [`packages/cache/SPEC.md`](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/cache/SPEC.md). The native writer lives in the `rust/cache` crate (`ifc-lite-cache`) and runs the canonical Rust processing pipeline (`ifc-lite-processing`); it adds no ingest or geometry of its own.

## Installation

The **Cache CLI Binaries** workflow attaches prebuilt binaries to [GitHub releases tagged `cache-cli-v*`](https://github.com/LTplus-AG/ifc-lite/releases?q=cache-cli-v); the tag must be `cache-cli-v` plus the crate version, or the workflow fails. If no such release is listed yet, build from source as shown below. Download the `.tar.gz` for your platform and verify its build provenance with the GitHub CLI before extracting it. The Windows archive contains `ifc-build-cache.exe`. The release notes give the cache format version written by that build. The `linux-x64` and `linux-arm64` builds need glibc 2.35 or newer (Ubuntu 22.04, Debian 12); on systems with older glibc, choose `linux-x64-musl` or `linux-arm64-musl` for your CPU. If the release lacks that archive, build from source.

Set `tag` and `archive` to the release tag and downloaded filename for your platform (archives are named `ifc-build-cache-<target>.tar.gz`, for `linux-x64`, `linux-arm64`, `linux-x64-musl`, `linux-arm64-musl`, `darwin-x64`, `darwin-arm64` and `win32-x64`):

```sh
tag=${CACHE_RELEASE_TAG:?Set CACHE_RELEASE_TAG to the exact downloaded release tag}
archive=ifc-build-cache-linux-x64.tar.gz
gh attestation verify "$archive" --repo LTplus-AG/ifc-lite \
  --signer-workflow LTplus-AG/ifc-lite/.github/workflows/cache-cli-binaries.yml \
  --source-ref "refs/tags/$tag"
```

GitHub CLI retrieves the attestation from the public repository by archive digest. The release workflow runs the same verification before uploading the archives. The published `.sha256` sidecar checks transfer integrity. CI consumers must verify the attestation or check the archive against a SHA-256 digest pinned in their own repository, as the `setup-oci-registries` action does for zot and oras.

If a partial upload leaves assets whose digests differ on retry, a maintainer must delete the affected assets from that release and rerun the original release-triggered **Cache CLI Binaries** workflow run. Archive metadata is fixed, but rebuilt binaries can still differ. Remove the matching archive or checksum sidecar if present so the workflow can publish the pair together. For example, with `tag` and `archive` set as above:

```sh
gh release delete-asset "$tag" "$archive" --repo LTplus-AG/ifc-lite
gh release delete-asset "$tag" "$archive.sha256" --repo LTplus-AG/ifc-lite
```

The crate is not published to crates.io. Cargo can build it from a local checkout or directly from this repository.

From a checkout:

```bash
cargo install --locked --path rust/cache
```

Without a checkout, pinned to a commit:

```bash
cargo install --locked --git https://github.com/LTplus-AG/ifc-lite --rev f7ab742a358fe00eded1d4c0ab3ceba1309f18c1 ifc-lite-cache
```

That revision writes format v31. To build a different one, replace the hash with any commit on `main` whose format version your readers accept (see [Reader compatibility](#reader-compatibility)); `FORMAT_VERSION` in `rust/cache/src/format.rs` at that commit is the version it writes.

Pin a commit rather than a branch: the commit decides which format version the tool writes (see [Reader compatibility](#reader-compatibility)), and `--locked` then builds it with the `Cargo.lock` of that commit.

A stable Rust toolchain builds the crate. The nightly pinned in `rust-toolchain.toml` is for the WASM build; rustup selects it only for commands run inside a checkout, so the `--git` form uses your default toolchain.

## Reader compatibility

`BinaryCacheReader` rejects a cache whose format version is above its own `FORMAT_VERSION`, with `Unsupported format version`. That check is an upper bound, not a promise that every older cache decodes: [`SPEC.md` §11](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/cache/SPEC.md#11-reader-compatibility-current-reader) lists what a cache from an older format version reads as, and which ones the reader refuses or misreads. The tool writes one format version, that of the commit it was built from, and `ifc-build-cache --help` prints it.

Choose a release or source commit that writes a format version at or below the `FORMAT_VERSION` that the `@ifc-lite/cache` release in your readers exports. When a format version bump reaches you, upgrade the readers first, then the tool.

## Usage

Use distinct input and output paths. The command replaces an existing output
on success. To keep the build report alongside a local STEP file, run

```bash
ifc-build-cache --version
ifc-build-cache model.ifc model.ifclite > model.stats.json &&
  cat model.stats.json &&
  wc -c < model.ifclite
```

Check that the byte count matches `cacheBytes` and that `formatVersion` matches
the writer's reported format. A nonzero `skippedMeshes` means the writer
dropped meshes during validation. Inspect the model before publishing the
cache. For a data-only build with `--no-geometry`, expect `meshCount` and
`chunkCount` to be zero.

If the browser reports `Unsupported format version`, compare the reported
maximum with `formatVersion`. Upgrade the reader or rebuild from the IFC
with a compatible writer. Changing compression leaves the format version
unchanged.

Run `ifc-build-cache --version` (or `-V`) to check the installed crate version and the cache format it writes. The command prints one line to stdout in the form `ifc-build-cache <crate-version> (format v<format-version>)` and exits 0.

| Flag | `BinaryCacheWriter` option | Effect |
|------|----------------------------|--------|
| `--no-geometry` | `includeGeometry: false` | Write the data sections only |
| `--omit-source-hash` | `omitSourceHash: true` | Store a zero source hash and set the `SourceHashUnset` header flag |
| `--no-compress` | `compressGeometryChunks: false` | Store every geometry chunk raw instead of deflating large ones |

On success it prints the build's statistics as one JSON object on stdout (`entityCount`, `meshCount`, `chunkCount`, `cacheBytes`, `chunkCells`, `peakOpenChunkBytes`, ...) and exits 0. A usage error exits 2; any other failure exits 1 with the reason on stderr.

## Guarantees

- **Deterministic.** The output is a pure function of the input bytes and the flags: the same file gives the same bytes on every run and every thread count.
- **One output, two writers.** The CLI streams; the library's in-memory `build_cache` builds the same file in RAM. The two are byte-identical (`rust/cache/tests/streamed_matches_in_memory.rs`), and `scripts/cache-native-conformance.mjs` checks both against the TypeScript reader and writer.
- **Atomic.** The cache is written to a temporary file in the output's directory, synced, and renamed over the output. If the build fails before the rename, the output is untouched (an existing file keeps its old contents). A build that fails with an error removes its temporary and spool files. A build that is killed (SIGTERM, SIGKILL, out of memory) or panics (the release profile aborts on panic) cannot clean up, and leaves `.<output name>.<pid>.<n>.tmp` and `.<output name>.<pid>.<n>.spool` beside the output; the spool can be several MB. These never replace the output, a later build picks unused names instead of failing on them, and they are safe to delete once no build is running. The one exception is syncing the directory after the rename (Unix): if that fails, the build reports the error but the output already holds the complete new cache, though the rename may not yet be durable across a crash.
- **Bounded offsets.** Section and chunk offsets in the format are 32-bit, so a cache past 4 GiB is refused with an error rather than written with wrapped offsets. The streaming writer refuses as soon as the geometry it has written crosses the bound.

## Memory

The geometry pass runs with mesh retention off. Meshes are grouped into chunks by a 32 m grid cell as they are emitted, in the same canonical order the in-memory writer uses. A chunk closes when it would pass the 8 MiB soft cap or when the pass ends; each closed chunk is serialized (and deflated when that is smaller) and appended to a spool file next to the output, and only its 44-byte directory entry stays in memory. When the pass ends, the header, sections and directory are written to the temporary file and the spool is copied after them.

What the writer holds at once is therefore the data sections, one batch of jobs' meshes in the pipeline, and the open chunks: at most one per distinct grid cell, each under the soft cap plus one mesh. For a given model the bound is per cell: each of the `chunkCells` cells holds under 8 MiB plus at most one more mesh, of any size (a mesh is never split, so the mesh that crosses the cap is added before its chunk closes). It is therefore `chunkCells` times 8 MiB plus the largest mesh in each cell, and `peakOpenChunkBytes` is what the open chunks actually reached.

The input is read into memory whole, so the process holds one copy of the file for the length of the build, beside the entity index, strings and data model. It is not memory-mapped: another process could then change the bytes while they are being parsed.

## What a native cache leaves out

Every one of these is a value the format and the TypeScript reader already accept:

- Property and quantity tables are written empty, as `BinaryCacheWriter` writes them for a STEP-parsed store; re-attach on-demand extraction from the source on read, as the viewer does.
- No `InstancedShards` section: every occurrence is a flat mesh.
- The entity index's relationship-coverage trailer is written absent, so `selectionRelationshipIndex` reads back `undefined`, as it does for any store built without it.
- Deflate streams differ from the TypeScript writer's (a different compressor), so stored chunk offsets and lengths differ while every uncompressed chunk payload is identical.

The crate documentation (`rust/cache/src/lib.rs`) lists the remaining producer-provenance fields the native pipeline does not fill.

## From Rust

```rust
use ifc_lite_cache::{build_cache_to_path, CacheOptions};

let source = std::fs::read("model.ifc")?;
let stats = build_cache_to_path(&source, "model.ifclite".as_ref(), CacheOptions::default())?;
println!("{} meshes in {} chunks", stats.mesh_count, stats.chunk_count);
```

`build_cache(&source, options)` builds the same bytes in memory and returns `Result<(Vec<u8>, CacheStats), CacheError>`: handle the error, then destructure the bytes and stats. Use it when you need the cache in memory rather than on disk.
