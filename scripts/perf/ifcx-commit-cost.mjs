#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @unwired-by-design a manual measurement: needs a built viewer, the fetched fixtures and a headed Chrome with WebGPU.
 *
 * Cost of one commit through `addIfcxOverlays` on an already-loaded IFCX stack (README, "IFCX commit cost").
 *
 *   node scripts/perf/ifcx-commit-cost.mjs [--dist apps/viewer/dist] [--rounds 5] [--commits 5] [--fixtures a,b] [--out FILE]
 *
 * Each round is a fresh Chrome profile per fixture of `ifcx-load-plan.json`: one cold open, then `--commits` commits
 * in the same page. A commit picks a one-attribute overlay through the add-model input, so it runs the product route
 * into `addIfcxOverlays`; the stack grows by one layer each time. Both are timed by the IFCX rule of
 * viewer-load-probe-ifcx.mjs, from the input's change event. A commit counts only if the composed model then holds
 * the committed value, the expected layer count and the cold load's mesh count.
 */

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openAndWaitInteractive, openViewerPage, startViewerServer } from './viewer-load-probe.mjs';
import { BOOT_OBSERVERS, SHELL_QUIET_CAP_MS, waitShellQuiet } from './viewer-load-boot.mjs';
import { median, quantile } from './load-scoreboard-stats.mjs';
import { NVIDIA_ICD, wrapPageForCdpUpload } from './load-scoreboard-browser.mjs';
import { CDP_TIMEOUT_MS, closeProbeContext, exitAfterDrain, openProbeContext, privateDisplay, runLaunch, stageFile, withTimeout } from './load-scoreboard-launch.mjs';

/** The installed Chrome's flags for a local launch off Linux (no Vulkan flags, no private display). */
const LOCAL_ARGS = ['--no-first-run', '--window-size=1920,1080', '--window-position=0,0'];

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** The property the repository's own fire-rating overlay fixtures edit. */
const KEY = 'bsi::ifc::prop::FireRating';

/** The edited node: the first wall of the base layer. */
function editTarget(file) {
  const node = JSON.parse(readFileSync(file, 'utf8')).data.find((n) => n.attributes?.['bsi::ifc::class']?.code === 'IfcWall');
  if (!node) throw new Error(`no IfcWall node to edit in ${file}`);
  return node.path;
}

function writeOverlay(dir, path, index) {
  const file = join(dir, `commit-${index}.ifcx`);
  writeFileSync(file, JSON.stringify({
    header: { id: `perf/commit-${index}`, ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'perf', timestamp: '' },
    imports: [],
    schemas: { [KEY]: { value: { dataType: 'String' } } },
    data: [{ path, attributes: { [KEY]: `R${index}` } }],
  }));
  return file;
}

/** In page: what the open model holds for the edited node. */
function readCommit({ path, key }) {
  const s = globalThis.__ifc_lite_viewer_store__.getState();
  const [model] = s.models.values();
  const id = s.layerStackPathToId?.get(path);
  const name = key.split('::').pop();
  const values = id === undefined ? [] : model.ifcDataStore.properties.getForEntity(id)
    .flatMap((set) => set.properties).filter((p) => p.name === name).map((p) => p.value);
  return { layers: s.layerStack.length, values, meshes: model.geometryResult?.meshes.length ?? 0,
    error: s.error };
}

/**
 * One fresh browser: the cold open, then `commits` commits. The launch is the load probe's (openProbeContext): a fresh
 * context over CDP, else a fresh profile headed with the scoreboard's flags on Linux; other hosts use the installed Chrome.
 */
