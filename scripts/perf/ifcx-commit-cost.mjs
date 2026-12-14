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
import { BOOT_OBSERVERS, waitShellQuiet } from './viewer-load-boot.mjs';
import { median, quantile } from './load-scoreboard-stats.mjs';
import { CHROME_ARGS, NVIDIA_ICD, cdpChromeArgs, wrapPageForCdpUpload } from './load-scoreboard-browser.mjs';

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

/** Where overlays go: over CDP on WSL, Windows %TEMP% (Windows Chrome reads it natively, not through 9P), else tmpdir(). */
function resolveOverlayRoot(cdpUrl) {
  if (cdpUrl && process.env.WSL_DISTRO_NAME) {
    try {
      const winTemp = execFileSync('/mnt/c/Windows/System32/cmd.exe', ['/c', 'echo %TEMP%'], { cwd: '/mnt/c', encoding: 'utf8', timeout: 5000 }).trim();
      // An unset variable echoes back literally (`%TEMP%`): that is no directory.
      if (winTemp && !winTemp.includes('%')) {
        const unixTemp = execFileSync('wslpath', ['-u', winTemp], { encoding: 'utf8', timeout: 5000 }).trim();
        if (unixTemp.startsWith('/') && existsSync(unixTemp)) return unixTemp;
      }
    } catch {
      /* swallow-ok: fall back to OS tmpdir when Windows TEMP lookup is unavailable */
    }
  }
  return tmpdir();
}

/** One fresh browser: the cold open, then `commits` commits. */
async function session({ chromium, executablePath, cdpUrl, baseUrl, fixture, commits, overlayDir }) {
  const file = join(ROOT, fixture.path), path = fixture.editPath;
  // Over CDP the attached Chrome brings its own profile.
  const profile = cdpUrl ? null : mkdtempSync(join(tmpdir(), 'ifcx-commit-'));
  let browser = null, context = null, upload = null;
  try {
    if (cdpUrl) {
      browser = await chromium.connectOverCDP(cdpUrl);
      context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    } else if (process.platform === 'linux') {
      const env = existsSync(NVIDIA_ICD) ? { ...process.env, VK_ICD_FILENAMES: NVIDIA_ICD, VK_DRIVER_FILES: NVIDIA_ICD } : process.env;
      context = await chromium.launchPersistentContext(profile, {
        env, executablePath, headless: false,
        viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, args: CHROME_ARGS,
      });
    } else {
      context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: false, viewport: null,
        args: ['--no-first-run', '--window-size=1920,1080', '--window-position=0,0'] });
    }
    await context.addInitScript(BOOT_OBSERVERS, { countersOff: true });
    const page = await openViewerPage(context, `${baseUrl}/?perfTrace=1`);
    upload = cdpUrl ? await wrapPageForCdpUpload(context, page) : null;
    let quietTimeouts = 0; // picks armed while earlier work still ran
    const timed = async (files, overlayCommit) => {
      if ((await waitShellQuiet(page)).timedOut) quietTimeouts++;
      const open = await openAndWaitInteractive(upload ? upload.target : page, files, { timeoutMs: 10 * 60 * 1000, overlayCommit });
      if (open.clockFrom !== 'change event') throw new Error(`${fixture.name}: clock started at the ${open.clockFrom}`);
      return open;
    };
    const cold = await timed([file], false);
    const { meshes } = await page.evaluate(readCommit, { path, key: KEY });
    const pageInfo = await page.evaluate(() => ({ adapter: globalThis.__ifc_lite_render_stats__?.()?.adapter ?? null, userAgent: navigator.userAgent }));
    if (!meshes) throw new Error(`${fixture.name}: the cold load holds no meshes`);
    const done = [];
    for (let i = 1; i <= commits; i++) {
      const open = await timed([writeOverlay(overlayDir, path, i)], true);
      const got = await page.evaluate(readCommit, { path, key: KEY });
      if (got.error || got.layers !== i + 1 || got.meshes !== meshes || !got.values.includes(`R${i}`)) {
        throw new Error(`${fixture.name} commit ${i} did not apply: ${JSON.stringify(got)}`);
      }
      done.push({ ms: open.interactiveMs, publishMs: open.propsMs });
    }
    return { cold: { ms: cold.interactiveMs, publishMs: cold.propsMs }, commits: done, meshes, quietTimeouts,
      browserVersion: (browser ?? context.browser())?.version() ?? null, ...pageInfo };
  } finally {
    await upload?.detach();
    await context?.close().catch(() => { /* swallow-ok: best-effort browser context close */ });
    await browser?.close().catch(() => { /* swallow-ok: CDP disconnect only */ });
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
  if (process.platform === 'linux' && !cdpUrl && (!display || display === ':0' || display === ':1')) {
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
  const overlayDir = mkdtempSync(join(resolveOverlayRoot(cdpUrl), 'ifcx-overlays-'));
  const sessions = Object.fromEntries(fixtures.map((f) => [f.name, []]));
  const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();
  const launchMode = cdpUrl ? 'cdp' : process.platform === 'linux' ? 'linux-xvfb' : 'local';
  const chromeArgs = cdpUrl ? cdpChromeArgs()
    : process.platform === 'linux' ? CHROME_ARGS : ['--no-first-run', '--window-size=1920,1080', '--window-position=0,0'];
  const provenance = {
    commit: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain') !== '',
    // The build measured may not be this checkout's: index.html names its hashed bundles.
    distIndexSha256: createHash('sha256').update(readFileSync(join(dist, 'index.html'))).digest('hex'),
    machine: { cpu: cpus()[0].model, cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), platform: process.platform, release: release() },
    workerKind: process.env.IFC_WORKER_KIND ?? null, workerJobId: process.env.IFC_WORKER_JOB_ID ?? null,
    timedEvidence: process.env.IFC_WORKER_KIND === 'benchmark', launchMode, chromeArgs,
    rounds, commits,
  };
  const report = () => ({ ...provenance,
    summary: Object.fromEntries(Object.entries(sessions).filter(([, s]) => s.length).map(([name, s]) => [name, summarize(s, commits)])),
    sessions });
  try {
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
    rmSync(overlayDir, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ ...report(), sessions: undefined }, null, 2));
}

main().catch((err) => { console.error(err.message); process.exit(1); });
