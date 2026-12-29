#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Measurer for the `bundle` perf-ratchet family (#6959). Reads a built engine
 * WASM and a built viewer `dist/`, and writes the measured JSON that
 * `perf-ratchet.mjs check|lower` consumes. It builds nothing: CI measures the
 * artifacts the `build` job already produced.
 *
 *   node scripts/perf-ratchet/measure-bundle.mjs [--wasm <file>] [--dist <dir>]
 *        [--out <file>] [--commit <sha>]
 *
 * Metrics (gated against tests/perf-ratchets/bundle.json):
 *   engine-wasm-bytes       raw bytes of packages/wasm/pkg/ifc-lite_bg.wasm
 *   viewer-entry-js-bytes   raw bytes of the viewer's main entry chunk
 *   viewer-eager-js-bytes   summed raw bytes of every JS file index.html makes
 *                           the browser fetch before first paint (module
 *                           <script src> + modulepreload) (#7002)
 *   viewer-parser-worker-js-bytes
 *                           raw bytes of the parser worker's own chunk
 *                           (parser.worker-*.js under assets/). Every cold load starts
 *                           this worker, and it fetches, compiles and evaluates
 *                           the whole chunk before it can accept a parse.
 *
 * Informational (reported, never gated, #7007):
 *   engine-wasm-brotli      brotli bytes of the engine wasm (what is downloaded)
 *   viewer-entry-js-brotli  brotli bytes of the main entry chunk
 *   viewer-eager-js-brotli  summed brotli bytes of the eager JS, each file on its own
 *
 * Eager file counts and names remain diagnostic detail on the byte metric.
 *
 * WHY RAW BYTES (#7007 for the viewer JS, then the engine WASM). Raw bytes repeat
 * exactly: across clean builds of one tree and across CI re-runs. Brotli-11 of
 * the ~4.4 MB entry chunk does not track its input smoothly: replacing the
 * 24-character build timestamp (`__BUILD_DATE__`, same length, nothing else
 * changed) moves it between ~984.5 KB and ~989.3 KB, a jump as large as the
 * old 0.5% band. Every commit changes that timestamp, and any real edit
 * perturbs the compressor the same way, so a brotli gate on this JS reads
 * compressor noise. The engine WASM has no timestamp but the same problem:
 * CI measured edits that left its raw size unchanged (0 and -9 bytes) moving
 * its brotli-11 size by -1,074 and +1,547 bytes, against 661 bytes of headroom
 * on main at the time, so its brotli gate failed or passed PRs on compressor
 * luck. Its raw size repeats exactly per commit. Brotli of the WASM stays in
 * the report: the perf ledger (scripts/perf/README.md) records that wasm-opt
 * can shrink raw WASM while growing its transfer size, which a reviewer reads
 * there. Brotli is quality 11 (the max, what a static host precompresses with)
 * via node's zlib.
 *
 * WHY index.html. It is the one artifact that states what the browser loads
 * eagerly; Vite lists the entry as `<script type="module" src>` and its
 * static imports as `<link rel="modulepreload">`. The entry is the single
 * module script with a `src`; zero or several is an error rather than a
 * guess, so a template change cannot silently measure the wrong file.
 */

import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../lib/is-main-entry.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FAMILY = 'bundle';

/** Brotli size at quality 11, reported beside the gated raw sizes. */
export function brotliSize(buf) {
  return brotliCompressSync(buf, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buf.length,
    },
  }).length;
}

/** Attribute map of one start tag's attribute text. Valueless attributes map to ''. */
export function parseAttributes(text) {
  const attrs = {};
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
  let m;
  while ((m = re.exec(text)) !== null) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return attrs;
}

/**
 * The eagerly loaded JS of a built index.html.
 *
 * @param {string} html
 * @returns {{ entry: string, eager: string[] }} URL paths as written in the HTML
 */
export function eagerScripts(html) {
  // Comments first: a commented-out tag is not a load.
  const text = html.replace(/<!--[\s\S]*?-->/g, '');
  const entries = [];
  const eager = [];
  // Script elements are read whole, so markup that only appears inside an
  // inline script body (a string that spells out a <link>) is not a load, and
  // the link scan below runs over what is left of the document.
  const JS_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript']);
  const markup = text.replace(/<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi, (_, attrText) => {
    const a = parseAttributes(attrText);
    const type = (a.type ?? '').trim().toLowerCase();
    // nomodule scripts are fetched only by browsers that cannot run modules;
    // importmap/json and the like are not JavaScript.
    if (a.src === undefined || a.src === '' || a.nomodule !== undefined || !JS_TYPES.has(type)) return '';
    eager.push(a.src);
    if (type === 'module') entries.push(a.src);
    return '';
  });
  for (const m of markup.matchAll(/<link\b([^>]*)>/gi)) {
    const a = parseAttributes(m[1]);
    const rel = (a.rel ?? '').toLowerCase().split(/\s+/);
    if (rel.includes('modulepreload') && a.href) eager.push(a.href);
  }
  if (entries.length !== 1) {
    throw new Error(`expected exactly one <script type="module" src> entry in index.html, found ${entries.length}` +
      (entries.length ? `: ${entries.join(', ')}` : ''));
  }
  return { entry: entries[0], eager: [...new Set(eager)] };
}

/** Resolve an index.html URL path to a file inside `dist`, refusing anything outside it. */
export function resolveAsset(dist, urlPath) {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(urlPath)) throw new Error(`eager script ${urlPath} is not a local asset`);
  const clean = urlPath.split(/[?#]/)[0].replace(/^\/+/, '');
  const file = resolve(dist, clean);
  const rel = relative(resolve(dist), file);
  if (rel.startsWith('..') || rel.split(sep).includes('..')) throw new Error(`eager script ${urlPath} resolves outside ${dist}`);
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`eager script ${urlPath} is not in ${dist} (looked for ${file})`);
  return file;
}

/**
 * The discovery behind the eager-JS byte metric: every JS file index.html
 * loads before first paint, as distinct files inside `dist`. Preloads of
 * non-JS assets (stylesheets, fonts) are not eager JS and are left out; two
 * links that name the same file count once, however they are spelled.
 *
 * @param {string} dist
 * @param {string} html contents of dist/index.html
 * @returns {{ entry: string, files: { url: string, file: string }[] }}
 */
export function eagerJsFiles(dist, html) {
  const { entry, eager } = eagerScripts(html);
  const files = [];
  const seen = new Set();
  for (const url of eager) {
    if (!/\.m?js$/i.test(url.split(/[?#]/)[0])) continue;
    const file = resolveAsset(dist, url);
    if (seen.has(file)) continue;
    seen.add(file);
    files.push({ url, file });
  }
  // A measurement of zero files would make the byte ceiling vacuous.
  if (files.length === 0) throw new Error(`index.html lists no eager JS files (entry ${entry}); is this a built index.html?`);
  return { entry, files };
}

/**
 * The parser worker's own chunk: the one `parser.worker-*.js` Vite emits for
 * `new Worker(new URL('./parser.worker.ts', ...))`. It sits in `assets/`, or in
 * `assets/<deploymentId>/` on a Skew-Protected Vercel build
 * (`lib/deployment-assets-dir.mjs`), so the search covers both. Chunks it
 * imports on demand are not counted; they are not fetched before the worker
 * runs. None or several is an error, so a renamed worker cannot measure as zero.
 */
export function parserWorkerFile(dist) {
  const assets = join(dist, 'assets');
  const files = existsSync(assets)
    ? readdirSync(assets, { recursive: true }).filter((n) => /^parser\.worker-[^/]*\.js$/.test(basename(n)))
    : [];
  if (files.length !== 1) throw new Error(`expected one parser.worker-*.js under ${assets}, found ${files.length}${files.length ? `: ${files.join(' ')}` : ''}`);
  return { name: basename(files[0]), file: join(assets, files[0]) };
}

/**
 * @param {{ wasm: string, dist: string, commit: string, measuredAt?: string }} opts
 */
export function measureBundle({ wasm, dist, commit, measuredAt = new Date().toISOString() }) {
  if (!existsSync(wasm)) throw new Error(`engine wasm not found at ${wasm} (build it: pnpm build:wasm)`);
  const indexHtml = join(dist, 'index.html');
  if (!existsSync(indexHtml)) throw new Error(`viewer build not found: no ${indexHtml} (build it: pnpm build:e2e)`);

  const wasmBytes = readFileSync(wasm);
  const wasmName = basename(wasm);
  const { entry, files: jsEager } = eagerJsFiles(dist, readFileSync(indexHtml, 'utf8'));
  const eagerBytes = jsEager.map(({ file }) => readFileSync(file));
  const eagerRaw = eagerBytes.reduce((n, b) => n + b.length, 0);
  const entryBytes = readFileSync(resolveAsset(dist, entry));
  const parserWorker = parserWorkerFile(dist);
  const parserWorkerBytes = statSync(parserWorker.file).size;

  const entryName = entry.split(/[?#]/)[0].replace(/^.*\//, '');
  const eagerNames = jsEager.map(({ url }) => url.replace(/^.*\//, '')).join(' ');
  const entryBrotli = brotliSize(entryBytes);
  const eagerBrotli = eagerBytes.reduce((n, b) => n + brotliSize(b), 0);

  return {
    family: FAMILY,
    commit,
    measuredAt,
    metrics: [
      { id: 'engine-wasm-bytes', value: wasmBytes.length, detail: wasmName },
      { id: 'viewer-entry-js-bytes', value: entryBytes.length, detail: entryName },
      { id: 'viewer-eager-js-bytes', value: eagerRaw, detail: `${jsEager.length} files; ${eagerNames}` },
      { id: 'viewer-parser-worker-js-bytes', value: parserWorkerBytes, detail: parserWorker.name },
    ],
    informational: [
      { id: 'engine-wasm-brotli', value: brotliSize(wasmBytes), unit: 'bytes', detail: `${wasmName}, quality 11` },
      { id: 'viewer-entry-js-brotli', value: entryBrotli, unit: 'bytes', detail: entryName },
      { id: 'viewer-eager-js-brotli', value: eagerBrotli, unit: 'bytes', detail: `${jsEager.length} files, each compressed on its own` },
    ],
  };
}

function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch (err) {
    throw new Error(`cannot read the commit to stamp (pass --commit): ${err.message}`);
  }
}

export function parseArgs(argv) {
  const opts = {
    wasm: join(ROOT, 'packages/wasm/pkg/ifc-lite_bg.wasm'),
    dist: join(ROOT, 'apps/viewer/dist'),
    out: null,
    commit: process.env.GITHUB_SHA || null,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const v = argv[++i];
    if (v === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--wasm') opts.wasm = resolve(v);
    else if (flag === '--dist') opts.dist = resolve(v);
    else if (flag === '--out') opts.out = resolve(v);
    else if (flag === '--commit') opts.commit = v;
    else throw new Error(`unknown option ${flag}`);
  }
  return opts;
}

if (isMainEntry(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = measureBundle({ ...opts, commit: opts.commit ?? gitHead() });
    const json = `${JSON.stringify(result, null, 2)}\n`;
    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      writeFileSync(opts.out, json);
    }
    process.stdout.write(json);
  } catch (err) {
    console.error(`measure-bundle: ${err.message}`);
    process.exitCode = 2;
  }
}
