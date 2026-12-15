#!/usr/bin/env -S npx tsx
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Manual fresh-process browser A/B (#3978); see README for the full contract.
 * Each sample uses an ephemeral browser and empty application caches; OS caches
 * remain uncontrolled. Distinct geometry/metadata/renderer milestones and all
 * failures are retained. Search, cache-tail memory, picking and Firefox remain
 * outside this bounded harness. It is separate from the unchanged CI benchmark.
 *
 * Supply --dist-base and --dist-branch for two frozen builds, or omit the base
 * for a same-build functional/repeatability check. At least five matched pairs
 * are required for noise-based reporting. Private corpus JSON is never fetched.
 *
 * Example: npx tsx scripts/perf/browser-cold-ab.mts model.ifc
 *   --dist-branch apps/viewer/dist --iters 5 --headed
 *   --branch-revision <built-source-sha> --browser-executable /path/to/chrome
 * Use --fault-inject-ms 2000 --fault-inject-side branch to exercise delay detection.
 * --cdp-url (or IFC_GPU_CDP_URL) attaches to caller-owned Chromium with a new
 * context per sample. --viewer-origin specifies the origin reachable from
 * Chromium when the local listener is exposed through a tunnel or proxy.
 * --listen-host optionally selects the server bind address. Fixtures must be
 * visible at the same paths on the browser host (WSL paths map for Windows Chrome).
 * Real GPU: Chrome launches with the host's IFC_GPU_CHROME_ARGS when set (what
 * ifc-gpu-check exports; inside a benchmark admission export it yourself), else
 * the default WebGPU flags, which headless Chrome may serve from SwiftShader.
 * --close-timeout-ms bounds context/browser teardown per sample (default 30000);
 * a close() that never settles is reported as a named failure, not a hang (#4116).
 * The same flag also bounds browser.newContext()/context.newPage() setup, which
 * share the same unbounded-CDP-await risk and (unlike chromium.launch(), which
 * has Playwright's own 30s default) expose no timeout option of their own.
 */

import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { startStaticServer } from './browser-static-server.js';
import { runColdSample } from './browser-cold-sample.js';
import { browserFixtureKey, validateBrowserFixtures } from './browser-cold-fixtures.js';
import { requireSpanSource } from './browser-span-source.mjs';
import { prepareBrowserOutputs } from './browser-cold-outputs.js';
import { closeBrowserWithTimeout, closeContextWithTimeout, raceWithTimeout } from './browser-cold-teardown.js';
import { coldAbBrowserArgs, coldAbViewerOrigin, isHardwareColdAbAdapter, openColdAbBrowser, openColdAbContext, readColdAbGpuFlags, setColdAbCdpFile } from './browser-cold-launch.mjs';
import { existsSync, readFileSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// ViewerBenchmarkPage only touches a Playwright `Page`, not the test runner,
// so it is reusable outside `playwright test` — tsx transpiles the .ts import
// the same way it transpiles this file.
import { ViewerBenchmarkPage } from '../../tests/benchmark/viewer-benchmark-page.ts';
import { readGpuHealth } from '../../tests/benchmark/gpu-health.ts';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(__dirname, '../..');

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
function flag(name: string): string | null {
  const i = argv.indexOf(name);
  return i !== -1 ? argv[i + 1] : null;
}
const FLAGS_WITH_VALUE = new Set([
  '--cdp-url', '--viewer-origin', '--listen-host', '--browser-executable', '--corpus', '--iters', '--dist-base', '--dist-branch', '--port',
  '--base-revision', '--branch-revision', '--base-label', '--branch-label', '--jsonl', '--report-json', '--results-dir',
  '--fault-inject-ms', '--fault-inject-side', '--fault-inject-pattern', '--timeout-ms', '--close-timeout-ms',
]);
function isFlagValue(i: number): boolean {
  const prev = argv[i - 1];
  return typeof prev === 'string' && prev.startsWith('--') && FLAGS_WITH_VALUE.has(prev);
}
const fixtureArgs = argv.filter((a, i) => !a.startsWith('--') && !isFlagValue(i));

const ITERS = Number(flag('--iters') ?? '5');
if (!Number.isInteger(ITERS) || ITERS < 1) {
  console.error(`browser-cold-ab: --iters must be a positive integer (got ${flag('--iters')})`);
  process.exit(2);
}
for (const name of ['--cdp-url', '--viewer-origin', '--listen-host']) {
  const value = flag(name);
  if (argv.includes(name) && (!value || value.startsWith('--'))) throw new Error(`${name} requires a value`);
}
const cdpUrl = flag('--cdp-url') ?? (process.env.IFC_GPU_CDP_URL || null);
const browserExecutable = flag('--browser-executable');
const headed = argv.includes('--headed');
if (cdpUrl && (browserExecutable || headed)) throw new Error('CDP attachment cannot be combined with local browser launch options');
const browserLaunchOptions = {
  headless: !headed,
  ...(browserExecutable ? { executablePath: resolve(browserExecutable) } : {}),
  // The host's GPU launch when it exports one (IFC_GPU_CHROME_ARGS), else the defaults.
  args: coldAbBrowserArgs(process.env),
};
const DIST_BRANCH = resolve(ROOT, flag('--dist-branch') ?? 'apps/viewer/dist');
const DIST_BASE_ARG = flag('--dist-base');
const DIST_BASE = DIST_BASE_ARG ? resolve(ROOT, DIST_BASE_ARG) : null;
// One selected origin is shared by the owned server and benchmark page.
const PORT = Number(flag('--port') ?? '3000');
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error('--port must be an integer between 1 and 65535');
}
const viewerOrigin = coldAbViewerOrigin(PORT, flag('--viewer-origin'));
const BASE_LABEL = flag('--base-label') ?? (DIST_BASE ? 'base' : 'run-A');
const BRANCH_LABEL = flag('--branch-label') ?? (DIST_BASE ? 'branch' : 'run-B');
const RESULTS_DIR = resolve(ROOT, flag('--results-dir') ?? `scripts/perf/.browser-cold-ab-results/run-${Date.now()}-${process.pid}`);
const JSONL_OUT = resolve(ROOT, flag('--jsonl') ?? join(RESULTS_DIR, 'runs.jsonl'));
const REPORT_JSON = flag('--report-json') ? resolve(ROOT, flag('--report-json')!) : null;
const FAULT_MS = Number(flag('--fault-inject-ms') ?? '0');
const FAULT_SIDE = flag('--fault-inject-side') ?? 'branch'; // 'base' | 'branch'
const FAULT_PATTERN = flag('--fault-inject-pattern') ?? '\\.wasm(\\?|$)';
const TIMEOUT_MS = Number(flag('--timeout-ms') ?? '180000');
// #4116: a stuck close() must fail loudly, not hang the harness forever.
const CLOSE_TIMEOUT_MS = Number(flag('--close-timeout-ms') ?? '30000');
for (const [name, value, minimum] of [['--fault-inject-ms', FAULT_MS, 0], ['--timeout-ms', TIMEOUT_MS, 1], ['--close-timeout-ms', CLOSE_TIMEOUT_MS, 1]] as const) {
  if (!Number.isFinite(value) || value < minimum) {
    console.error(`browser-cold-ab: ${name} must be finite and at least ${minimum}`);
    process.exit(2);
  }
}
// Node clamps any setTimeout delay above this to fire almost immediately
// instead of throwing, so an oversized --close-timeout-ms would silently
// invert the user's intent (a healthy close reported as a timeout failure).
const NODE_MAX_TIMEOUT_MS = 2_147_483_647;
if (CLOSE_TIMEOUT_MS > NODE_MAX_TIMEOUT_MS) {
  console.error(`browser-cold-ab: --close-timeout-ms must not exceed ${NODE_MAX_TIMEOUT_MS} (Node's setTimeout maximum delay)`);
  process.exit(2);
}

if (!existsSync(DIST_BRANCH)) {
  console.error(`browser-cold-ab: --dist-branch not found: ${DIST_BRANCH} (build it first, e.g. \`pnpm turbo build --filter=@ifc-lite/viewer\`)`);
  process.exit(2);
}
if (DIST_BASE && !existsSync(DIST_BASE)) {
  console.error(`browser-cold-ab: --dist-base not found: ${DIST_BASE}`);
  process.exit(2);
}


// Fixtures: positional repo-relative/absolute paths, plus anything named in
// a --corpus manifest (private, local-only, never committed).
type Fixture = { name: string; path: string };
const fixtures: Fixture[] = [];
for (const f of fixtureArgs) {
  const p = isAbsolute(f) ? f : join(ROOT, f);
  fixtures.push({ name: p.split('/').pop()!, path: p });
}
const corpusPath = flag('--corpus');
if (corpusPath) {
  const abs = isAbsolute(corpusPath) ? corpusPath : join(ROOT, corpusPath);
  if (!existsSync(abs)) {
    console.error(`browser-cold-ab: --corpus manifest not found: ${abs}`);
    process.exit(2);
  }
  const entries = JSON.parse(readFileSync(abs, 'utf-8')) as Fixture[];
  fixtures.push(...entries);
}
if (fixtures.length === 0) {
  console.error('browser-cold-ab: no fixtures. Pass fixture paths and/or --corpus <manifest.json>.');
  process.exit(2);
}

validateBrowserFixtures(fixtures);
if (BASE_LABEL === BRANCH_LABEL) throw new Error('Base and branch labels must differ');
const sourceRevisions = {
  branch: requireSpanSource(ROOT, flag('--branch-revision')),
  base: DIST_BASE ? requireSpanSource(ROOT, flag('--base-revision')) : null,
};
prepareBrowserOutputs(RESULTS_DIR, JSONL_OUT, REPORT_JSON);
writeFileSync(join(RESULTS_DIR, 'source-revisions.json'), JSON.stringify(sourceRevisions, null, 2) + '\n');

// ---------------------------------------------------------------------------
// Minimal static server, root swappable between rounds without a restart —
// avoids running two `vite preview` processes just to alternate which build
// ViewerBenchmarkPage navigates to the configured origin.
// ---------------------------------------------------------------------------
let currentRoot = DIST_BRANCH;
let indexServed = 0;
const server = await startStaticServer({
  port: PORT,
  host: flag('--listen-host') ?? undefined,
  root: () => currentRoot,
  onServe: (pathname) => { if (pathname === '/') indexServed++; },
});
console.log(`browser-cold-ab: viewer origin ${viewerOrigin} (root swaps per side)`);

// ---------------------------------------------------------------------------
// Interleaved sampling
// ---------------------------------------------------------------------------
type Side = 'base' | 'branch';
const sides: Side[] = DIST_BASE ? ['base', 'branch'] : ['branch', 'branch'];
const labelOf = (s: Side, slot: number) => (DIST_BASE ? (s === 'base' ? BASE_LABEL : BRANCH_LABEL) : slot === 0 ? BASE_LABEL : BRANCH_LABEL);
const rootOf = (s: Side) => (s === 'base' ? DIST_BASE! : DIST_BRANCH);

let warnedSoftwareAdapter = false;
let failures = 0;
let ok = 0;

samples: for (let iter = 1; iter <= ITERS; iter++) {
  for (let slot = 0; slot < sides.length; slot++) {
    const side = sides[slot];
    const label = labelOf(side, slot);
    currentRoot = rootOf(side);
    const injectHere = FAULT_MS > 0 && FAULT_SIDE === (DIST_BASE ? side : slot === 0 ? 'base' : 'branch');

    for (const fixture of fixtures) {
      const tag = `${label}/${fixture.name}/round${iter}`;
      console.log(`browser-cold-ab: ${tag}${injectHere ? `  [fault-inject +${FAULT_MS}ms on ${FAULT_PATTERN}]` : ''}`);

      // Each sample owns a fresh context. Local launch also owns the process.
      let browser: Browser | undefined;
      let context: BrowserContext | undefined;
      let page: Page | undefined;
      let bp: ViewerBenchmarkPage | undefined;
      let record: Record<string, unknown> = { side: label, fixture: fixture.name, round: iter, ok: false,
        browserMode: cdpUrl ? 'cdp' : 'launch',
        viewerOrigin,
        ...(cdpUrl ? {} : {
          browserExecutable: browserExecutable ? resolve(browserExecutable) : chromium.executablePath(),
          browserLaunchOptions,
        }),
      };
      try {
        browser = await openColdAbBrowser(chromium, browserLaunchOptions, cdpUrl, CLOSE_TIMEOUT_MS);
        record.browserVersion = browser.version();
        // #4116-class risk: newContext()/newPage() ride the same CDP connection
        // as close(), but Playwright exposes no `timeout` option for either
        // (unlike chromium.launch(), which defaults to 30s on its own). Bound
        // them with the same helper and deadline so a stuck setup is reported
        // like any other sample failure instead of hanging the harness.
        context = await openColdAbContext(browser, CLOSE_TIMEOUT_MS, raceWithTimeout, closeContextWithTimeout);
        page = await raceWithTimeout(context.newPage(), CLOSE_TIMEOUT_MS, 'context.newPage()');
        bp = new ViewerBenchmarkPage(page, viewerOrigin);
        if (injectHere) {
          const pattern = new RegExp(FAULT_PATTERN);
          await context.route('**/*', async (route) => {
            if (pattern.test(route.request().url())) {
              await sleep(FAULT_MS);
            }
            await route.continue();
          });
        }

        const sizeMB = statSync(fixture.path).size / (1024 * 1024);
        const timeoutMs = Math.max(TIMEOUT_MS, sizeMB > 200 ? 600000 : sizeMB > 50 ? 300000 : TIMEOUT_MS);
        const indexBeforeSetup = indexServed;
        const fileSession = cdpUrl
          ? await raceWithTimeout(context.newCDPSession(page), CLOSE_TIMEOUT_MS, 'file input CDP session') : null;
        if (fileSession) {
          record.browserGpuFlags = await raceWithTimeout(readColdAbGpuFlags(fileSession), CLOSE_TIMEOUT_MS, 'CDP browser flags')
            .catch(() => /* swallow-ok: command-line metadata unavailable */ null);
        }
        const attachFile = fileSession ? async (path: string) => {
          let browserPath = path;
          if (process.platform === 'linux' && /Windows/i.test(String(record.userAgent))) {
            const mapped = spawnSync('wslpath', ['-w', path], { encoding: 'utf8', timeout: CLOSE_TIMEOUT_MS });
            if (mapped.status !== 0 || !mapped.stdout.trim()) throw new Error('Could not map the fixture path for Windows Chromium');
            browserPath = mapped.stdout.trimEnd();
          }
          await raceWithTimeout(setColdAbCdpFile(fileSession, browserPath), timeoutMs, 'CDP file selection');
          // The sample-owned context closes the page and session in finally.
        } : undefined;
        const metrics = await runColdSample(bp, { fixturePath: fixture.path, timeoutMs, attachFile, afterSetup: async () => {
          if (cdpUrl && (new URL(page!.url()).origin !== viewerOrigin || indexServed === indexBeforeSetup)) {
            throw new Error('Attached Chromium did not load the viewer from the harness distribution server');
          }
          const isolation = await page!.evaluate(() => ({
            userAgent: navigator.userAgent,
            crossOriginIsolated: globalThis.crossOriginIsolated,
            sharedArrayBufferAvailable: typeof SharedArrayBuffer !== 'undefined',
          }));
          record = { ...record, ...isolation };
          if (!isolation.crossOriginIsolated || !isolation.sharedArrayBufferAvailable) {
            throw new Error('Viewer is not cross-origin isolated; worker-pool sample invalid');
          }
        } });
        if (metrics.streamCompleteMs == null || !metrics.totalMeshes) {
          throw new Error('load did not reach streamCompleteMs / produced 0 meshes');
        }
        record = { ...record, ok: true, ...metrics };
        // #6993/#7164: a sample that lost its GPU device (or re-created it and
        // re-uploaded the scene) measured a different load. It is a failed
        // sample with its cause named, never a timing averaged with clean ones.
        const gpuHealth = await raceWithTimeout(readGpuHealth(page, bp.getConsoleLogs()), CLOSE_TIMEOUT_MS, 'gpu health');
        record.gpuHealth = gpuHealth;
        if (gpuHealth.contaminated) throw new Error(`GPU device lost during sample (${gpuHealth.reasons.join('; ')})`);
        // Adapter diagnostics run AFTER readiness so a slow request cannot give
        // renderer initialization a head start before the load clock (#7032).
        // A software adapter (SwiftShader: the only WebGPU headless Chromium has in
        // WSL/CI) initialises the renderer slowly enough to measure a different
        // load than a real GPU does. Say so once, and archive it with the sample.
        const adapter = await raceWithTimeout(page.evaluate(async () => {
          const host = globalThis as typeof globalThis & {
            __ifc_lite_render_stats__?: () => { adapter?: { vendor?: string; architecture?: string } | null };
          };
          const renderer = host.__ifc_lite_render_stats__?.()?.adapter ?? null;
          const a = await navigator.gpu?.requestAdapter();
          if (!a) return null;
          const fallback = 'isFallbackAdapter' in a && typeof a.isFallbackAdapter === 'boolean'
            ? a.isFallbackAdapter : a.info?.isFallbackAdapter;
          return {
            renderer,
            architecture: a.info?.architecture ?? '', vendor: a.info?.vendor ?? '',
            device: a.info?.device ?? '', description: a.info?.description ?? '',
            fallback: typeof fallback === 'boolean' ? fallback : null,
          };
        }), CLOSE_TIMEOUT_MS, 'gpu adapter diagnostics').catch((error) => {
          console.warn('browser-cold-ab: adapter diagnostics failed', error);
          return null;
        });
        record.gpuAdapter = adapter;
        if (cdpUrl && !isHardwareColdAbAdapter(adapter)) {
          throw new Error('CDP sample requires an identifiable hardware WebGPU adapter');
        }
        if (!warnedSoftwareAdapter && (!adapter || adapter.fallback !== false || adapter.architecture === 'swiftshader')) {
          warnedSoftwareAdapter = true;
          const diagnostic = !adapter ? 'no WebGPU adapter' : adapter.fallback === true || adapter.architecture === 'swiftshader'
            ? `software WebGPU adapter (${adapter.architecture || 'fallback'})` : `unknown WebGPU fallback status (${adapter.architecture || 'unspecified architecture'})`;
          console.warn(`browser-cold-ab: WARNING ${diagnostic}; timings are not qualified as real-GPU numbers. For a real GPU from WSL use a Windows Chrome launcher (see scripts/perf/frame-gpu-chrome.ts).`);
        }
        // Separate visual artifact, captured after the observed timing boundary.
        await page.screenshot({ timeout: CLOSE_TIMEOUT_MS, path: join(RESULTS_DIR,
          `${label}-${browserFixtureKey(fixture.name)}-r${iter}.png`) });
        writeFileSync(join(RESULTS_DIR, `${label}-${browserFixtureKey(fixture.name)}-r${iter}.console.log`), bp.getConsoleLogs().join('\n'));
      } catch (err) {
        // Never silently retry a product failure — record it, archive
        // whatever evidence exists, and move on. A retry-until-green loop
        // is exactly the shape that hid #3975's renderer SIGILLs.
        const message = err instanceof Error ? err.message : String(err);
        record = { ...record, ok: false, error: message };
        // A load that never became ready may have lost its device first (#7164): name it.
        if (!record.gpuHealth && page && bp) {
          record.gpuHealth = await raceWithTimeout(readGpuHealth(page, bp.getConsoleLogs()), CLOSE_TIMEOUT_MS, 'gpu health')
            .catch((healthError) => ({ error: String(healthError) }));
        }
        const failBase = join(RESULTS_DIR, `FAILED-${label}-${browserFixtureKey(fixture.name)}-r${iter}-${Date.now()}`);
        try {
          await page?.screenshot({ path: `${failBase}.png`, fullPage: false, timeout: CLOSE_TIMEOUT_MS });
        } catch (archiveError) {
          record.screenshotArchiveError = String(archiveError);
        }
        try {
          writeFileSync(`${failBase}.console.log`, bp?.getConsoleLogs().join('\n') ?? 'Browser/page startup failed before console observer attached');
        } catch (archiveError) {
          record.logArchiveError = String(archiveError);
          console.error(`browser-cold-ab: log archive failed: ${archiveError}`);
        }
        writeFileSync(`${failBase}.error.txt`, message);
        console.error(`browser-cold-ab: FAILED ${tag}: ${message} (evidence: ${failBase}.*)`);
      } finally {
        // #4116: `await x.close().catch(...)` only handles a *rejection*; a
        // close() call that never settles (observed on a 1.26 GB fixture, on
        // both arms of two unrelated experiments) is neither resolved nor
        // rejected, and blocked the whole harness forever with no diagnosis.
        // Bound each close with a deadline so a hang becomes a recorded,
        // named failure instead.
        const contextCloseError = await closeContextWithTimeout(context, CLOSE_TIMEOUT_MS);
        if (contextCloseError) {
          record.contextCloseError = contextCloseError;
          console.error(`browser-cold-ab: context cleanup failed: ${contextCloseError}`);
        }
        // Playwright closes local launches and disconnects CDP attachments.
        const browserCloseError = await closeBrowserWithTimeout(browser, CLOSE_TIMEOUT_MS);
        if (browserCloseError) {
          record.browserCloseError = browserCloseError;
          console.error(`browser-cold-ab: browser cleanup failed: ${browserCloseError}`);
        }
      }

      if (record.ok && (record.contextCloseError || record.browserCloseError)) {
        record.ok = false;
        record.error = 'Browser cleanup failed; sample isolation invalid';
      }
      writeFileSync(join(RESULTS_DIR, `${label}-${browserFixtureKey(fixture.name)}-r${iter}.json`), JSON.stringify(record, null, 2));
      if (record.ok) ok++;
      else failures++;
      appendFileSync(JSONL_OUT, JSON.stringify(record) + '\n');
      // A failed cleanup on the shared process can affect the next sample.
      if (cdpUrl && (record.contextCloseError || record.browserCloseError)) break samples;
    }
  }
}

server.close();
console.log(`browser-cold-ab: ${ok} sample(s) ok, ${failures} failed. Runs: ${JSONL_OUT}`);

// Hand off to the reporter.
const reportArgs = [join(__dirname, 'browser-ab-report.mjs'), JSONL_OUT, '--base', BASE_LABEL, '--branch', BRANCH_LABEL];
if (REPORT_JSON) reportArgs.push('--json', REPORT_JSON);
const result = spawnSync(process.execPath, reportArgs, { stdio: 'inherit' });
process.exit(failures > 0 ? 1 : (result.status ?? 1));
