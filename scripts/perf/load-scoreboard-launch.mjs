/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How a scoreboard / IFCX probe browser is launched, shared by load-scoreboard.mjs, load-scoreboard-browser.mjs,
 * load-scoreboard-report.mjs, load-scoreboard-ifcx.mjs and ifcx-commit-cost.mjs, so both IFCX probes run one launch.
 *
 * - `local`: a fresh Chrome process with an empty profile per sample (headed, on the caller's private Xvfb display;
 *   nothing here starts one). `browser-cold` rows are fully cold, OS file cache aside.
 * - `cdp` (`IFC_GPU_CDP_URL` set, the PC's Windows Chrome): a fresh browser context per sample in an already-running
 *   Chrome. Tabs, storage and IndexedDB are isolated, but the browser and GPU processes, shader caches and the driver
 *   are warm, so its `browser-cold` rows are NOT fully cold and never compare with `local` rows. The raw CDPSession
 *   calls (its send has no timeout of its own), the connect, the context, the detach, the closes, the open's own page
 *   reads, the adapter and GPU-health reads and a failed sample's screenshot are bounded; other page-level calls have
 *   no timeout of their own, as in a local launch.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

export const CDP_TIMEOUT_MS = 30000;
export const CHROME_ARGS = ['--enable-gpu', '--enable-unsafe-webgpu', '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan',
  '--use-angle=vulkan', '--ignore-gpu-blocklist', '--use-webgpu-power-preference=default-high-performance',
  '--hide-scrollbars', '--no-first-run', '--window-size=1920,1080', '--window-position=0,0'];
export const NVIDIA_ICD = '/usr/share/vulkan/icd.d/nvidia_icd.json';
const VIEWPORT = { width: 1920, height: 1080 };

export const launchModeOf = (env = process.env) => (env.IFC_GPU_CDP_URL ? 'cdp' : 'local');

/** The flags of the Chrome a CDP sample attaches to, as the launcher exported them. */
export const cdpChromeArgs = (env = process.env) => (env.IFC_GPU_CHROME_ARGS ?? '').split(/\s+/).filter(Boolean);

/** What a browser row (and a run's host segment) records about its launch. */
export function launchProvenance(mode, env = process.env) {
  return mode === 'cdp'
    ? { launchMode: 'cdp', isolation: 'context', fullyCold: false, cdpUrl: env.IFC_GPU_CDP_URL ?? null, chromeArgs: cdpChromeArgs(env) }
    : { launchMode: 'local', isolation: 'process', fullyCold: true, cdpUrl: null, chromeArgs: CHROME_ARGS };
}

/**
 * What a row's timings depend on in its launch: the mode, and over CDP how Chrome read the measured fixtures: a copy
 * staged in Windows' temp dir (`cdp+staged`), through \\wsl.localhost from WSL (`cdp+9p`), some each way (`cdp+mixed`),
 * or from its own disk, on its own host or under /mnt/<drive>/ from WSL (`cdp`). A CDP record with no known read
 * (`cdp+unrecorded`) matches nothing. A record from before launch modes were recorded was a local launch.
 */
export const launchLabel = (rec) => {
  const mode = rec?.launchMode ?? 'local';
  if (mode !== 'cdp') return mode;
  if (rec?.fixturesStaged) return 'cdp+staged';
  // Unstaged CDP records from before fixtureRead was recorded, or with fixture paths unknown, match nothing.
  const read = rec?.fixtureRead;
  return read === 'direct' ? 'cdp' : read === '9p' || read === 'mixed' ? `cdp+${read}` : 'cdp+unrecorded';
};

/** Segments, and the browser rows among sample rows (a boot or native row launches no attached Chrome). */
const browserRecords = (records) => (records ?? []).filter((rec) => rec.lane === undefined || String(rec.lane).startsWith('browser'));

/**
 * A resumed run continues one launch (`launch`: this run's provenance). `records` are the earlier host segments and
 * sample rows: rows count too, so an out dir with samples but no host.json cannot take rows of another launch.
 */
export function checkResumeLaunchMode(records, launch) {
  // An unrecorded CDP read matches nothing, itself included: two unknowns may be a staged and a 9P run.
  const other = browserRecords(records).find((rec) => launchLabel(rec) !== launchLabel(launch) || launchLabel(rec) === 'cdp+unrecorded');
  if (other) {
    throw new Error(`--resume would mix launch modes: an earlier segment or row ran ${launchLabel(other)}, this one is ${launchLabel(launch)} `
      + '(IFC_GPU_CDP_URL and the Windows temp dir decide). Their rows are not comparable; resume with the same launch or start a new --out.');
  }
}

/** An A/A reference only floors comparisons of its own launch (`launch`: this run's provenance). */
export function checkReferenceLaunchMode(refHost, launch, refPath) {
  if (!refHost) throw new Error(`--aa-reference has no host record, so its launch is unknown: ${refPath}`);
  const modes = new Set([refHost, ...(refHost?.segments ?? [])].map(launchLabel));
  if (modes.size !== 1 || !modes.has(launchLabel(launch)) || modes.has('cdp+unrecorded')) {
    throw new Error(`--aa-reference was measured with launch mode ${[...modes].join('+')}, this run is ${launchLabel(launch)} `
      + `(IFC_GPU_CDP_URL and the Windows temp dir decide): its floors do not apply. Record an A/A in the same launch mode: ${refPath}`);
  }
}

/**
 * True for an X display that is not the desktop: the display number parsed from `[host]:display[.screen]`
 * (`:97`, `unix:97.0`, `[::1]:97.0`, libxcb's `tcp/[::1]:97.0`) must be 2..65535. `:0`, `:0.0`, `unix:0`, `:1.0`, an unset or unparsable value
 * are refused, and so is a number libxcb would wrap (`:4294967296` is display 0).
 */
export function privateDisplay(display) {
  const match = /^(?:[a-z0-9]+\/)?(?:\[[0-9A-Fa-f:.]+\]|[^:[\]/]*):(\d+)(?:\.\d+)?$/.exec(String(display ?? ''));
  return match !== null && Number(match[1]) > 1 && Number(match[1]) <= 65535;
}

/** `promise`, or a rejection naming `what` once `ms` pass. */
export function withTimeout(promise, ms, what) {
  let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms); });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Windows' temp dir as a WSL path, when attaching over CDP from WSL; else null. It comes from the .NET API through
 * PowerShell's -Command, not from expanding %TEMP% in a cmd.exe shell.
 */
