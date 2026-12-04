#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared crates.io release plumbing, used by both `release-crates.mjs`
 * (publishes) and `verify-crates-publish.js` (checks after the fact). The
 * crate list and the "is this version live" query used to live only inside
 * `release-crates.mjs`, so the verifier had nothing to import and #3181's
 * fix would otherwise have had to hand-copy the list and drift from it.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
// The HTTP transport (User-Agent, transient-status retries, per-request
// timeout) lives in ./crates-io-http.mjs; re-exported so every existing import
// of this module keeps working unchanged.
import { USER_AGENT, isTransientStatus, REQUEST_TIMEOUT_MS, BUDGET_SPENT_MESSAGE, cratesIoGet, sleep } from './crates-io-http.mjs';

export { USER_AGENT, isTransientStatus, REQUEST_TIMEOUT_MS, BUDGET_SPENT_MESSAGE, sleep };

// Dependency order: geometry depends on core; clash is dependency-free;
// processing depends on core+geometry; ffi (cdylib C bindings) depends on
// processing; landxml depends on geometry; wasm depends on
// core+geometry+clash+processing+landxml; geometry-runtime depends on
// geometry and nothing depends on it, so it sits second to last, ahead of ifc-lite-param (see its entry).
export const CRATES = [
  'ifc-lite-core',
  // ifc-lite-clash must precede ifc-lite-geometry. geometry carries a
  // dev-dependency on clash (`ifc-lite-clash.workspace = true`, added with the
  // intersection-solid oracle in #2574) and a workspace dep resolves to
  // `{ version = "x.y.z", path = ... }` — so it carries a VERSION, and
  // `cargo publish` resolves versioned dev-dependencies against crates.io even
  // though they add nothing to a shipping build. Publishing geometry first
  // therefore fails with "failed to select a version for the requirement
  // `ifc-lite-clash = ^x.y.z`" until clash is already up.
  //
  // Contrast rust/core, whose geometry dev-dep is written `{ path = "../geometry" }`
  // with no version: cargo strips that one at publish time, which is why core
  // publishes cleanly despite the same shape of cycle. Either form works; what
  // must not happen is a versioned dev-dep on a crate published later.
  //
  // clash has zero dependencies and zero dev-dependencies, so it is safe at the
  // front.
  'ifc-lite-clash',
  'ifc-lite-geometry',
  'ifc-lite-processing',
  // ifc-lite-landxml depends on geometry and must precede wasm, which pins it
  // by version. It was missing from this list, so the release after #5078
  // failed at wasm with "no matching package named `ifc-lite-landxml`".
  'ifc-lite-landxml',
  // ifc-lite-export must precede ffi/wasm: wasm-bindings pins it by version
  // (HBJSON/KMZ exporters, #1235) and cargo resolves that against crates.io
  // at publish time. NOTE: the crate's FIRST publish cannot go through
  // trusted publishing (new crates need a personal token) - bootstrap it
  // manually once, then configure its trusted publisher, like every other
  // crate in this list was bootstrapped.
  'ifc-lite-export',
  'ifc-lite-ffi',
  'ifc-lite-wasm',
  // ifc-lite-geometry-runtime depends on geometry by version and nothing
  // depends on it. It is deliberately near the end (only ifc-lite-param follows): bootstrapped on crates.io by hand
  // (27.1.0) with a maintainer-attested, not yet exercised, Trusted Publisher.
  // The release stops at the first failed `cargo publish`, so if its OIDC
  // setup is wrong the refusal strands only the runtime instead of every crate
  // after it. It may move next to geometry once one release has proven the
  // OIDC setup.
  'ifc-lite-geometry-runtime',
  // ifc-lite-param has no dependencies yet. Its FIRST publish cannot use
  // trusted publishing (see ifc-lite-export above): a maintainer must bootstrap
  // it on crates.io by hand BEFORE the first release that includes it, because
  // check:rust-semver reports NO_BASELINE for it and refuses the whole crates
  // half until then. It is last so a later OIDC refusal strands nothing after it.
  // It moves ahead of ifc-lite-wasm when wasm-bindings starts depending on it.
  'ifc-lite-param',
];

