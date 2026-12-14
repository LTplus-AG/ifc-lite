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
 *   are warm, so its `browser-cold` rows are NOT fully cold and never compare with `local` rows. Every CDP call is
 *   bounded: Playwright's CDPSession.send has no timeout of its own.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';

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

/** A resumed run continues one launch mode; segments from before launch modes were recorded were local launches. */
export function checkResumeLaunchMode(segments, mode) {
  const other = (segments ?? []).find((seg) => (seg.launchMode ?? 'local') !== mode);
  if (other) {
    throw new Error(`--resume would mix launch modes: an earlier segment ran ${other.launchMode ?? 'local'}, this one is ${mode} `
      + '(IFC_GPU_CDP_URL decides). Their rows are not comparable; resume with the same launch or start a new --out.');
  }
}

/** An A/A reference only floors comparisons of its own launch mode (a report from before modes were recorded is local). */
export function checkReferenceLaunchMode(refHost, mode, refPath) {
  const modes = new Set([refHost?.launchMode ?? 'local', ...(refHost?.segments ?? []).map((seg) => seg.launchMode ?? 'local')]);
  if (modes.size !== 1 || !modes.has(mode)) {
    throw new Error(`--aa-reference was measured with launch mode ${[...modes].join('+')}, this run is ${mode} (IFC_GPU_CDP_URL decides): `
      + `its floors do not apply. Record an A/A in the same launch mode: ${refPath}`);
  }
}

/**
 * True for an X display that is not the desktop: the display number parsed from `[host]:display[.screen]`
 * (`:97`, `unix:97.0`) must be above 1. `:0`, `:0.0`, `unix:0`, `:1.0`, an unset or unparsable value are refused.
 */
export function privateDisplay(display) {
  const match = /^[^:]*:(\d+)(?:\.\d+)?$/.exec(String(display ?? ''));
  return match !== null && Number(match[1]) > 1;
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
 * Copy `filePath` under `stageRoot` (outside any timer), so Windows Chrome reads it from its own disk instead of
 * through \\wsl.localhost (9P). No root: the file is used where it is. `cleanup()` removes the copy.
 */
export function stageFile(filePath, stageRoot) {
  if (!stageRoot) return { path: filePath, cleanup: () => {} };
  const dir = mkdtempSync(join(stageRoot, 'ifcx-stage-'));
  const path = join(dir, basename(filePath));
  copyFileSync(filePath, path);
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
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
  const cdp = rows.filter((row) => row.launchMode === 'cdp').length;
  if (cdp === 0) return [];
  const mixed = cdp < rows.length ? ` ${rows.length - cdp} row(s) were local launches: the two modes are not comparable.` : '';
  return ['', '## Launch mode', '',
    `${cdp} of ${rows.length} browser row(s) attached over IFC_GPU_CDP_URL: each open got a fresh context (empty storage and `
    + 'IndexedDB) in an already-running Chrome whose browser and GPU processes were warm. Their `browser-cold` values are not '
    + 'fully cold; compare them only with rows of the same launch mode. The host-load columns (load1, pressure) describe the '
    + `machine running this harness, not the Chrome host.${mixed}`];
}