async function session({ chromium, executablePath, cdpUrl, baseUrl, fixture, commits, overlayDir }) {
  const file = fixture.coldPath, path = fixture.editPath;
  const mode = cdpUrl ? 'cdp' : 'local';
  // Over CDP the attached Chrome brings its own profile.
  const profile = cdpUrl ? null : mkdtempSync(join(tmpdir(), 'ifcx-commit-'));
  let browser = null, context = null, upload = null;
  try {
    if (cdpUrl || process.platform === 'linux') {
      const env = !cdpUrl && existsSync(NVIDIA_ICD) ? { ...process.env, VK_ICD_FILENAMES: NVIDIA_ICD, VK_DRIVER_FILES: NVIDIA_ICD } : process.env;
      ({ browser, context } = await openProbeContext({ chromium, mode, profileDir: profile, env, executablePath }));
    } else {
      context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: false, viewport: null,
        args: LOCAL_ARGS });
    }
    await context.addInitScript(BOOT_OBSERVERS, { countersOff: true });
    const page = await openViewerPage(context, `${baseUrl}/?perfTrace=1`);
    upload = cdpUrl ? await wrapPageForCdpUpload(context, page) : null;
    const reads = upload ? upload.target : page; // over CDP its evaluate is bounded
    let quietTimeouts = 0; // picks armed while earlier work still ran
    const timed = async (files, overlayCommit) => {
      // Its polls run at the page's pace (raw page): a busy page counts toward quietTimeouts. Its in-page 15 s cap cannot
      // stop a renderer that never yields, so over CDP the whole wait ends at that cap plus a CDP bound and the session
      // fails: a pick armed while a stale wait still runs on a stalled page would be a tainted measurement.
      const quiet = waitShellQuiet(page, { timeoutMs: SHELL_QUIET_CAP_MS });
      if ((await (cdpUrl ? withTimeout(quiet, SHELL_QUIET_CAP_MS + CDP_TIMEOUT_MS, 'CDP shell-quiet wait') : quiet)).timedOut) quietTimeouts++;
      const open = await openAndWaitInteractive(reads, files, { timeoutMs: 10 * 60 * 1000, overlayCommit });
      if (open.clockFrom !== 'change event') throw new Error(`${fixture.name}: clock started at the ${open.clockFrom}`);
      return open;
    };
    const cold = await timed([file], false);
    const { meshes } = await reads.evaluate(readCommit, { path, key: KEY });
    const pageInfo = await reads.evaluate(() => ({ adapter: globalThis.__ifc_lite_render_stats__?.()?.adapter ?? null, userAgent: navigator.userAgent }));
    if (!meshes) throw new Error(`${fixture.name}: the cold load holds no meshes`);
    const done = [];
    for (let i = 1; i <= commits; i++) {
      const open = await timed([writeOverlay(overlayDir, path, i)], true);
      const got = await reads.evaluate(readCommit, { path, key: KEY });
      if (got.error || got.layers !== i + 1 || got.meshes !== meshes || !got.values.includes(`R${i}`)) {
        throw new Error(`${fixture.name} commit ${i} did not apply: ${JSON.stringify(got)}`);
      }
      done.push({ ms: open.interactiveMs, publishMs: open.propsMs });
    }
    return { cold: { ms: cold.interactiveMs, publishMs: cold.propsMs }, commits: done, meshes, quietTimeouts,
      browserVersion: (browser ?? context.browser())?.version() ?? null, ...pageInfo };
  } finally {
    await upload?.detach();
    await closeProbeContext({ browser, context, mode });
    if (profile) rmSync(profile, { recursive: true, force: true });
  }
}

function stats(xs, digits = 0) {
  const round = (x) => Number(x.toFixed(digits));
  return { n: xs.length, median: round(median(xs)), q1: round(quantile(xs, 0.25)), q3: round(quantile(xs, 0.75)),
    min: round(Math.min(...xs)), max: round(Math.max(...xs)) };
}

function summarize(sessions, commits) {
  const all = sessions.flatMap((s) => s.commits);
  return {
    coldMs: stats(sessions.map((s) => s.cold.ms)),
    commitMs: stats(all.map((c) => c.ms)),
    commitPublishMs: stats(all.map((c) => c.publishMs)),
    load1: stats(sessions.map((s) => s.load1), 1),
    quietTimeouts: sessions.reduce((sum, s) => sum + s.quietTimeouts, 0),
    // By position in the session: shows drift with stack depth and with memory pressure.
    commitMedianByIndexMs: Array.from({ length: commits }, (_, i) => Math.round(median(sessions.map((s) => s.commits[i].ms)))),
  };
}