/** Read the workspace version straight out of `Cargo.toml` (the source of
 * truth `sync-versions.js` keeps every crate's `Cargo.toml` aligned with). */
export function readWorkspaceVersion(rootDir) {
  const cargoToml = readFileSync(join(rootDir, 'Cargo.toml'), 'utf8');
  const versionMatch = cargoToml.match(
    /\[workspace\.package\][^[]*?version\s*=\s*"([^"]+)"/
  );
  if (!versionMatch) {
    throw new Error('Could not read [workspace.package] version from Cargo.toml');
  }
  return versionMatch[1];
}

/**
 * Fetch the crates.io version RECORD for `crate@ver`, or `null` when the
 * registry says it does not exist. `fetchImpl` is injectable so tests can
 * stub the registry response without a real network call.
 */
export async function fetchVersionRecord(crate, ver, fetchImpl = fetch, opts = {}) {
  const res = await cratesIoGet(`https://crates.io/api/v1/crates/${crate}/${ver}`, { fetchImpl, ...opts });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`crates.io returned ${res.status} for ${crate}@${ver}`);
  }
  const body = await res.json();
  if (body.errors) return null;
  return body.version ?? null;
}

/**
 * Latest published baseline for a release gate. Only a real 404 or a valid
 * crate record with no versions means "no baseline". HTTP errors, exhausted
 * transient retries and malformed responses must reach the caller as errors;
 * treating any of those as absence makes a published crate look uncheckable.
 */
export async function fetchLatestPublishedVersion(crate, fetchImpl = fetch, opts = {}) {
  const res = await cratesIoGet(`https://crates.io/api/v1/crates/${crate}`, { fetchImpl, ...opts });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`crates.io returned ${res.status} for ${crate}`);

  const body = await res.json();
  if (!body?.crate || typeof body.crate !== 'object') {
    throw new Error(`crates.io returned no crate record for ${crate}`);
  }
  if (!('max_stable_version' in body.crate) && !('max_version' in body.crate)) {
    throw new Error(`crates.io returned no version fields for ${crate}`);
  }
  const stable = body.crate.max_stable_version;
  const latest = body.crate.max_version;
  if ([stable, latest].some((value) => value != null && (typeof value !== 'string' || !value))) {
    throw new Error(`crates.io returned an invalid latest version for ${crate}`);
  }
  const version = stable ?? latest;
  if (version === undefined) throw new Error(`crates.io returned an invalid latest version for ${crate}`);
  if (version === null) return null;
  return version;
}

/**
 * Is `crate@ver` published AND still good?
 *
 * The `yanked` clause is load-bearing and is not obvious from the shape of
 * the response: a yanked version keeps its record, so the older
 * `return !body.errors` answered `true` for one. crates.io cannot unpublish,
 * only yank — which makes "yanked" the ONLY way a published crate goes bad,
 * and the one state a record-existence check cannot see. A yank between
 * publish and verify, or a yank of a bad earlier attempt, both read as green
 * without it.
 *
 * TRADE, on the PUBLISH side: `release-crates.mjs` uses this as its
 * "already published, skip it" pre-check, and a YANKED version reads as not
 * published here — so a re-run after someone yanks a bad attempt tries to
 * publish that version again. crates.io does not free a version number on a
 * yank (a yank marks the version unusable for new resolution; it does not
 * unpublish it), so that attempt is expected to be refused as a duplicate and
 * the re-run cannot recover. This is reasoned from documented crates.io
 * behaviour, NOT measured here — no test publishes to a real registry. The
 * recovery path after a bad crate publish is therefore a NEW version, not a
 * yank-and-re-run. It is left as one function rather than split into a
 * separate `versionExists()` for the pre-check because the safe direction is
 * the current one: a `versionExists()` pre-check would silently SKIP a yanked
 * crate and let the release finish "green" with a version downstream crates
 * cannot resolve.
 */
export async function isPublished(crate, ver, fetchImpl = fetch, opts = {}) {
  const version = await fetchVersionRecord(crate, ver, fetchImpl, opts);
  return version?.yanked === false;
}