export function windowsTempDir(env = process.env) {
  if (!env.IFC_GPU_CDP_URL || !env.WSL_DISTRO_NAME) return null;
  try {
    const winTemp = execFileSync('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '[System.IO.Path]::GetTempPath()'], { cwd: '/mnt/c', encoding: 'utf8', timeout: 15000 }).trim();
    if (!/^[A-Za-z]:\\/.test(winTemp)) return null;
    const unixTemp = execFileSync('wslpath', ['-u', winTemp], { encoding: 'utf8', timeout: 5000 }).trim();
    return unixTemp.startsWith('/') && existsSync(unixTemp) ? unixTemp : null;
  } catch {
    return null; // swallow-ok: no Windows temp dir reachable; callers fall back to reading through WSL
  }
}

/**
 * Before a report publishes anything from recorded `rows`: their browser rows must share one launch, and match the
 * launch `host` (host.json) records, or an A/A report's own floors would mix launches. Then the floors of the A/A
 * report at `refPath` (null: none), refused when it ran another launch than the rows.
 */
export function referenceFloors(refPath, rows, host) {
  const browserRows = browserRecords(rows);
  const labels = new Set(browserRows.map(launchLabel));
  if (labels.size > 1) throw new Error(`the rows mix launch modes (${[...labels].join(', ')}): no floor applies to all of them`);
  const rowLabel = launchLabel(browserRows[0]);
  const hostLabels = new Set([host, ...(host?.segments ?? [])].map(launchLabel));
  if (browserRows.length && host && (hostLabels.size !== 1 || !hostLabels.has(rowLabel))) {
    throw new Error(`the rows ran launch mode ${rowLabel}, but host.json records ${[...hostLabels].join('+')}: the run is not one launch`);
  }
  if (!refPath) return null;
  const ref = JSON.parse(readFileSync(refPath, 'utf8'));
  if (browserRows.length) checkReferenceLaunchMode(ref.host, browserRows[0], refPath);
  return ref.floors;
}

/**
 * Copy `filePath` under `stageRoot` (outside any timer), so Windows Chrome reads it from its own disk instead of
 * through \\wsl.localhost (9P). No root: the file is used where it is. A failed copy removes its dir before it throws;
 * `cleanup()` removes the copy with a few bounded retries and never throws (Windows may still hold the file after a
 * bounded close gave up): it returns the path it had to leave behind, else null.
 */
export function stageFile(filePath, stageRoot) {
  if (!stageRoot) return { path: filePath, cleanup: () => {} };
  const dir = mkdtempSync(join(stageRoot, 'ifcx-stage-'));
  const remove = () => {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); return null; } catch { return dir; }
  };
  const path = join(dir, basename(filePath));
  try { copyFileSync(filePath, path); } catch (err) {
    const left = remove();
    throw left ? new Error(`${err.message} (staged dir left behind: ${left})`, { cause: err }) : err;
  }
  return { path, cleanup: remove };
}

/**
 * How Windows Chrome reads unstaged fixture `paths` handed over from WSL: from its own disk when the path (symlinks
 * resolved) is under /mnt/<drive>/ (`direct`), else through \\wsl.localhost (`9p`); `mixed` when both, `unknown`
 * with no paths.
 */
/** The paths of the fixtures a run measures (`only`: its --fixtures names, else all), resolved from `root`. */
export function measuredFixturePaths(fixtures, only, root) {
  return fixtures.filter((f) => !only || only.includes(f.name)).map((f) => resolve(root, f.path));
}

export function unstagedRead(paths) {
  if (!paths?.length) return 'unknown';
  const onWindowsDisk = paths.map((path) => {
    let real = path;
    try { real = realpathSync(path); } catch { /* swallow-ok: classified as given; a missing fixture fails where it opens */ }
    return /^\/mnt\/[a-z]\//i.test(real);
  });
  return onWindowsDisk.every(Boolean) ? 'direct' : onWindowsDisk.some(Boolean) ? 'mixed' : '9p';
}

