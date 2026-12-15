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

export async function attachColdAbFixture(session: CDPSession, page: Page, path: string, bytes: number, timeoutMs: number) {
  try {
    // The viewer clears the input in its change handler. Capture the selected
    // File as the event enters the document, before the handler sees it.
    const capture = await raceWithTimeout(page.evaluateHandle(() => {
      const input = document.querySelector<HTMLInputElement>('input[type="file"]');
      let file: File | undefined;
      const listener = (event: Event) => {
        if (event.target !== input) return;
        file = input?.files?.[0];
        document.removeEventListener('change', listener, true);
      };
      document.addEventListener('change', listener, true);
      return {
        async readable(size: number) {
          document.removeEventListener('change', listener, true);
          return file?.size === size && (await file.slice(0, 1).arrayBuffer()).byteLength === 1;
        },
      };
    }), timeoutMs, 'CDP fixture capture');
    await raceWithTimeout(setColdAbCdpFile(session, path), timeoutMs, 'CDP file selection');
    const readable = await raceWithTimeout(capture.evaluate((selection, size) => selection.readable(size), bytes),
      timeoutMs, 'CDP fixture readability');
    // The sample-owned context releases the handle, including on timeouts.
    if (readable) return;
  } catch {
    // Browser file errors may include the private fixture path.
  }
  throw new Error('Attached Chromium could not read the fixture at the expected size. Use a path visible to both hosts.');
}