/**
 * The sparse-index path for a crate name, per the registry index layout
 * (https://doc.rust-lang.org/cargo/reference/registry-index.html): 1-char
 * names under `1/`, 2-char under `2/`, 3-char under `3/<first letter>/`,
 * everything else under `<chars 1-2>/<chars 3-4>/`. Index paths are
 * lowercase; crate names are case-insensitive on crates.io.
 */
export function sparseIndexPath(crate) {
  const name = crate.toLowerCase();
  if (name.length === 1) return `1/${name}`;
  if (name.length === 2) return `2/${name}`;
  if (name.length === 3) return `3/${name[0]}/${name}`;
  return `${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`;
}

/**
 * Is `crate@ver` visible in the SPARSE INDEX — the thing `cargo` actually
 * resolves dependencies against?
 *
 * crates.io is two systems, and the difference is the v6.0.1 incident (run
 * 32867366010). The publish request writes the version to the registry
 * DATABASE before returning success, and `/api/v1/crates/...` — what
 * `isPublished` reads — answers from that database. The index at
 * index.crates.io is what `cargo publish` consults when resolving the next
 * crate's requirements.
 *
 * The lag is NOT index regeneration. That takes seconds: in the same job,
 * `ifc-lite-clash` was confirmed in the index 1.3s after upload, and all five
 * crates of the recovery run in 1.3-1.5s. The index object for
 * `ifc-lite-core` carries `last-modified: 15:46:38`, i.e. the ORIGIN held
 * 6.0.1 sixty-three seconds before `ifc-lite-geometry` failed to resolve
 * `ifc-lite-core = ^6.0.1` at 15:47:41.
 *
 * The lag was the CDN edge. The object is served `cache-control:
 * public,max-age=600` via Varnish, and `ifc-lite-core` is the one crate whose
 * index file the runner had already fetched — everything depends on it, so
 * cargo pulled it for resolution BEFORE the publish and the edge cached the
 * pre-publish copy for up to ten minutes. `clash`, with no dependents fetched
 * ahead of it, propagated in 1.3s.
 *
 * This function issues a plain unconditioned GET on that same URL ON PURPOSE.
 * Fastly ignores a request `Cache-Control: no-cache` here (measured: `x-cache:
 * HIT` either way, `MISS` only with a cache-busting query), so busting the
 * cache would make this gate read the ORIGIN while cargo still reads the
 * stale edge — it would pass and then cargo would fail. Reading the same
 * cached view cargo reads is what makes it predictive. A publish-side poll
 * against the API passes during exactly that
 * window; only a poll against this URL — the same URL cargo reads — observes
 * the fact the next publish depends on.
 *
 * 404 means the index FILE does not exist, which is the normal state before
 * a crate's first-ever publish: "not visible yet", not an error. A yanked
 * entry reads as not visible — cargo will not resolve a yanked version. An
 * unparseable index line THROWS rather than being skipped: the file is
 * machine-generated, a corrupt one means cargo is about to choke on it too,
 * and the polls in this module treat a throw as one failed look and fail
 * closed naming the error, never as "not published".
 */
export async function isInSparseIndex(crate, ver, fetchImpl = fetch, opts = {}) {
  const url = `https://index.crates.io/${sparseIndexPath(crate)}`;
  const res = await cratesIoGet(url, { fetchImpl, ...opts });
  if (res.status === 404) return false;
  if (!res.ok) {
    throw new Error(`crates.io index returned ${res.status} for ${crate}`);
  }
  const text = await res.text();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch (err) {
      throw new Error(`unparseable index line for ${crate}: ${err.message}`);
    }
    if (entry.vers === ver) return entry.yanked !== true;
  }
  return false;
}

/**
 * Fetch the `.crate` artifact itself and confirm it has bytes.
 *
 * A version record existing and the tarball being downloadable are different
 * facts, and #3180 was an incident where a claim of success outlived the
 * artifact. `dlPath` comes from the version record (`version.dl_path`) so
 * this follows the registry's own pointer rather than reconstructing a URL.
 */