/**
 * A scoreboard run's launch, resolved once: its mode (a run with no browser row attaches nothing, so it is local
 * whatever IFC_GPU_CDP_URL says), the Windows temp dir its CDP samples stage fixtures in (null: read where they are),
 * and the provenance every browser row and segment carries, including whether fixtures were staged. A wrapper that
 * already resolved it hands the stage dir down in IFC_SCOREBOARD_STAGE_DIR (empty: none), so both see one lookup.
 */
export function runLaunch(browserRows, env = process.env, tempDir = windowsTempDir, fixturePaths = []) {
  const mode = browserRows ? launchModeOf(env) : 'local';
  const handed = env.IFC_SCOREBOARD_STAGE_DIR;
  // A handed dir that is gone would silently become another launch than the one the wrapper checked: refused.
  if (mode === 'cdp' && handed && !existsSync(handed)) throw new Error(`IFC_SCOREBOARD_STAGE_DIR names a missing dir: ${handed}`);
  const stageDir = mode !== 'cdp' ? null : handed !== undefined ? handed || null : tempDir(env);
  // Unstaged is 9P only from WSL and off /mnt/<drive>/ (unstagedRead): on Chrome's own host it reads paths directly.
  const fixtureRead = stageDir ? 'staged' : mode === 'cdp' && env.WSL_DISTRO_NAME ? unstagedRead(fixturePaths) : 'direct';
  return { stageDir, provenance: { ...launchProvenance(mode, env), fixturesStaged: Boolean(stageDir), fixtureRead } };
}

/**
 * One probe browser: over CDP a fresh context in the attached Chrome (bounded connect and context), else a fresh
 * persistent profile launched headed with the scoreboard's flags. Returns `{ browser, context }`.
 */
export async function openProbeContext({ chromium, mode, profileDir, env, executablePath, args = CHROME_ARGS, timeoutMs = CDP_TIMEOUT_MS }) {
  if (mode === 'cdp') {
    const browser = await chromium.connectOverCDP(process.env.IFC_GPU_CDP_URL, { timeout: timeoutMs });
    try {
      return { browser, context: await withTimeout(browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 }), timeoutMs, 'CDP newContext') };
    } catch (err) {
      await withTimeout(browser.close(), timeoutMs, 'CDP disconnect').catch(() => { /* swallow-ok: the context error is the one reported */ });
      throw err;
    }
  }
  return { browser: null, context: await chromium.launchPersistentContext(profileDir, { env, executablePath, headless: false,
    viewport: VIEWPORT, deviceScaleFactor: 1, args }) };
}

/** Close what openProbeContext opened. A local close stays unbounded (its profile is removed after it); a remote one may never answer. */
export async function closeProbeContext({ browser, context, mode, timeoutMs = CDP_TIMEOUT_MS }) {
  const bound = (p, what) => (mode === 'cdp' ? withTimeout(p, timeoutMs, what) : p);
  if (context) await bound(context.close(), 'CDP context close').catch(() => { /* swallow-ok: best-effort browser context close */ });
  if (browser) await bound(browser.close(), 'CDP disconnect').catch(() => { /* swallow-ok: CDP disconnect only */ });
}

/** Report lines naming the launch modes of the browser rows; empty when every row was a local launch. */
export function launchSection(samples) {
  const rows = samples.filter((row) => String(row.lane ?? '').startsWith('browser'));
  const cdpRows = rows.filter((row) => row.launchMode === 'cdp'), cdp = cdpRows.length;
  if (cdp === 0) return [];
  const mixed = cdp < rows.length ? ` ${rows.length - cdp} row(s) were local launches: the two modes are not comparable.` : '';
  const ninep = cdpRows.filter((row) => row.fixtureRead === '9p' || row.fixtureRead === 'mixed').length;
  const viaNinep = ninep ? ` ${ninep} of the CDP rows ran a plan whose fixtures (all or some) were read through \\\\wsl.localhost (9P): their opens include that read.` : '';
  return ['', '## Launch mode', '',
    `${cdp} of ${rows.length} browser row(s) attached over IFC_GPU_CDP_URL: each open got a fresh context (empty storage and `
    + 'IndexedDB) in an already-running Chrome whose browser and GPU processes were warm. Their `browser-cold` values are not '
    + 'fully cold; compare them only with rows of the same launch mode. The host-load columns (load1, pressure) describe the '
    + `machine running this harness, not the Chrome host.${mixed}${viaNinep}`];
}

/**
 * Exit 0 once stdout has drained, `graceMs` later, so an attached Chrome's socket that never closed cannot keep the
 * process alive; a stdout reader that never drains still gets `fallbackMs` before the exit.
 */
export function exitAfterDrain({ graceMs = 5000, fallbackMs = 60000 } = {}) {
  const exit = () => process.exit(process.exitCode ?? 0);
  setTimeout(exit, fallbackMs).unref();
  process.stdout.write('', () => setTimeout(exit, graceMs).unref());
}
