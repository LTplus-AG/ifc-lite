/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawnSync } from 'node:child_process';
import type { CDPSession, Page } from '@playwright/test';
import { setColdAbCdpFile } from './browser-cold-launch.mjs';
import { raceWithTimeout } from './browser-cold-teardown.js';

function mapWslFixturePath(path: string, timeoutMs: number) {
  const mapped = spawnSync('wslpath', ['-w', path], { encoding: 'utf8', timeout: timeoutMs });
  if (mapped.status !== 0 || !mapped.stdout.trim()) throw new Error('Could not map the fixture path for Windows Chromium');
  return mapped.stdout.trimEnd();
}

function needsWslMapping(userAgent: string) {
  return process.platform === 'linux' && Boolean(process.env.WSL_DISTRO_NAME) && /Windows/i.test(userAgent);
}

export function coldAbFixturePath(path: string, userAgent: string, timeoutMs: number,
  map = needsWslMapping(userAgent) ? mapWslFixturePath : undefined,
) {
  const browserPath = map ? map(path, timeoutMs) : path;
  return { path: browserPath, fixtureRead: browserPath.startsWith('\\\\') ? '9p' : 'direct' };
}

// Playwright evaluates this source in Chromium. Keep it independent of helpers
// injected by the TypeScript loader in the Node process.
const CAPTURE_SOURCE = `(() => {
  const input = document.querySelector('input[type="file"]');
  if (!input) throw new Error('Viewer file input is unavailable');
  let file;
  const listener = (event) => {
    if (event.target !== input) return;
    file = input.files[0];
    document.removeEventListener('change', listener, true);
  };
  document.addEventListener('change', listener, true);
  return {
    async readable(size) {
      document.removeEventListener('change', listener, true);
      if (!file || file.size !== size) return false;
      try {
        return (await file.slice(0, 1).arrayBuffer()).byteLength === 1;
      } catch (error) {
        if (error instanceof DOMException && (error.name === 'NotReadableError' || error.name === 'NotFoundError')) {
          return false;
        }
        throw error;
      }
    },
  };
})()`;

export async function prepareColdAbFixture(session: CDPSession, page: Page, path: string, bytes: number, timeoutMs: number) {
  const capture = await raceWithTimeout(page.evaluateHandle<{ readable(size: number): Promise<boolean> }>(CAPTURE_SOURCE),
    timeoutMs, 'CDP fixture capture setup');
  return async () => {
    try {
      await raceWithTimeout(setColdAbCdpFile(session, path), timeoutMs, 'CDP file selection');
    } catch {
      // CDP selection errors can contain private paths.
      throw new Error('CDP could not select the fixture on the browser host');
    }
    const readable = await raceWithTimeout(capture.evaluate((selection, size) => selection.readable(size), bytes),
      timeoutMs, 'CDP fixture readability');
    // The sample-owned context releases the handle, including on timeouts.
    if (!readable) {
      throw new Error('Attached Chromium could not read the fixture at the expected size. Use a path visible to both hosts.');
    }
  };
}