export async function isArtifactFetchable(crate, ver, { fetchImpl = fetch, dlPath, ...opts } = {}) {
  const path = dlPath || `/api/v1/crates/${crate}/${ver}/download`;
  const url = path.startsWith('http') ? path : `https://crates.io${path}`;
  const res = await cratesIoGet(url, { fetchImpl, ...opts });
  if (res.status === 404) return false;
  if (!res.ok) {
    throw new Error(`crates.io returned ${res.status} downloading ${crate}@${ver} from ${url}`);
  }
  const bytes = await res.arrayBuffer();
  return bytes.byteLength > 0;
}

/**
 * The full "this release is really out" check: the version record exists, is
 * not yanked, is visible in the sparse index, and its artifact downloads
 * with a non-empty body. Used by `verify-crates-publish.js`. The index
 * clause is not redundant with the record: a version that is API-visible but
 * index-absent (the v6.0.1 window — see `isInSparseIndex`) is unreachable by
 * every consumer running `cargo add`/`cargo update`, so a verifier without
 * it goes green on exactly the state that broke the release. The
 * publish-side poll deliberately uses only the cheaper `isInSparseIndex` —
 * it runs many times per crate, and re-downloading the `.crate` on each poll
 * would be the wrong trade. Measured at 6.0.1 against the index entries
 * (113-142KB): core 217KB is 1.9x, wasm 179KB is 1.3x, and geometry 1.35MB is
 * 10x. The small crates are close; geometry is the one that decides it. At
 * this bound the poll can run ~132 times per crate, so adding the artifact
 * fetch would pull roughly 178MB for geometry alone.
 *
 * `opts.deadline` (absolute ms on `opts.nowFn`, default `Date.now`) reaches
 * every one of the three GETs, so the budget is checked between them and
 * cuts off their timeouts and retry waits, not only checked once per crate.
 */
export async function isFullyPublished(crate, ver, fetchImpl = fetch, opts = {}) {
  const version = await fetchVersionRecord(crate, ver, fetchImpl, opts);
  if (version?.yanked !== false) return false;
  if (!(await isInSparseIndex(crate, ver, fetchImpl, opts))) return false;
  return isArtifactFetchable(crate, ver, { fetchImpl, dlPath: version.dl_path, ...opts });
}

/**
 * Poll crates.io until `crate@ver` appears in the index or `timeoutMs`
 * elapses, instead of trusting `cargo publish` to have blocked until it was
 * visible (it doesn't — see #3180). `checkFn`/`sleepFn` are injectable so
 * this can be driven by a fake clock in tests without a real 2-minute wait.
 *
 * The default `checkFn` is `isInSparseIndex`, NOT `isPublished`: the poll
 * exists so the NEXT dependent `cargo publish` can resolve this version, and
 * cargo resolves from the index, which lags the API (see `isInSparseIndex`).
 *
 * Returns `{ ok, waitedMs, attempts, lastError }`. `ok: false` after the
 * timeout means the caller must fail loudly, not silently move on — a version
 * that never became visible will break the next dependent crate's publish
 * anyway.
 *
 * A THROWING `checkFn` does not end the poll. `cratesIoGet` already retries
 * transient statuses, but an outage outlasting its budget used to propagate
 * straight out of here — mid-publish, with earlier crates already on the
 * registry — and abort the release into the partial state this poll exists
 * to prevent. Here an error is one failed look at the index, not a verdict:
 * keep polling until the timeout, and surface the last error in the failure
 * so the operator sees "registry was erroring", not "crate never appeared".
 */
export async function waitUntilInIndex(
  crate,
  ver,
  { checkFn = isInSparseIndex, intervalMs = 5000, timeoutMs = 120000, sleepFn = sleep } = {}
) {
  const start = Date.now();
  let attempts = 0;
  let lastError = null;
  for (;;) {
    attempts++;
    try {
      const visible = await checkFn(crate, ver);
      // Cleared BEFORE the return: an error the poll recovered from is not
      // part of a successful result.
      lastError = null;
      if (visible) {
        return { ok: true, waitedMs: Date.now() - start, attempts, lastError: null };
      }
    } catch (err) {
      lastError = err;
    }
    const waited = Date.now() - start;
    if (waited >= timeoutMs) {
      return { ok: false, waitedMs: waited, attempts, lastError };
    }
    await sleepFn(intervalMs);
  }
}
