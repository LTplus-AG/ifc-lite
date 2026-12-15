/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { spawnSync } from 'node:child_process';
import type { CDPSession, Page } from '@playwright/test';
import { setColdAbCdpFile } from './browser-cold-launch.mjs';
import { raceWithTimeout } from './browser-cold-teardown.js';

export function coldAbFixturePath(path: string, userAgent: string, timeoutMs: number) {
  if (process.platform !== 'linux' || !process.env.WSL_DISTRO_NAME || !/Windows/i.test(userAgent)) {
    return { path, fixtureRead: 'direct' };
  }
  const mapped = spawnSync('wslpath', ['-w', path], { encoding: 'utf8', timeout: timeoutMs });
  if (mapped.status !== 0 || !mapped.stdout.trim()) throw new Error('Could not map the fixture path for Windows Chromium');
  const windowsPath = mapped.stdout.trimEnd();
  return { path: windowsPath, fixtureRead: windowsPath.startsWith('\\\\') ? '9p' : 'direct' };
}

export async function attachColdAbFixture(session: CDPSession, page: Page, path: string, bytes: number, timeoutMs: number) {
  try {
    await raceWithTimeout(setColdAbCdpFile(session, path), timeoutMs, 'CDP file selection');
    const readable = await raceWithTimeout(page.evaluate(async (size) => {
      const file = document.querySelector<HTMLInputElement>('input[type="file"]')?.files?.[0];
      return file?.size === size && (await file.slice(0, 1).arrayBuffer()).byteLength === 1;
    }, bytes), timeoutMs, 'CDP fixture readability');
    if (readable) return;
  } catch {
    // Browser file errors may include the private fixture path.
  }
  throw new Error('Attached Chromium could not read the fixture at the expected size. Use a path visible to both hosts.');
}