async function main() {
  const { values } = parseArgs({ options: { dist: { type: 'string', default: join(ROOT, 'apps/viewer/dist') },
    rounds: { type: 'string', default: '5' }, commits: { type: 'string', default: '5' }, fixtures: { type: 'string' }, out: { type: 'string' } } });
  const rounds = Number(values.rounds), commits = Number(values.commits);
  for (const [name, n] of [['rounds', rounds], ['commits', commits]]) if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer`);
  const dist = resolve(values.dist);
  if (values.out) mkdirSync(dirname(resolve(values.out)), { recursive: true });
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`no built viewer at ${dist}: pnpm turbo build --filter=@ifc-lite/viewer...`);
  const cdpUrl = process.env.IFC_GPU_CDP_URL || null;
  const display = process.env.DISPLAY;
  if (process.platform === 'linux' && !cdpUrl && !privateDisplay(display)) {
    throw new Error('Linux run needs a private Xvfb DISPLAY (e.g. :97) or IFC_GPU_CDP_URL');
  }
  const plan = JSON.parse(readFileSync(new URL('./ifcx-load-plan.json', import.meta.url), 'utf8'));
  const wanted = values.fixtures?.split(',') ?? plan.fixtures.map((f) => f.name);
  const fixtures = wanted.map((name) => {
    const fixture = plan.fixtures.find((f) => f.name === name);
    if (!fixture) throw new Error(`--fixtures: ${name} is not in ifcx-load-plan.json`);
    if (!existsSync(join(ROOT, fixture.path))) throw new Error(`missing ${fixture.path}: run pnpm fixtures`);
    return { ...fixture, editPath: editTarget(join(ROOT, fixture.path)) };
  });
  const { chromium } = createRequire(join(ROOT, 'package.json'))('@playwright/test');
  const executablePath = !cdpUrl && process.platform === 'linux' ? (process.env.CHROME || chromium.executablePath()) : null;
  const { server, baseUrl } = await startViewerServer(() => dist);
  // Over CDP from WSL, overlays and the cold-open fixtures live in Windows' own temp dir, so Windows Chrome reads them
  // natively instead of through \\wsl.localhost (9P); the fixtures are copied once, at the top of the try below,
  // outside every timer.
  // Unstaged, the overlays are written under this machine's tmpdir(): Chrome reads them like the fixtures.
  const readPaths = [...fixtures.map((f) => join(ROOT, f.path)), tmpdir()];
  const launch = runLaunch(true, process.env, undefined, readPaths), winTemp = launch.stageDir;
  const sessions = Object.fromEntries(fixtures.map((f) => [f.name, []]));
  const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();
  const provenance = {
    commit: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain') !== '',
    // The build measured may not be this checkout's: index.html names its hashed bundles.
    distIndexSha256: createHash('sha256').update(readFileSync(join(dist, 'index.html'))).digest('hex'),
    machine: { cpu: cpus()[0].model, cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), platform: process.platform, release: release() },
    workerKind: process.env.IFC_WORKER_KIND ?? null, workerJobId: process.env.IFC_WORKER_JOB_ID ?? null,
    // Over CDP each session is a fresh context in a running Chrome: its cold open is not a fully cold browser. load1 is
    // this harness's machine (WSL), not the Chrome host's.
    // The scoreboard's launch record; off Linux a local launch uses the plain flags, on Linux it names its private Xvfb.
    timedEvidence: process.env.IFC_WORKER_KIND === 'benchmark', ...launch.provenance,
    ...(cdpUrl || process.platform === 'linux' ? {} : { chromeArgs: LOCAL_ARGS }),
    xvfbDisplay: !cdpUrl && process.platform === 'linux' ? display : null,
    rounds, commits,
  };
  const report = () => ({ ...provenance,
    summary: Object.fromEntries(Object.entries(sessions).filter(([, s]) => s.length).map(([name, s]) => [name, summarize(s, commits)])),
    sessions });
  const overlayDir = mkdtempSync(join(winTemp ?? tmpdir(), 'ifcx-overlays-'));
  try {
    // Inside the try: a failed copy still removes overlayDir and what was staged in it.
    for (const fixture of fixtures) fixture.coldPath = stageFile(join(ROOT, fixture.path), winTemp ? overlayDir : null).path;
    for (let round = 1; round <= rounds; round++) {
      for (const fixture of fixtures) {
        const load1 = loadavg()[0]; // before this session's Chrome starts: other work on the machine
        const result = await session({ chromium, executablePath, cdpUrl, baseUrl, fixture, commits, overlayDir });
        sessions[fixture.name].push({ load1, ...result });
        // After every session, so a late failure keeps the finished ones.
        if (values.out) writeFileSync(resolve(values.out), JSON.stringify(report(), null, 2) + '\n');
        console.error(`round ${round} ${fixture.name}: load ${load1.toFixed(1)}, cold ${result.cold.ms.toFixed(0)} ms, commits ${result.commits.map((c) => c.ms.toFixed(0)).join(' ')} ms`);
      }
    }
  } finally {
    server.close();
    // Windows may still hold a staged file after a bounded close gave up: the run's own outcome is what is reported.
    try { rmSync(overlayDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (err) {
      console.error(`WARNING: staged overlays and fixtures left behind: ${overlayDir} (${err.code ?? err.message})`);
    }
  }
  console.log(JSON.stringify({ ...report(), sessions: undefined }, null, 2));
}

// On success an attached Chrome's socket that never closed must not keep the process alive.
main().then(() => exitAfterDrain(),
  (err) => { console.error(err.message); process.exit(1); });
