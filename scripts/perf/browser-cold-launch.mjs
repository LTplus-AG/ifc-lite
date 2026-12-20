/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** browser-cold-ab's historical WebGPU flags, kept unchanged for runs without a host GPU launch. */
import { isHardwareAdapter } from './hardware-adapter.mjs';

export const DEFAULT_COLD_AB_GPU_ARGS = Object.freeze(['--enable-gpu', '--enable-webgpu', '--enable-unsafe-webgpu', '--use-angle=default', '--ignore-gpu-blocklist']);

/**
 * Chrome launch flags for `browser-cold-ab.mts`. `IFC_GPU_CHROME_ARGS` (what
 * `ifc-gpu-check` exports, e.g. Pop's Vulkan launch for chrome-headless-shell)
 * replaces the defaults, plus the high-performance adapter pin: headless
 * Chrome on Pop otherwise gets SwiftShader or the integrated GPU, and a timing
 * A/B there measures the wrong device. The defaults stay unpinned, so a run
 * without the host variable launches exactly as before.
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function coldAbBrowserArgs(env) {
  const fromHost = (env.IFC_GPU_CHROME_ARGS ?? '').split(/\s+/).filter(Boolean);
  return fromHost.length ? [...fromHost, '--use-webgpu-power-preference=default-high-performance'] : [...DEFAULT_COLD_AB_GPU_ARGS];
}

/** Resolve the URL as seen by Chromium (including through an existing tunnel). */
export function coldAbViewerOrigin(port, override) {
  if (override == null) return new URL(`http://localhost:${port}`).origin;
  const url = new URL(override);
  if (!['http:', 'https:'].includes(url.protocol) || url.href !== url.origin + '/') {
    throw new Error('--viewer-origin must be an HTTP(S) origin without credentials, path, query or fragment');
  }
  return url.origin;
}

export async function openColdAbBrowser(chromium, launchOptions, cdpUrl, timeout) {
  if (cdpUrl == null) return chromium.launch(launchOptions);
  try {
    return await chromium.connectOverCDP(cdpUrl, { timeout, noDefaults: true });
  } catch {
    // Playwright connection failures can include credentials from the endpoint.
    throw new Error('Could not attach to the Chromium CDP endpoint');
  }
}

/** A timed-out request can still create a context later on the CDP server. */
export async function openColdAbContext(browser, timeout, race, closeContext) {
  const pending = browser.newContext();
  try {
    return await race(pending, timeout, 'browser.newContext()');
  } catch (error) {
    void pending.then((late) => closeContext(late, timeout), () => undefined);
    throw error;
  }
}

export function isHardwareColdAbAdapter(adapter) {
  if (adapter?.fallback !== false || !isHardwareAdapter(adapter.renderer)) return false;
  // Confirm the renderer used the adapter identified by the post-load probe.
  const vendor = adapter.renderer?.vendor?.trim();
  const architecture = adapter.renderer?.architecture?.trim();
  const identified = (value) => Boolean(value) && value.toLowerCase() !== 'unknown';
  if (!identified(vendor) || !identified(architecture)
      || vendor !== adapter.vendor?.trim() || architecture !== adapter.architecture?.trim()) return false;
  return !/swiftshader|llvmpipe|lavapipe|software|warp|basic render|0x(?:c0de|008c)\b/i.test(
    [vendor, architecture, adapter.device, adapter.description].join(' '),
  );
}

/** Select an existing browser-host file without transferring it into JS memory. */
export async function setColdAbCdpFile(session, path) {
  const { root } = await session.send('DOM.getDocument');
  const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type="file"]' });
  if (!nodeId) throw new Error('Viewer file input is unavailable');
  await session.send('DOM.setFileInputFiles', { nodeId, files: [path] });
}

/** Keep GPU flags only. Browser arguments can include unrelated secrets and paths. */
export async function readColdAbGpuFlags(session) {
  try {
    const { arguments: args } = await session.send('Browser.getBrowserCommandLine');
    return args.flatMap((arg) => {
      if (/^--(?:enable-gpu|disable-gpu|enable-webgpu|enable-unsafe-webgpu|ignore-gpu-blocklist|disable-software-rasterizer|disable-gpu-vsync|use-vulkan(?:=[\w-]+)?|(?:use-angle|use-gl|use-webgpu-power-preference)=[\w-]+)$/.test(arg)) return [arg];
      const features = arg.startsWith('--enable-features=') ? arg.slice('--enable-features='.length).split(',') : [];
      const vulkan = features.filter((feature) => /^[\w-]*vulkan[\w-]*$/i.test(feature));
      return vulkan.length ? [`--enable-features=${vulkan.join(',')}`] : [];
    });
  } catch {
    // Chromium exposes this command only when launched with enable-automation.
    return null;
  }
}
